import { useEffect, useState } from "react";
import { cleanDomain, confirmUnsubscribe, draftLead, handoffLead, intakeLeads, linkPage, researchLead, unsubscribeLead, updateContact } from "../../lib/actions";
import { SOURCE_LABELS } from "../../lib/scoring";
import { db } from "../../lib/store";
import type { CallTask, Fact, Handoff, Lead, LeadSource, Message, Reply, Run } from "../../lib/types";
import { ACTION_LABELS, CLASS_LABELS } from "../../workflows/reply";
import { FACT_FIELDS, FACT_LABELS } from "../../workflows/research";
import { guessCompany, type PageInfo } from "../browser";
import { kstTime, ScoreBadge, ScoreDetail, StatusBadge, stepSummary, useToast } from "../components";
import { useAgent, useLive } from "../hooks";
import { MessageCard } from "./MessageCard";

/** 지금 보는 페이지가 이미 조사한 회사인지 찾는다: 같은 도메인, 또는 전에 이 페이지에서 조사한 회사 */
export function findLeadForPage(leads: Lead[], page: PageInfo) {
  const g = guessCompany(page);
  return (
    leads.find((l) => l.pages?.includes(page.url)) ??
    (g.domain ? leads.find((l) => l.company_domain && cleanDomain(l.company_domain) === g.domain) : undefined)
  );
}

/** 회사 홈페이지·기사 페이지에서: 처음 보는 회사면 리서치 시작 화면, 조사한 회사면 회사 카드 */
export function CompanyPanel({ page }: { page: PageInfo }) {
  const { data: leads } = useLive(() => db.list<Lead>("lead"));
  if (!leads) return null;
  const lead = findLeadForPage(leads, page);
  return lead ? <CompanyCard leadId={lead.id} /> : <NewCompany page={page} />;
}

