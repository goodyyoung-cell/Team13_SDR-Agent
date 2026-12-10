import { useMemo, useState } from "react";
import { confirmUnsubscribe, draftLead, handoffLead, intakeLeads, loadSampleLeads, researchLead, triageReply, unsubscribeLead } from "../../lib/actions";
import { SOURCE_LABELS } from "../../lib/scoring";
import { db } from "../../lib/store";
import type { CallTask, Fact, Handoff, Lead, LeadSource, Message, Reply, Run } from "../../lib/types";
import { ACTION_LABELS, CLASS_LABELS } from "../../workflows/reply";
import { FACT_LABELS } from "../../workflows/research";
import { CALL_OUTCOME_LABELS } from "../../workflows/handoff";
import { readOpenGmail } from "../browser";
import { AgentProgress, Empty, kstTime, ScoreBadge, ScoreDetail, STATUS_LABELS, StatusBadge, useToast, WORKFLOW_LABELS } from "../components";
import { parseCsv, rowsToLeads } from "../csv";
import { useAgentRun, useLive } from "../hooks";
import { useNav } from "../nav";
import { MessageCard } from "./Approvals";

export function Leads() {
  const nav = useNav();
  const toast = useToast();
  const { data: leads } = useLive(() => db.list<Lead>("lead"));
  const [q, setQ] = useState("");
  const [status, setStatus] = useState<string>("");
  const [adding, setAdding] = useState(false);

  const list = useMemo(() => {
    const k = q.trim().toLowerCase();
    return (leads ?? [])
      .filter((l) => !status || l.status === status)
      .filter((l) => !k || [l.company_name, l.name, l.email, l.company_domain, l.title].some((x) => x?.toLowerCase().includes(k)))
      .sort((a, b) => (b.score?.score ?? -1) - (a.score?.score ?? -1) || a.company_name.localeCompare(b.company_name));
  }, [leads, q, status]);

  if (nav.leadId) return <LeadDetail id={nav.leadId} />;

  const importCsv = async (file: File) => {
    const text = await file.text();
    const rows = rowsToLeads(parseCsv(text));
    const r = await intakeLeads(rows, "csv");
    toast(`업로드: 새 리드 ${r.created.length}건, 병합 ${r.merged.length}건, 건너뜀 ${r.skipped.length}건`);
  };

  return (
    <div className="view">
      <div className="row">
        <input className="grow" placeholder="회사·담당자·이메일 검색" value={q} onChange={(e) => setQ(e.target.value)} aria-label="리드 검색" />
        <select value={status} onChange={(e) => setStatus(e.target.value)} aria-label="상태 필터">
          <option value="">전체 상태</option>
          {Object.entries(STATUS_LABELS).map(([k, v]) => (
            <option key={k} value={k}>
              {v} ({(leads ?? []).filter((l) => l.status === k).length})
            </option>
          ))}
        </select>
      </div>
      <div className="row mt">
        <button className="btn small" onClick={() => setAdding((v) => !v)}>
          + 직접 추가
        </button>
        <label className="btn small file">
          CSV 업로드
          <input type="file" accept=".csv,text/csv" hidden onChange={(e) => e.target.files?.[0] && importCsv(e.target.files[0])} />
        </label>
        {!leads?.length && (
          <button className="btn small" onClick={async () => toast(`샘플 리드 ${(await loadSampleLeads()).created.length}건 추가`)}>
            샘플 불러오기
          </button>
        )}
        <span className="grow" />
        <span className="muted small">{list.length}건</span>
      </div>
      {adding && <AddLead onDone={() => setAdding(false)} />}
      {!list.length ? (
        <Empty>조건에 맞는 리드가 없습니다.</Empty>
      ) : (
        <ul className="lead-list mt">
          {list.map((l) => (
            <li key={l.id} onClick={() => nav.openLead(l.id)}>
              <ScoreBadge score={l.score} />
              <div className="grow">
                <b>{l.company_name}</b>
                {l.channel_count > 1 && <span className="tag small">{l.channel_count}개 채널</span>}
                <div className="muted small">
                  {l.name ?? "담당자 미상"} {l.title} · {SOURCE_LABELS[l.source]}
                </div>
              </div>
              <StatusBadge status={l.status} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function AddLead({ onDone }: { onDone: () => void }) {
  const toast = useToast();
  const [f, setF] = useState({ company_name: "", company_domain: "", name: "", email: "", phone: "", title: "", source: "web_inquiry" as LeadSource, notes: "" });
  const set = (k: keyof typeof f) => (e: any) => setF({ ...f, [k]: e.target.value });
  return (
    <div className="card form mt">
      <div className="row2">
        <label>
          회사명*
          <input value={f.company_name} onChange={set("company_name")} />
        </label>
        <label>
          도메인
          <input value={f.company_domain} placeholder="example.co.kr" onChange={set("company_domain")} />
        </label>
      </div>
      <div className="row2">
        <label>
          담당자
          <input value={f.name} onChange={set("name")} />
        </label>
        <label>
          직급
          <input value={f.title} onChange={set("title")} />
        </label>
      </div>
      <div className="row2">
        <label>
          이메일
          <input value={f.email} onChange={set("email")} />
        </label>
        <label>
          전화
          <input value={f.phone} onChange={set("phone")} />
        </label>
      </div>
      <label>
        유입 경로
        <select value={f.source} onChange={set("source")}>
          {Object.entries(SOURCE_LABELS).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </select>
      </label>
      <label>
        메모
        <textarea rows={2} value={f.notes} onChange={set("notes")} />
      </label>
      <div className="row">
        <span className="grow" />
        <button className="btn" onClick={onDone}>
          취소
        </button>
        <button
          className="btn primary"
          disabled={!f.company_name.trim()}
          onClick={async () => {
            const r = await intakeLeads([f], "manual");
            toast(r.created.length ? "리드를 추가했습니다" : r.merged.length ? "같은 회사 리드에 병합했습니다" : r.skipped[0]?.reason ?? "추가하지 못했습니다");
            onDone();
          }}
        >
          추가
        </button>
      </div>
    </div>
  );
}

export function LeadDetail({ id }: { id: string }) {
  const nav = useNav();
  const toast = useToast();
  const agent = useAgentRun();
  const [replyText, setReplyText] = useState("");
  const [showReply, setShowReply] = useState(false);
  const { data } = useLive(async () => {
    const [lead, facts, messages, calls, replies, handoffs, runs] = await Promise.all([
      db.get<Lead>("lead", id),
      db.list<Fact>("fact", (f) => f.lead_id === id),
      db.list<Message>("message", (m) => m.lead_id === id),
      db.list<CallTask>("call", (c) => c.lead_id === id),
      db.list<Reply>("reply", (r) => r.lead_id === id),
      db.list<Handoff>("handoff", (h) => h.lead_id === id),
      db.list<Run>("run", (r) => r.lead_id === id),
    ]);
    return { lead, facts, messages, calls, replies, handoffs, runs };
  }, [id]);
  if (!data?.lead) return <Empty>리드를 불러오는 중…</Empty>;
  const { lead, facts, messages, calls, replies, handoffs, runs } = data;
  const unsub = lead.status === "unsubscribed";
  const pending = messages.filter((m) => m.status === "pending_approval" || m.status === "approved");
  const sorted = (xs: any[], k: string) => [...xs].sort((a, b) => String(b[k] ?? "").localeCompare(String(a[k] ?? "")));

  return (
    <div className="view">
      <button className="link" onClick={() => nav.go("leads")}>
        ← 리드 목록
      </button>
      <div className="lead-head">
        <ScoreBadge score={lead.score} />
        <div className="grow">
          <h2>{lead.company_name}</h2>
          <div className="muted small">
            {lead.name ?? "담당자 미상"} {lead.title} · {lead.email ?? "이메일 없음"} · {lead.phone ?? "전화 없음"}
          </div>
          <div className="muted small">
            {SOURCE_LABELS[lead.source]} · 유입 {kstTime(lead.inbound_at)} {lead.company_domain && <>· {lead.company_domain}</>}
          </div>
        </div>
        <StatusBadge status={lead.status} />
      </div>
      {lead.notes && <p className="notes small">{lead.notes}</p>}

      {lead.unsubscribe_pending && (
        <div className="notice warn">
          <b>수신 거부 의사 확인 필요</b> — AI가 수신 거부로 보았지만 확신도가 0.9 미만입니다. 확인 전까지 전화를 보류합니다.
          <div className="row mt">
            <button className="btn small danger" onClick={() => confirmUnsubscribe(id, true)}>
              수신 거부로 확정
            </button>
            <button className="btn small" onClick={() => confirmUnsubscribe(id, false)}>
              수신 거부 아님
            </button>
          </div>
        </div>
      )}
      {unsub && <div className="notice err">수신 거부한 리드입니다. 모든 발송과 전화를 중단했습니다.</div>}

      <div className="action-bar">
        <button className="btn" disabled={agent.state.busy || unsub} onClick={() => agent.run(`${lead.company_name} 리서치`, (h) => researchLead(id, h))}>
          {facts.length ? "다시 리서치" : "리서치"}
        </button>
        <button
          className="btn primary"
          disabled={agent.state.busy || unsub}
          onClick={async () => {
            const m = await agent.run(`${lead.company_name} 첫 메일 초안`, (h) => draftLead(id, h));
            if (m) toast("초안을 만들었습니다. 승인 전에는 발송되지 않습니다.");
          }}
        >
          첫 메일 초안
        </button>
        <button className="btn" disabled={unsub} onClick={() => setShowReply((v) => !v)}>
          답장 입력
        </button>
        <button
          className="btn"
          disabled={agent.state.busy}
          onClick={async () => {
            const h = await agent.run(`${lead.company_name} 인계 요약`, (hk) => handoffLead(id, "담당자 판단으로 인계", hk));
            if (h) toast("인계 요약을 만들었습니다");
          }}
        >
          SDR에게 인계
        </button>
        {!unsub && (
          <button
            className="btn danger-ghost"
            onClick={async () => {
              if (!confirm("이 리드를 수신 거부로 처리할까요? 모든 발송과 전화가 멈춥니다.")) return;
              await unsubscribeLead(id, "담당자가 수신 거부 처리");
              toast("수신 거부로 처리했습니다");
            }}
          >
            수신 거부
          </button>
        )}
      </div>
      <AgentProgress state={agent.state} onCancel={agent.cancel} onClose={agent.clear} />

      {showReply && (
        <div className="card form">
          <b>고객 답장</b>
          <textarea rows={4} placeholder="고객이 보낸 답장을 붙여 넣거나, Gmail에서 연 메일을 가져오세요" value={replyText} onChange={(e) => setReplyText(e.target.value)} />
          <div className="row">
            <button
              className="btn small"
              onClick={async () => {
                const m = await readOpenGmail().catch(() => null);
                if (m) setReplyText(m.body);
                else toast("Gmail 탭에서 메일을 열어 두면 가져올 수 있습니다", "err");
              }}
            >
              Gmail에서 가져오기
            </button>
            <span className="grow" />
            <button
              className="btn primary"
              disabled={!replyText.trim() || agent.state.busy}
              onClick={async () => {
                const r = await agent.run("답장 분류", (h) => triageReply(id, replyText, h));
                if (r) {
                  toast(`분류: ${CLASS_LABELS[r.triage.classification]} → ${ACTION_LABELS[r.triage.action]}`);
                  setReplyText("");
                  setShowReply(false);
                }
              }}
            >
              분류하기
            </button>
          </div>
        </div>
      )}

      {lead.score && (
        <details className="card" open>
          <summary>
            <b>선별 근거</b> <span className="muted small">규칙 점수 {lead.score.score}점</span>
          </summary>
          <ScoreDetail score={lead.score} />
        </details>
      )}

      <details className="card" open>
        <summary>
          <b>리서치</b> <span className="muted small">출처가 확인된 사실 {facts.length}개</span>
        </summary>
        {!facts.length ? (
          <p className="muted small">아직 리서치 전입니다.</p>
        ) : (
          <ul className="facts">
            {facts.map((f) => (
              <li key={f.id}>
                <span className="fact-label">{FACT_LABELS[f.field] ?? f.field}</span>
                <span className="grow">{f.value}</span>
                <a href={f.source_url} target="_blank" rel="noreferrer" className="src" title={f.source_url}>
                  {f.source_type === "dart" ? "DART" : f.source_type === "news" ? "뉴스" : f.source_type === "homepage" ? "홈페이지" : "출처"}
                </a>
              </li>
            ))}
          </ul>
        )}
      </details>

      {pending.map((m) => (
        <MessageCard key={m.id} message={m} />
      ))}

      {handoffs.length > 0 && (
        <details className="card" open>
          <summary>
            <b>인계 요약</b>
          </summary>
          {sorted(handoffs, "created_at").map((h: Handoff) => (
            <div key={h.id}>
              <pre className="script">{h.text}</pre>
              <button className="btn small" onClick={() => navigator.clipboard.writeText(h.text).then(() => toast("복사했습니다"))}>
                복사
              </button>
            </div>
          ))}
        </details>
      )}

      <details className="card">
        <summary>
          <b>접촉 이력</b> <span className="muted small">메일 {messages.filter((m) => m.status === "sent").length} · 답장 {replies.length} · 전화 {calls.length}</span>
        </summary>
        <ul className="history">
          {sorted(
            [
              ...messages.map((m) => ({ at: m.sent_at ?? m.created_at, t: `메일 ${m.kind === "initial" ? "첫 메일" : "답변"} · ${({ pending_approval: "승인 대기", approved: "승인됨", sent: "보냄", rejected: "반려", cancelled: "취소" } as any)[m.status]}`, d: m.subject })),
              ...replies.map((r) => ({ at: r.received_at, t: `답장 · ${CLASS_LABELS[r.classification]} (${r.by === "rule" ? "규칙" : `AI ${Math.round(r.confidence * 100)}%`}) → ${ACTION_LABELS[r.action]}`, d: r.body })),
              ...calls.map((c) => ({ at: c.called_at ?? c.due_at, t: `전화 · ${c.status === "done" ? CALL_OUTCOME_LABELS[c.outcome ?? ""] : { scheduled: "예정", on_hold: "보류", cancelled: "취소", done: "" }[c.status]}`, d: c.compelling_reason ?? c.hold_reason ?? "" })),
            ],
            "at",
          ).map((e: any, i: number) => (
            <li key={i}>
              <span className="muted small">{kstTime(e.at)}</span> <b>{e.t}</b>
              {e.d && <div className="small ellipsis2">{e.d}</div>}
            </li>
          ))}
        </ul>
      </details>

      <details className="card">
        <summary>
          <b>에이전트 실행 기록</b> <span className="muted small">{runs.length}회</span>
        </summary>
        <ul className="history">
          {sorted(runs, "started_at").map((r: Run) => (
            <li key={r.id}>
              <span className="muted small">{kstTime(r.started_at)}</span> <b>{WORKFLOW_LABELS[r.workflow] ?? r.workflow}</b> · {r.steps.length}단계 · {r.status === "succeeded" ? "성공" : r.status} <span className="muted small">{r.model}</span>
            </li>
          ))}
        </ul>
        <button className="link" onClick={() => nav.go("runs")}>
          전체 기록 보기 →
        </button>
      </details>
    </div>
  );
}
