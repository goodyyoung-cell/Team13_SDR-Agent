import { useEffect, useMemo, useState } from "react";
import { db, getSettings, saveSettings } from "../lib/store";
import type { CallTask, Message, Settings as S } from "../lib/types";
import { useToast } from "./components";
import { useLive } from "./hooks";
import { NavCtx, type View } from "./nav";
import { Settings } from "./Settings";
import { Approvals } from "./views/Approvals";
import { Calls } from "./views/Calls";
import { Home } from "./views/Home";
import { Leads } from "./views/Leads";
import { Lessons, Runs } from "./views/Runs";

const TABS: { id: View; label: string }[] = [
  { id: "home", label: "홈" },
  { id: "leads", label: "리드" },
  { id: "approvals", label: "승인" },
  { id: "calls", label: "전화" },
  { id: "runs", label: "기록" },
  { id: "lessons", label: "지침" },
];

export function App() {
  const [view, setView] = useState<View>("home");
  const [leadId, setLeadId] = useState<string | null>(null);
  const nav = useMemo(
    () => ({
      view,
      leadId,
      go: (v: View, id: string | null = null) => {
        setView(v);
        setLeadId(id);
        document.querySelector(".main")?.scrollTo(0, 0);
      },
      openLead: (id: string) => {
        setView("leads");
        setLeadId(id);
        document.querySelector(".main")?.scrollTo(0, 0);
      },
    }),
    [view, leadId],
  );
  const { data: counts } = useLive(async () => {
    const [msgs, calls, s] = await Promise.all([db.list<Message>("message", (m) => m.status === "pending_approval" || m.status === "approved"), db.list<CallTask>("call", (c) => c.status === "scheduled"), getSettings()]);
    return { approvals: msgs.length, due: calls.filter((c) => new Date(c.due_at) <= new Date()).length, s };
  });

  // 알림 클릭 → 전화 탭으로
  useEffect(() => {
    const check = async () => {
      const o = await db.getRaw<any>("ui:open");
      if (o && Date.now() - o.at < 60000) {
        await db.setRaw("ui:open", null);
        nav.go(o.view);
      }
    };
    check();
    const onCh = (ch: Record<string, chrome.storage.StorageChange>) => ch["ui:open"]?.newValue && check();
    chrome.storage.onChanged.addListener(onCh);
    return () => chrome.storage.onChanged.removeListener(onCh);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <NavCtx.Provider value={nav}>
      <div className="app">
        <header className="top">
          <img src="icons/icon32.png" alt="" width={22} height={22} />
          <b className="grow">SDR 에이전트</b>
          {counts?.s && <ProviderSwitch s={counts.s} />}
          <button className={`icon-btn ${view === "settings" ? "on" : ""}`} title="설정" aria-label="설정" onClick={() => nav.go("settings")}>
            ⚙︎
          </button>
        </header>
        <nav className="tabs" role="tablist">
          {TABS.map((t) => (
            <button key={t.id} role="tab" aria-selected={view === t.id} className={view === t.id ? "on" : ""} onClick={() => nav.go(t.id)}>
              {t.label}
              {t.id === "approvals" && !!counts?.approvals && <i className="count">{counts.approvals}</i>}
              {t.id === "calls" && !!counts?.due && <i className="count alert">{counts.due}</i>}
            </button>
          ))}
        </nav>
        <main className="main">
          {view === "home" && <Home />}
          {view === "leads" && <Leads />}
          {view === "approvals" && <Approvals />}
          {view === "calls" && <Calls />}
          {view === "runs" && <Runs />}
          {view === "lessons" && <Lessons />}
          {view === "settings" && <Settings />}
        </main>
      </div>
    </NavCtx.Provider>
  );
}

function ProviderSwitch({ s }: { s: S }) {
  const toast = useToast();
  return (
    <select
      className="provider"
      value={s.provider}
      title="에이전트에 쓸 AI 모델"
      aria-label="AI 모델"
      onChange={async (e) => {
        await saveSettings({ provider: e.target.value as S["provider"] });
        toast(`이제 ${e.target.value === "claude" ? "Claude" : "Gemini"}로 실행합니다`);
      }}
    >
      <option value="claude">Claude</option>
      <option value="gemini">Gemini</option>
    </select>
  );
}