function NewCompany({ page }: { page: PageInfo }) {
  const toast = useToast();
  const agent = useAgent();
  const g = guessCompany(page);
  const [f, setF] = useState({ company_name: g.company, company_domain: g.domain, name: "", title: "", email: "", source: "other" as LeadSource });
  // 페이지가 바뀌거나, 우클릭 메뉴로 기사 속 회사명을 골라 오면 다시 채운다
  useEffect(() => {
    const fill = async () => {
      const cap = await db.getRaw<any>("ui:capture");
      const sel = cap && Date.now() - cap.at < 60000 && cap.url === page.url ? String(cap.selection ?? "").trim() : "";
      const gg = guessCompany({ ...page, selection: sel || page.selection });
      setF((x) => ({ ...x, company_name: gg.company, company_domain: gg.domain }));
      if (sel) await db.setRaw("ui:capture", null);
    };
    fill();
    const onStore = (ch: Record<string, chrome.storage.StorageChange>) => ch["ui:capture"]?.newValue && fill();
    chrome.storage.onChanged.addListener(onStore);
    return () => chrome.storage.onChanged.removeListener(onStore);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page.url, page.title]);

  const start = async () => {
    const notes = [`[보던 페이지] ${page.title} ${page.url}`, page.description].filter(Boolean).join("\n").slice(0, 400);
    const r = await intakeLeads([{ ...f, company_domain: cleanDomain(f.company_domain), notes }], "page_capture");
    const lead = r.created[0] ?? r.merged[0];
    if (!lead) return toast(r.skipped[0]?.reason ?? "추가하지 못했습니다", "err");
    await linkPage(lead.id, page.url);
    const out = await agent.run(`${lead.company_name} 리서치`, (h) => researchLead(lead.id, h));
    if (out) toast(`출처가 확인된 사실 ${out.facts.length}개를 모았습니다`);
  };

  return (
    <div className="view">
      <div className="card hero">
        <span className="pill">{g.news ? "기사·포털 페이지" : "회사 페이지"}</span>
        <h2 className="mt">{g.news ? "기사 속 회사를 조사할까요?" : `${f.company_name || "이 회사"}를 조사할까요?`}</h2>
        <p className="muted small">
          홈페이지·DART 공시·뉴스를 에이전트가 스스로 골라 읽고, 출처가 확인된 사실만 회사 카드에 남깁니다. 점수는 AI가 아니라 규칙으로 매깁니다.
          {g.news && " 기사에서 회사명을 드래그한 뒤 우클릭 → 'SDR 에이전트로 이 회사 조사'를 누르면 자동으로 채워집니다."}
        </p>
        <div className="form">
          <label>
            회사명
            <input value={f.company_name} placeholder="예: 삼성전기" onChange={(e) => setF({ ...f, company_name: e.target.value })} />
          </label>
          <label>
            홈페이지 도메인
            <input value={f.company_domain} placeholder="(모르면 비워 두세요)" onChange={(e) => setF({ ...f, company_domain: e.target.value })} />
          </label>
          <details>
            <summary className="small">담당자 정보 (선택 — 메일 받는 사람, 직급 점수)</summary>
            <div className="row2 mt">
              <label>
                이름
                <input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
              </label>
              <label>
                직급
                <input value={f.title} placeholder="예: 고객지원팀장" onChange={(e) => setF({ ...f, title: e.target.value })} />
              </label>
            </div>
            <label>
              이메일
              <input value={f.email} placeholder="name@company.com" onChange={(e) => setF({ ...f, email: e.target.value })} />
            </label>
            <label>
              어떻게 알게 된 회사인가요
              <select value={f.source} onChange={(e) => setF({ ...f, source: e.target.value as LeadSource })}>
                {Object.entries(SOURCE_LABELS).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </select>
            </label>
          </details>
          <button className="btn primary big" disabled={!f.company_name.trim() || agent.state.busy} onClick={start}>
            🔎 이 회사 리서치
          </button>
        </div>
      </div>
    </div>
  );
}

const SRC_LABEL: Record<string, string> = { dart: "DART", news: "뉴스", homepage: "홈페이지", webpage: "웹" };

/** 조사한 회사 한 곳의 모든 것: 사실·점수·조사 과정·메일·전화 스크립트·답장·인계 */
export function CompanyCard({ leadId, onBack, hideMessageId }: { leadId: string; onBack?: () => void; hideMessageId?: string }) {
  const toast = useToast();
  const agent = useAgent();
  const [editContact, setEditContact] = useState(false);
  const { data } = useLive(async () => {
    const [lead, facts, messages, calls, replies, handoffs, runs] = await Promise.all([
      db.get<Lead>("lead", leadId),
      db.list<Fact>("fact", (f) => f.lead_id === leadId),
      db.list<Message>("message", (m) => m.lead_id === leadId),
      db.list<CallTask>("call", (c) => c.lead_id === leadId),
      db.list<Reply>("reply", (r) => r.lead_id === leadId),
      db.list<Handoff>("handoff", (h) => h.lead_id === leadId),
      db.list<Run>("run", (r) => r.lead_id === leadId),
    ]);
    return { lead, facts, messages, calls, replies, handoffs, runs };
  }, [leadId]);
  if (!data?.lead) return null;
  const { lead, facts, messages, calls, replies, handoffs, runs } = data;
  const unsub = lead.status === "unsubscribed";
  const byTime = <T,>(xs: T[], k: keyof T) => [...xs].sort((a, b) => String(b[k] ?? "").localeCompare(String(a[k] ?? "")));
  const open = byTime(messages.filter((m) => (m.status === "pending_approval" || m.status === "approved") && m.id !== hideMessageId), "created_at");
  const sent = byTime(messages.filter((m) => m.status === "sent"), "sent_at");
  const research = byTime(runs.filter((r) => r.workflow === "research"), "started_at")[0];
  const call = byTime(calls.filter((c) => c.status !== "cancelled"), "created_at")[0];
  const handoff = byTime(handoffs, "created_at")[0];

  return (
    <div className="view">
      {onBack && (
        <button className="link left" onClick={onBack}>
          ← 처음으로
        </button>
      )}
      <div className="card company-head">
        <div className="row">
          <ScoreBadge score={lead.score} />
          <div className="grow">
            <h2>{lead.company_name}</h2>
            <div className="muted small">
              {lead.company_domain ?? "도메인 미상"} · {SOURCE_LABELS[lead.source]}
            </div>
          </div>
          <StatusBadge status={lead.status} />
        </div>
        {!editContact ? (
          <div className="row mt small">
            <span className="grow muted">
              👤 {lead.name || "담당자 미상"} {lead.title} · {lead.email ?? "이메일 없음"}
            </span>
            <button className="link" onClick={() => setEditContact(true)}>
              {lead.email ? "고치기" : "담당자 입력"}
            </button>
          </div>
        ) : (
          <ContactForm lead={lead} onDone={() => setEditContact(false)} />
        )}
      </div>

      {lead.unsubscribe_pending && (
        <div className="notice warn">
          <b>수신 거부 의사 확인 필요</b> — AI가 수신 거부로 보았지만 확신도가 0.9 미만입니다. 담당자가 확인할 때까지 연락을 멈춥니다.
          <div className="row mt">
            <button className="btn small danger" onClick={() => confirmUnsubscribe(leadId, true)}>
              수신 거부로 확정
            </button>
            <button className="btn small" onClick={() => confirmUnsubscribe(leadId, false)}>
              수신 거부 아님
            </button>
          </div>
        </div>
      )}
      {unsub && <div className="notice err">⛔ 수신 거부한 고객입니다. 이 고객에게는 메일 초안·발송·전화를 모두 멈췄습니다.</div>}

      <div className="action-bar">
        <button className="btn" disabled={agent.state.busy || unsub} onClick={() => agent.run(`${lead.company_name} 리서치`, (h) => researchLead(leadId, h))}>
          {facts.length ? "다시 리서치" : "리서치"}
        </button>
        <button
          className="btn primary"
          disabled={agent.state.busy || unsub || !facts.length}
          title={!facts.length ? "리서치를 먼저 해 주세요" : ""}
          onClick={async () => {
            const m = await agent.run(`${lead.company_name} 첫 메일 초안`, (h) => draftLead(leadId, h));
            if (m) toast("초안을 만들었습니다. 승인 전에는 발송되지 않습니다.");
          }}
        >
          ✉️ 첫 메일 초안
        </button>
        <button
          className="btn"
          disabled={agent.state.busy || !facts.length}
          onClick={async () => {
            const h = await agent.run(`${lead.company_name} 인계 요약`, (hk) => handoffLead(leadId, "담당자 판단으로 인계", hk));
            if (h) toast("인계 요약을 만들었습니다");
          }}
        >
          SDR 인계 요약
        </button>
        {!unsub && (
          <button
            className="btn danger-ghost"
            onClick={async () => {
              if (!confirm(`${lead.company_name}을(를) 수신 거부로 처리할까요? 모든 발송과 전화가 멈춥니다.`)) return;
              await unsubscribeLead(leadId, "담당자가 수신 거부 처리");
              toast("수신 거부로 처리했습니다");
            }}
          >
            수신 거부
          </button>
        )}
      </div>

      {open.map((m) => (
        <MessageCard key={m.id} message={m} />
      ))}

      {call && (
        <details className="card" open={!replies.length}>
          <summary>
            <b>📞 전화 팔로업 스크립트</b> <span className="muted small">권장 {kstTime(call.due_at)} · {call.script_by === "rule" ? "기본 스크립트" : "AI가 회사에 맞춰 작성"}</span>
          </summary>
          <p className="muted small">첫 메일 1시간 뒤(평일 업무 시간) SDR이 직접 겁니다: 수신 확인 → 미팅 시기 → Compelling Reason.</p>
          <pre className="script">{call.status === "on_hold" ? `⏸ 보류: ${call.hold_reason}\n\n` : ""}{call.script_text}</pre>
          <button className="btn small" onClick={() => navigator.clipboard.writeText(call.script_text ?? "").then(() => toast("복사했습니다"))}>
            복사
          </button>
        </details>
      )}

      {replies.length > 0 && (
        <details className="card" open>
          <summary>
            <b>고객 답장</b> <span className="muted small">{replies.length}건</span>
          </summary>
          <ul className="history">
            {byTime(replies, "received_at").map((r) => (
              <li key={r.id}>
                <span className="muted small">{kstTime(r.received_at)}</span>{" "}
                <b>
                  {CLASS_LABELS[r.classification]} → {ACTION_LABELS[r.action]}
                </b>{" "}
                <span className="muted small">({r.by === "rule" ? "규칙" : `AI 확신도 ${Math.round(r.confidence * 100)}%`})</span>
                <div className="small ellipsis2">{r.body}</div>
              </li>
            ))}
          </ul>
        </details>
      )}

      {handoff && (
        <details className="card" open>
          <summary>
            <b>SDR 인계 요약</b> <span className="muted small">{kstTime(handoff.created_at)}</span>
          </summary>
          <pre className="script">{handoff.text}</pre>
          <button className="btn small" onClick={() => navigator.clipboard.writeText(handoff.text).then(() => toast("복사했습니다"))}>
            복사
          </button>
        </details>
      )}

      <details className="card" open={!open.length && !sent.length}>
        <summary>
          <b>회사 카드</b> <span className="muted small">출처가 확인된 사실 {facts.length}개</span>
        </summary>
        {!facts.length ? (
          <p className="muted small">아직 리서치 전입니다.</p>
        ) : (
          <ul className="facts">
            {[...facts].sort((x, y) => FACT_FIELDS.indexOf(x.field) - FACT_FIELDS.indexOf(y.field)).map((f) => (
              <li key={f.id}>
                <span className="fact-label">{FACT_LABELS[f.field] ?? f.field}</span>
                <span className="grow">{f.value}</span>
                <a href={f.source_url} target="_blank" rel="noreferrer" className="src" title={f.source_url}>
                  {SRC_LABEL[f.source_type] ?? "출처"}
                </a>
              </li>
            ))}
          </ul>
        )}
      </details>

      {lead.score && (
        <details className="card">
          <summary>
            <b>선별 근거</b> <span className="muted small">규칙 점수 {lead.score.score}점</span>
          </summary>
          <ScoreDetail score={lead.score} />
        </details>
      )}

      {research && <RunTrace run={research} />}

      {sent.length > 0 && (
        <details className="card">
          <summary>
            <b>보낸 메일</b> <span className="muted small">{sent.length}통</span>
          </summary>
          {sent.map((m) => (
            <div key={m.id} className="sent">
              <span className="muted small">{kstTime(m.sent_at)} · {m.kind === "initial" ? "첫 메일" : "답변"}</span>
              <div>
                <b>{m.subject}</b>
              </div>
            </div>
          ))}
        </details>
      )}
    </div>
  );
}

function ContactForm({ lead, onDone }: { lead: Lead; onDone: () => void }) {
  const toast = useToast();
  const [c, setC] = useState({ name: lead.name ?? "", title: lead.title ?? "", email: lead.email ?? "" });
  return (
    <div className="form mt">
      <div className="row2">
        <label>
          이름
          <input value={c.name} onChange={(e) => setC({ ...c, name: e.target.value })} />
        </label>
        <label>
          직급
          <input value={c.title} onChange={(e) => setC({ ...c, title: e.target.value })} />
        </label>
      </div>
      <label>
        이메일
        <input value={c.email} placeholder="name@company.com" onChange={(e) => setC({ ...c, email: e.target.value })} />
      </label>
      <div className="row">
        <span className="grow" />
        <button className="btn small" onClick={onDone}>
          취소
        </button>
        <button
          className="btn small primary"
          onClick={async () => {
            try {
              await updateContact(lead.id, c);
              onDone();
            } catch (e: any) {
              toast(e.message, "err");
            }
          }}
        >
          저장
        </button>
      </div>
    </div>
  );
}

/** 에이전트가 무엇을 왜 봤는지: 판단(이유 한 줄)과 도구 호출을 순서대로 */
function RunTrace({ run }: { run: Run }) {
  const items = run.steps.filter((s) => (s.kind === "llm" && s.text?.trim()) || s.kind === "tool");
  return (
    <details className="card">
      <summary>
        <b>조사 과정</b>{" "}
        <span className="muted small">
          {run.steps.filter((s) => s.kind === "tool").length}번 도구 호출 · {run.model} · {kstTime(run.started_at)}
        </span>
      </summary>
      <ol className="trace">
        {items.map((s) =>
          s.kind === "llm" ? (
            <li key={s.step_no} className="why">
              💭 {s.text!.trim().slice(0, 200)}
            </li>
          ) : (
            <li key={s.step_no} className={s.is_error ? "err" : ""}>
              {s.is_error ? "⚠️" : "✓"} {stepSummary(s)}
            </li>
          ),
        )}
      </ol>
      <p className="muted small">이번 실행에서 도구가 실제로 돌려준 주소만 출처로 인정합니다. 출처가 없는 사실은 버립니다.</p>
    </details>
  );
}
