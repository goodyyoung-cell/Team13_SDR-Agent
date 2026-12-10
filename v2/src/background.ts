// 백그라운드 서비스 워커: 아이콘을 누르면 사이드 패널을 열고, 우클릭 메뉴를 단다.
// 에이전트(LLM 루프)는 여기서 돌리지 않는다. 서비스 워커는 할 일이 없으면 약 30초 뒤 브라우저가 멈추기 때문이다.

import { db } from "./lib/store";

chrome.runtime.onInstalled.addListener(() => {
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => undefined);
  chrome.contextMenus.create({ id: "research-company", title: "SDR 에이전트로 이 회사 조사", contexts: ["page", "selection"] });
});

// 우클릭 → 패널을 열고, 기사에서 선택한 회사명을 패널로 넘긴다
chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId !== "research-company" || !tab?.id) return;
  // 사이드 패널은 사용자 동작(이 클릭) 안에서 바로 열어야 한다
  chrome.sidePanel.open({ tabId: tab.id }).catch(() => undefined);
  await db.setRaw("ui:capture", { url: tab.url, selection: info.selectionText ?? "", at: Date.now() });
});
