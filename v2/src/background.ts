// 백그라운드 서비스 워커: 브라우저가 켜져 있는 동안 할 일을 알려 준다.
// - 아이콘 클릭 → 사이드 패널 열기
// - 1분마다 전화할 시간이 된 콜 과제를 확인해 알림 (과제당 한 번), 아이콘 배지에 할 일 수 표시
// - 우클릭 메뉴 "이 회사를 리드로 추가" → 지금 페이지 정보를 사이드 패널로 넘김
// 에이전트(LLM 루프)는 여기서 돌리지 않는다. 서비스 워커는 할 일이 없으면 약 30초 뒤 브라우저가 멈추기 때문이다.

import { todoCounts } from "./lib/todo";
import { db, nowIso } from "./lib/store";
import type { CallTask, Lead } from "./lib/types";

chrome.runtime.onInstalled.addListener(() => {
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => undefined);
  chrome.contextMenus.create({ id: "capture-lead", title: "SDR 에이전트: 이 회사를 리드로 추가", contexts: ["page", "selection", "link"] });
  chrome.alarms.create("tick", { periodInMinutes: 1 });
  refresh();
});

chrome.runtime.onStartup.addListener(() => {
  chrome.alarms.create("tick", { periodInMinutes: 1 });
  refresh();
});

chrome.alarms.onAlarm.addListener((a) => {
  if (a.name === "tick") refresh();
});

// 저장소가 바뀌면(승인, 새 초안 등) 배지를 바로 갱신한다
chrome.storage.onChanged.addListener((changes) => {
  if (Object.keys(changes).some((k) => k.startsWith("message:") || k.startsWith("call:"))) updateBadge();
});

async function updateBadge() {
  const { pending, due } = await todoCounts();
  const n = pending + due;
  await chrome.action.setBadgeText({ text: n ? String(n) : "" });
  await chrome.action.setBadgeBackgroundColor({ color: due ? "#DC2626" : "#1E3A5F" });
  await chrome.action.setTitle({ title: `SDR 에이전트 — 승인 대기 ${pending}건, 전화할 시간 ${due}건` });
}

async function refresh() {
  try {
    const { dueCalls } = await todoCounts();
    for (const c of dueCalls) {
      if (c.notified_at) continue;
      const lead = await db.get<Lead>("lead", c.lead_id);
      chrome.notifications.create(`call:${c.id}`, {
        type: "basic",
        iconUrl: "icons/icon128.png",
        title: "전화할 시간입니다",
        message: `${lead?.company_name ?? ""} ${lead?.name ?? ""}님 — 첫 메일 팔로업 (수신 확인 · 미팅 시기 · Compelling Reason)`,
        priority: 2,
      });
      await db.patch<CallTask>("call", c.id, { notified_at: nowIso() });
    }
    await updateBadge();
  } catch (e) {
    console.warn("SDR 에이전트 확인 실패", e);
  }
}

chrome.notifications.onClicked.addListener(async (id) => {
  if (!id.startsWith("call:")) return;
  await db.setRaw("ui:open", { view: "calls", id: id.slice(5), at: Date.now() });
  const win = await chrome.windows.getLastFocused();
  if (win.id != null) chrome.sidePanel.open({ windowId: win.id }).catch(() => undefined);
});

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId !== "capture-lead" || !tab?.id) return;
  // 사이드 패널은 사용자 동작(이 클릭) 안에서 바로 열어야 한다
  chrome.sidePanel.open({ tabId: tab.id }).catch(() => undefined);
  await db.setRaw("ui:capture", { url: info.linkUrl || tab.url, title: tab.title, selection: info.selectionText ?? "", tabId: tab.id, at: Date.now() });
});
