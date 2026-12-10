import { createContext, useCallback, useContext, useState, type ReactNode } from "react";
import type { Citation, Fact, LeadStatus, Score, Step } from "../lib/types";
import { defaultKb } from "../tools/kb";
import { FACT_LABELS } from "../workflows/research";
import type { AgentRunState } from "./hooks";

// ---------- 알림 토스트 ----------
const ToastCtx = createContext<(msg: string, kind?: "ok" | "err") => void>(() => undefined);
export const useToast = () => useContext(ToastCtx);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<{ id: number; msg: string; kind: "ok" | "err" }[]>([]);
  const push = useCallback((msg: string, kind: "ok" | "err" = "ok") => {
    const id = Date.now() + Math.random();
    setItems((p) => [...p, { id, msg, kind }]);
    setTimeout(() => setItems((p) => p.filter((x) => x.id !== id)), kind === "err" ? 7000 : 4000);
  }, []);
  return (
    <ToastCtx.Provider value={push}>
      {children}
      <div className="toasts" role="status" aria-live="polite">
        {items.map((t) => (
          <div key={t.id} className={`toast ${t.kind}`}>
            {t.msg}
          </div>
        ))}
      </div>
    </ToastCtx.Provider>
  );
}

// ---------- 상태 표시 ----------
export const STATUS_LABELS: Record<LeadStatus, string> = {
  new: "새 리드",
  researched: "리서치 완료",
  awaiting_approval: "승인 대기",
  contacted: "메일 보냄",
  replied: "답장 받음",
  needs_human: "판단 필요",
  handed_off: "인계됨",
  unsubscribed: "수신 거부",
};

export function StatusBadge({ status }: { status: LeadStatus }) {
  return <span className={`badge st-${status}`}>{STATUS_LABELS[status]}</span>;
}

export function ScoreBadge({ score }: { score?: Score }) {
  if (!score) return <span className="score none" title="리서치 전">–</span>;
  const lvl = score.score >= 60 ? "hi" : score.score >= 45 ? "mid" : "lo";
  return (
    <span className={`score ${lvl}`} title={`규칙 점수: ${Object.entries(score.breakdown).map(([k, v]) => `${k} ${v}`).join(", ")}`}>
      {Math.round(score.score)}
    </span>
  );
}

export const BREAKDOWN_LABELS: Record<string, [string, number]> = {
  source: ["유입 경로", 30],
  elapsed: ["경과일", 15],
  title: ["직급", 20],
  fit: ["회사 적합도", 20],
  signal: ["소식·이력", 15],
};

export function ScoreDetail({ score }: { score: Score }) {
  return (
    <div className="score-detail">
      {Object.entries(BREAKDOWN_LABELS).map(([k, [label, max]]) => (
        <div key={k} className="bar-row">
          <span>{label}</span>
          <div className="bar">
            <i style={{ width: `${Math.min(100, ((score.breakdown[k] ?? 0) / max) * 100)}%` }} />
          </div>
          <b>
            {score.breakdown[k] ?? 0}/{max}
          </b>
        </div>
      ))}
      <div className="tags">
        {score.tags.map((t) => (
          <span key={t} className="tag">
            {t}
          </span>
        ))}
      </div>
      <p className="muted small">점수는 AI가 아니라 규칙으로 매깁니다. 영업기회로 진행할지는 담당자가 정합니다.</p>
    </div>
  );
}

// ---------- 에이전트 진행 ----------
export const TOOL_LABELS: Record<string, string> = {
  fetch_company_homepage: "홈페이지 읽기",
  fetch_webpage: "웹 페이지 읽기",
  naver_news_search: "네이버 뉴스 검색",
  google_news_search: "Google 뉴스 검색",
  dart_search: "DART 회사 찾기",
  dart_company: "DART 기업개황",
  dart_disclosures: "DART 최근 공시",
  dart_financials: "DART 재무",
  compute_score: "규칙 점수 계산",
  submit_findings: "리서치 결과 제출",
  search_kb: "승인된 자료 검색",
  submit_draft: "메일 초안 제출",
  submit_call_script: "콜 스크립트 제출",
  submit_triage: "답장 분류 제출",
  submit_handoff: "인계 요약 제출",
  submit_lessons: "작성 지침 제출",
};

