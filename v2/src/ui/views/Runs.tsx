import { useState } from "react";
import { exportData, setLessonStatus } from "../../lib/actions";
import { db } from "../../lib/store";
import type { Lead, Lesson, Run } from "../../lib/types";
import { Empty, kstTime, stepSummary, useToast, WORKFLOW_LABELS } from "../components";
import { useLive } from "../hooks";
import { useNav } from "../nav";

/** 실행 기록: 에이전트가 어떤 도구를 왜 골랐는지. 평가와 보고서에 쓴다 */
export function Runs() {
  const nav = useNav();
  const toast = useToast();
  const { data } = useLive(async () => {
    const [runs, leads] = await Promise.all([db.list<Run>("run"), db.list<Lead>("lead")]);
    return { runs: runs.sort((a, b) => b.started_at.localeCompare(a.started_at)), leads: new Map(leads.map((l) => [l.id, l])) };
  });
  const [open, setOpen] = useState<string | null>(null);
  if (!data) return null;
  const ok = data.runs.filter((r) => r.status === "succeeded").length;
  const tools = data.runs.flatMap((r) => r.steps.filter((s) => s.kind === "tool"));
  return (
    <div className="view">
      <div className="row">
        <p className="muted small grow">
          실행 {data.runs.length}회 · 성공 {ok}회 · 도구 호출 {tools.length}회 · 도구 오류 {tools.filter((s) => s.is_error).length}회
        </p>
        <button
          className="btn small"
          onClick={async () => {
            const blob = new Blob([JSON.stringify(await exportData(), null, 2)], { type: "application/json" });
            const url = URL.createObjectURL(blob);
            const a = document.createElement("a");
            a.href = url;
            a.download = `sdr-agent-export-${new Date().toISOString().slice(0, 10)}.json`;
            a.click();
            URL.revokeObjectURL(url);
            toast("평가용 데이터를 내보냈습니다 (API 키는 빠짐)");
          }}
        >
          평가용 내보내기
        </button>
      </div>
      {!data.runs.length && <Empty>아직 실행 기록이 없습니다.</Empty>}
      <ul className="runs">
        {data.runs.map((r) => {
          const lead = r.lead_id ? data.leads.get(r.lead_id) : undefined;
          const secs = r.finished_at ? Math.round((new Date(r.finished_at).getTime() - new Date(r.started_at).getTime()) / 1000) : null;
          return (
            <li key={r.id} className={`run ${r.status}`}>
              <button className="run-head" onClick={() => setOpen(open === r.id ? null : r.id)}>
                <span className={`dot ${r.status}`} />
                <b>{WORKFLOW_LABELS[r.workflow] ?? r.workflow}</b>
                <span className="grow ellipsis">{lead?.company_name}</span>
                <span className="muted small">
                  {r.steps.length}단계{secs != null ? ` · ${secs}초` : " · 실행 중"}
                </span>
              </button>
              {open === r.id && (
                <div className="run-body">
                  <div className="muted small">
                    {kstTime(r.started_at)} · {r.model} · 끝난 이유: {r.stop_reason ?? "-"}
                    {lead && (
                      <button className="link" onClick={() => nav.openLead(lead.id)}>
                        리드 열기
                      </button>
                    )}
                  </div>
                  {r.error && <p className="notice err small">{r.error}</p>}
                  <ol className="timeline">
                    {r.steps.map((s) => (
                      <li key={s.step_no} className={`${s.kind} ${s.is_error ? "err" : ""}`}>
                        {s.kind === "llm" ? (
                          <>
                            <span className="k">💭 판단</span>
                            {s.text?.trim() && <p className="reason">{s.text.trim()}</p>}
                            <span className="muted small">{stepSummary(s)}</span>
                          </>
                        ) : (
                          <details>
                            <summary>
                              <span className="k">{s.is_error ? "⚠️" : "🔧"}</span> {stepSummary(s)} <span className="muted small">{(s.duration_ms / 1000).toFixed(1)}초</span>
                            </summary>
                            <pre className="io">{JSON.stringify(s.output, null, 1).slice(0, 2500)}</pre>
                          </details>
                        )}
                      </li>
                    ))}
                  </ol>
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** 배운 작성 지침: 담당자의 수정·반려·대화형 피드백에서 뽑아 다음 초안에 반영한다 */
export function Lessons() {
  const { data } = useLive(async () => (await db.list<Lesson>("lesson")).sort((a, b) => b.created_at.localeCompare(a.created_at)));
  if (!data) return null;
  const SRC = { edit: "수정에서", reject: "반려에서", chat: "대화에서" };
  return (
    <div className="view">
      <p className="muted small">담당자가 초안을 고치거나 반려하거나 "이렇게 고쳐 줘"라고 말하면, AI가 다음 메일에도 통하는 작성 지침을 뽑아 둡니다. 다음 초안부터 반영합니다. 모델을 다시 학습시키지 않으며, 근거 규칙·수신 거부·승인 같은 안전장치는 지침보다 우선합니다.</p>
      {!data.length && <Empty>아직 배운 지침이 없습니다. 승인 대기 메일에서 "AI에게 고쳐 달라고 하기"를 써 보세요.</Empty>}
      <ul className="lessons">
        {data.map((l) => (
          <li key={l.id} className={l.status}>
            <div className="grow">
              <b>{l.text}</b>
              <div className="muted small">
                {SRC[l.source]} · {l.created_by} · {kstTime(l.created_at)}
                {l.why && ` · 근거: ${l.why}`}
              </div>
            </div>
            <label className="switch small">
              <input type="checkbox" checked={l.status === "active"} onChange={(e) => setLessonStatus(l.id, e.target.checked ? "active" : "disabled")} /> 사용
            </label>
          </li>
        ))}
      </ul>
    </div>
  );
}
