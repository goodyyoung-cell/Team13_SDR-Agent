import { useEffect, useState } from "react";
import { db, getSettings, saveSettings } from "../lib/store";
import type { Run, Settings as S } from "../lib/types";
import { isGmail } from "./browser";
import { AgentProgress, useToast } from "./components";
import { AgentProvider, useActivePage, useAgent, useLive } from "./hooks";
import { Settings } from "./Settings";
import { CompanyPanel } from "./views/Company";
import { GmailPanel } from "./views/Gmail";
import { StartPanel } from "./views/Start";

/** 사이드 패널 하나. 탭·메뉴 없이, 지금 보는 페이지에 따라 할 일이 바뀐다:
 *  회사 홈페이지·기사 → 리서치·첫 메일 / Gmail → 답장 분류·답변 / 그 밖 → 쓰는 법과 최근 회사 */
export function App() {
  return (
    <AgentProvider>
      <Panel />
    </AgentProvider>
  );
}

function Panel() {
  const [settingsOpen, setSettingsOpen] = useState(false);
  const { page } = useActivePage();
  const agent = useAgent();
  const { data: s } = useLive(getSettings);

  // 패널을 닫아 중간에 끊긴 실행은 '실행 중'으로 남지 않게 정리한다 (에이전트는 패널 안에서만 돈다)
  useEffect(() => {
    db.list<Run>("run", (r) => r.status === "running" && Date.now() - new Date(r.started_at).getTime() > 15 * 60000).then((rs) =>
      rs.forEach((r) => db.patch<Run>("run", r.id, { status: "failed", stop_reason: "interrupted", error: "사이드 패널이 닫혀 실행이 중단되었습니다", finished_at: r.started_at })),
    );
  }, []);

  const ctx = !page ? "start" : isGmail(page.url) ? "gmail" : "company";
  let host = "";
  try {
    host = page ? new URL(page.url).hostname.replace(/^www\./, "") : "";
  } catch {
    /* 무시 */
  }

  return (
    <div className="app">
      <header className="top">
        <img src="icons/icon32.png" alt="" width={22} height={22} />
        <b className="grow">SDR 에이전트</b>
        {s && <ProviderSwitch s={s} />}
        <button className={`icon-btn ${settingsOpen ? "on" : ""}`} title="설정" aria-label="설정" onClick={() => setSettingsOpen((v) => !v)}>
          ⚙︎
        </button>
      </header>
      {!settingsOpen && (
        <div className={`ctx-bar ${ctx}`} title={page?.url}>
          <span className="ctx-dot" />
          <span className="ellipsis grow">
            {ctx === "gmail" ? "Gmail" : ctx === "company" ? host : "회사 페이지나 Gmail을 열어 주세요"}
            {page?.title && ctx !== "start" && <span className="muted"> · {page.title}</span>}
          </span>
        </div>
      )}
      <main className="main">
        {(agent.state.busy || agent.state.steps.length > 0 || agent.state.error) && (
          <div className="view tight">
            <AgentProgress state={agent.state} onCancel={agent.cancel} onClose={agent.clear} />
          </div>
        )}
        {settingsOpen ? (
          <Settings onClose={() => setSettingsOpen(false)} />
        ) : page === undefined || !s ? null : ctx === "gmail" ? (
          <GmailPanel key={page!.url} page={page!} />
        ) : ctx === "company" ? (
          <CompanyPanel key={page!.url} page={page!} />
        ) : (
          <StartPanel s={s} onSettings={() => setSettingsOpen(true)} />
        )}
      </main>
    </div>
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