export const WORKFLOW_LABELS: Record<string, string> = {
  research: "리서치",
  draft: "첫 메일 초안",
  draft_revise: "초안 다시 쓰기",
  call_script: "콜 스크립트",
  reply_triage: "답장 분류",
  handoff: "인계 요약",
  learn_feedback: "피드백에서 배우기",
};

export function stepSummary(s: Step): string {
  if (s.kind === "llm") {
    const calls = (s.output?.tool_calls ?? []).map((c: any) => TOOL_LABELS[c.name] ?? c.name);
    return calls.length ? `판단 → ${calls.join(", ")}` : "판단 완료";
  }
  const arg = s.input && (s.input.query || s.input.url || s.input.company_name || s.input.corp_code);
  return `${TOOL_LABELS[s.tool_name ?? ""] ?? s.tool_name}${arg ? ` · ${String(arg).slice(0, 60)}` : ""}`;
}

export function AgentProgress({ state, onCancel, onClose }: { state: AgentRunState; onCancel?: () => void; onClose?: () => void }) {
  if (!state.busy && !state.steps.length && !state.error) return null;
  const reasons = state.steps.filter((s) => s.kind === "llm" && s.text?.trim());
  const lastReason = reasons[reasons.length - 1]?.text?.trim();
  return (
    <div className={`agent-progress ${state.busy ? "busy" : ""}`}>
      <div className="ap-head">
        {state.busy && <span className="spinner" aria-hidden />}
        <b>{state.label}</b>
        <span className="muted small">{state.steps.length}단계</span>
        <span className="grow" />
        {state.busy && onCancel && (
          <button className="link" onClick={onCancel}>
            중단
          </button>
        )}
        {!state.busy && onClose && (
          <button className="link" onClick={onClose}>
            닫기
          </button>
        )}
      </div>
      {lastReason && <p className="ap-reason">💭 {lastReason.slice(0, 220)}</p>}
      <ol className="ap-steps">
        {state.steps
          .filter((s) => s.kind === "tool")
          .slice(-6)
          .map((s) => (
            <li key={s.step_no} className={s.is_error ? "err" : ""}>
              {s.is_error ? "⚠️" : "✓"} {stepSummary(s)} <span className="muted small">{(s.duration_ms / 1000).toFixed(1)}초</span>
            </li>
          ))}
      </ol>
      {state.error && <p className="notice err">{state.error}</p>}
    </div>
  );
}

// ---------- 근거 표시 ----------
export function Citations({ citations, facts }: { citations: Citation[]; facts: Fact[] }) {
  if (!citations?.length) return <p className="muted small">인용한 근거 없음</p>;
  const kb = defaultKb();
  return (
    <div className="citations">
      {citations.map((c, i) => {
        if (c.type === "kb") {
          const chunk = kb.get(c.id);
          return (
            <details key={i} className="cite kb">
              <summary>📘 {chunk ? `${chunk.doc} · ${chunk.heading}` : c.id}</summary>
              <p>{chunk?.text}</p>
            </details>
          );
        }
        const f = facts.find((x) => x.id === c.id);
        return (
          <details key={i} className="cite fact">
            <summary>🔎 {f ? `${FACT_LABELS[f.field] ?? f.field}: ${f.value.slice(0, 40)}` : "리서치 사실"}</summary>
            {f && (
              <p>
                {f.value}{" "}
                <a href={f.source_url} target="_blank" rel="noreferrer">
                  출처
                </a>
              </p>
            )}
          </details>
        );
      })}
    </div>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="empty">{children}</div>;
}

export function kstTime(iso?: string) {
  if (!iso) return "-";
  return new Date(iso).toLocaleString("ko-KR", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

export function relTime(iso?: string) {
  if (!iso) return "";
  const d = (new Date(iso).getTime() - Date.now()) / 60000;
  const a = Math.abs(d);
  const s = a < 1 ? "지금" : a < 60 ? `${Math.round(a)}분` : a < 1440 ? `${Math.round(a / 60)}시간` : `${Math.round(a / 1440)}일`;
  if (s === "지금") return s;
  return d > 0 ? `${s} 뒤` : `${s} 전`;
}
