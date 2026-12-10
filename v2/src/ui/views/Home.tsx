import { useEffect, useState } from "react";
import { cleanDomain, draftLead, intakeLeads, loadSampleLeads, researchLead, triageReply } from "../../lib/actions";
import { db, getSettings } from "../../lib/store";
import type { CallTask, Lead, LeadSource, Message } from "../../lib/types";
import { SOURCE_LABELS } from "../../lib/scoring";
import { guessCompany, isGmail, readActivePage, readOpenGmail, type GmailMail, type PageInfo } from "../browser";
import { AgentProgress, ScoreBadge, StatusBadge, useToast } from "../components";
import { useAgentRun, useLive } from "../hooks";
import { useNav } from "../nav";
import { ACTION_LABELS, CLASS_LABELS } from "../../workflows/reply";

export function Home() {
  const nav = useNav();
  const toast = useToast();
  const agent = useAgentRun();
  const { data } = useLive(async () => {
    const [leads, messages, calls, s] = await Promise.all([db.list<Lead>("lead"), db.list<Message>("message"), db.list<CallTask>("call"), getSettings()]);
    return { leads, messages, calls, s };
  });
  const [batchN, setBatchN] = useState(3);

  if (!data) return null;
  const { leads, messages, calls, s } = data;
  const hasKey = s.provider === "claude" ? !!s.anthropic_key : !!s.gemini_key;
  const count = (st: Lead["status"]) => leads.filter((l) => l.status === st).length;
  const pending = messages.filter((m) => m.status === "pending_approval").length;
  const approved = messages.filter((m) => m.status === "approved").length;
  const now = Date.now();
  const due = calls.filter((c) => c.status === "scheduled" && new Date(c.due_at).getTime() <= now).length;
  const upcoming = calls.filter((c) => c.status === "scheduled" && new Date(c.due_at).getTime() > now).length;
  const held = calls.filter((c) => c.status === "on_hold").length;
  const newLeads = leads.filter((l) => l.status === "new");

  // 새 리드를 오래 기다린 순서로 골라 리서치 → 초안까지 (초안은 승인 대기로 멈춘다)
  const runPipeline = async () => {
    const targets = [...newLeads].sort((a, b) => a.inbound_at.localeCompare(b.inbound_at)).slice(0, batchN);
    if (!targets.length) return;
    await agent.run(`자동 실행: 새 리드 ${targets.length}건 리서치 → 첫 메일 초안`, async (hooks) => {
      let done = 0;
      for (const l of targets) {
        if (hooks.signal.aborted) break;
        await researchLead(l.id, hooks);
        await draftLead(l.id, hooks);
        done++;
        toast(`${l.company_name}: 리서치와 초안 완료 (${done}/${targets.length})`);
      }
      return done;
    });
  };

  return (
    <div className="view">
      {!hasKey && (
        <div className="card setup">
          <b>시작하려면 API 키가 필요합니다</b>
          <p className="small">
            서버가 없어서 AI 호출은 이 브라우저에서 바로 합니다. {s.provider === "claude" ? "Claude" : "Gemini"} API 키를 설정에 넣어 주세요. 키는 이 브라우저에만 저장됩니다.
          </p>
          <button className="btn primary" onClick={() => nav.go("settings")}>
            설정 열기
          </button>
        </div>
      )}

      <GmailReplyCard leads={leads} />
      <PageCapture leads={leads} />

      <h3 className="section-title">오늘 할 일</h3>
      <div className="todo-grid">
        <button className={`todo ${due ? "alert" : ""}`} onClick={() => nav.go("calls")}>
          <b>{due}</b>
          <span>전화할 시간</span>
          <small>{upcoming ? `예정 ${upcoming}건` : held ? `보류 ${held}건` : "메일 1시간 뒤"}</small>
        </button>
        <button className={`todo ${pending ? "warn" : ""}`} onClick={() => nav.go("approvals")}>
          <b>{pending}</b>
          <span>승인 대기</span>
          <small>{approved ? `발송 확인 ${approved}건` : "사람이 승인해야 발송"}</small>
        </button>
        <button className={`todo ${count("needs_human") ? "warn" : ""}`} onClick={() => nav.go("leads")}>
          <b>{count("needs_human")}</b>
          <span>판단 필요</span>
          <small>애매한 답장 등</small>
        </button>
        <button className="todo" onClick={() => nav.go("leads")}>
          <b>{newLeads.length}</b>
          <span>새 리드</span>
          <small>전체 {leads.length}건</small>
        </button>
      </div>

      {leads.length === 0 ? (
        <div className="card">
          <b>리드가 아직 없습니다</b>
          <p className="small">평가용 샘플 리드(KOSPI·KOSDAQ 상장사 + 가상 담당자, 이메일은 발송 불가능한 .example 주소)를 불러오거나, 지금 보는 회사 페이지에서 바로 추가하세요.</p>
          <button
            className="btn"
            onClick={async () => {
              const r = await loadSampleLeads();
              toast(`샘플 리드 ${r.created.length}건 추가, ${r.merged.length}건은 같은 회사로 병합했습니다`);
            }}
          >
            샘플 리드 불러오기
          </button>
        </div>
      ) : (
        <div className="card">
          <b>에이전트 자동 실행</b>
          <p className="small">새 리드를 골라 홈페이지·DART·뉴스를 조사하고 첫 메일 초안까지 씁니다. 발송은 하지 않고 승인 대기에서 멈춥니다.</p>
          <div className="row">
            <select value={batchN} onChange={(e) => setBatchN(Number(e.target.value))} aria-label="몇 건 실행할지">
              {[1, 2, 3, 5, 10].map((n) => (
                <option key={n} value={n}>
                  {n}건
                </option>
              ))}
            </select>
            <button className="btn primary" disabled={!hasKey || agent.state.busy || !newLeads.length} onClick={runPipeline}>
              리서치 → 초안 실행
            </button>
          </div>
        </div>
      )}
      <AgentProgress state={agent.state} onCancel={agent.cancel} onClose={agent.clear} />

      {leads.length > 0 && (
        <>
          <h3 className="section-title">우선순위 상위 리드</h3>
          <ul className="lead-list">
            {[...leads]
              .filter((l) => l.score && !["unsubscribed", "handed_off"].includes(l.status))
              .sort((a, b) => (b.score?.score ?? 0) - (a.score?.score ?? 0))
              .slice(0, 5)
              .map((l) => (
                <li key={l.id} onClick={() => nav.openLead(l.id)}>
                  <ScoreBadge score={l.score} />
                  <div className="grow">
                    <b>{l.company_name}</b>
                    <div className="muted small">
                      {l.name} {l.title} · {l.score?.tags.slice(0, 3).join(" · ")}
                    </div>
                  </div>
                  <StatusBadge status={l.status} />
                </li>
              ))}
          </ul>
        </>
      )}
    </div>
  );
}

/** 지금 보는 페이지의 회사를 리드로 추가 (확장 프로그램이라서 가능한 기능) */
function PageCapture({ leads }: { leads: Lead[] }) {
  const nav = useNav();
  const toast = useToast();
  const agent = useAgentRun();
  const [page, setPage] = useState<PageInfo | null>(null);
  const [form, setForm] = useState({ company_name: "", company_domain: "", name: "", email: "", title: "", source: "web_inquiry" as LeadSource, notes: "" });
  const [open, setOpen] = useState(false);

  const load = async () => {
    const cap = await db.getRaw<any>("ui:capture");
    const p = await readActivePage();
    setPage(p);
    if (!p) return;
    const g = guessCompany(p);
    setForm((f) => ({ ...f, company_name: g.company, company_domain: g.domain, notes: [p.description, cap?.selection].filter(Boolean).join("\n").slice(0, 300) }));
    if (cap && Date.now() - cap.at < 60000) {
      setOpen(true);
      await db.setRaw("ui:capture", null);
    }
  };
  useEffect(() => {
    load();
    const onAct = () => load();
    const onUpd = (_id: number, info: chrome.tabs.TabChangeInfo) => info.status === "complete" && load();
    chrome.tabs.onActivated.addListener(onAct);
    chrome.tabs.onUpdated.addListener(onUpd);
    const onStore = (ch: Record<string, chrome.storage.StorageChange>) => ch["ui:capture"]?.newValue && load();
    chrome.storage.onChanged.addListener(onStore);
    return () => {
      chrome.tabs.onActivated.removeListener(onAct);
      chrome.tabs.onUpdated.removeListener(onUpd);
      chrome.storage.onChanged.removeListener(onStore);
    };
  }, []);

  if (!page || isGmail(page.url)) return null;
  const domain = cleanDomain(form.company_domain);
  const existing = leads.find((l) => domain && cleanDomain(l.company_domain) === domain);

  const add = async (thenResearch: boolean) => {
    const r = await intakeLeads([{ ...form, company_domain: domain }], "page_capture");
    const lead = r.created[0] ?? r.merged[0];
    if (!lead) return toast(r.skipped[0]?.reason ?? "추가하지 못했습니다", "err");
    toast(r.created.length ? `${lead.company_name}을(를) 리드로 추가했습니다` : `이미 있는 리드(${lead.company_name})에 병합했습니다`);
    setOpen(false);
    if (thenResearch) {
      await agent.run(`${lead.company_name} 리서치`, (h) => researchLead(lead.id, h));
    }
  };

  return (
    <div className="card page-card">
      <div className="row">
        <span className="pill">지금 보는 페이지</span>
        <span className="muted small ellipsis grow">{page.title || page.url}</span>
      </div>
      {existing ? (
        <div className="row mt">
          <ScoreBadge score={existing.score} />
          <div className="grow">
            <b>{existing.company_name}</b> <StatusBadge status={existing.status} />
            <div className="muted small">이미 리드로 등록된 회사입니다</div>
          </div>
          <button className="btn small" onClick={() => nav.openLead(existing.id)}>
            열기
          </button>
        </div>
      ) : !open ? (
        <div className="row mt">
          <div className="grow">
            <b>{form.company_name || "회사"}</b> <span className="muted small">{domain}</span>
          </div>
          <button className="btn small primary" onClick={() => setOpen(true)}>
            리드로 추가
          </button>
        </div>
      ) : (
        <div className="form mt">
          <label>
            회사명
            <input value={form.company_name} onChange={(e) => setForm({ ...form, company_name: e.target.value })} />
          </label>
          <label>
            도메인
            <input value={form.company_domain} onChange={(e) => setForm({ ...form, company_domain: e.target.value })} />
          </label>
          <div className="row2">
            <label>
              담당자
              <input value={form.name} placeholder="(선택)" onChange={(e) => setForm({ ...form, name: e.target.value })} />
            </label>
            <label>
              직급
              <input value={form.title} placeholder="(선택)" onChange={(e) => setForm({ ...form, title: e.target.value })} />
            </label>
          </div>
          <div className="row2">
            <label>
              이메일
              <input value={form.email} placeholder="(선택)" onChange={(e) => setForm({ ...form, email: e.target.value })} />
            </label>
            <label>
              유입 경로
              <select value={form.source} onChange={(e) => setForm({ ...form, source: e.target.value as LeadSource })}>
                {Object.entries(SOURCE_LABELS).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <label>
            메모
            <textarea rows={2} value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} />
          </label>
          <div className="row">
            <button className="btn" onClick={() => setOpen(false)}>
              취소
            </button>
            <span className="grow" />
            <button className="btn" disabled={!form.company_name} onClick={() => add(false)}>
              추가만
            </button>
            <button className="btn primary" disabled={!form.company_name || agent.state.busy} onClick={() => add(true)}>
              추가하고 리서치
            </button>
          </div>
        </div>
      )}
      <AgentProgress state={agent.state} onCancel={agent.cancel} onClose={agent.clear} />
    </div>
  );
}

/** Gmail에서 열어 둔 답장을 읽어 분류한다 */
function GmailReplyCard({ leads }: { leads: Lead[] }) {
  const nav = useNav();
  const toast = useToast();
  const agent = useAgentRun();
  const [mail, setMail] = useState<GmailMail | null>(null);
  const [onGmail, setOnGmail] = useState(false);
  const [leadId, setLeadId] = useState("");
  const [result, setResult] = useState<any>(null);

  const load = async () => {
    const p = await readActivePage();
    const gm = isGmail(p?.url);
    setOnGmail(gm);
    if (!gm) return setMail(null);
    try {
      const m = await readOpenGmail();
      setMail(m);
      const match = m?.sender && leads.find((l) => l.email?.toLowerCase() === m.sender!.toLowerCase());
      if (match) setLeadId(match.id);
    } catch {
      setMail(null);
    }
  };
  useEffect(() => {
    load();
    const onUpd = (_id: number, info: chrome.tabs.TabChangeInfo) => (info.status === "complete" || info.url) && setTimeout(load, 800);
    const onAct = () => load();
    chrome.tabs.onUpdated.addListener(onUpd);
    chrome.tabs.onActivated.addListener(onAct);
    return () => {
      chrome.tabs.onUpdated.removeListener(onUpd);
      chrome.tabs.onActivated.removeListener(onAct);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [leads.length]);

  if (!onGmail) return null;
  const contactable = leads.filter((l) => ["contacted", "replied", "needs_human", "awaiting_approval"].includes(l.status));
  return (
    <div className="card gmail-card">
      <div className="row">
        <span className="pill gmail">Gmail</span>
        <b className="grow">열어 둔 답장 분류하기</b>
        <button className="link" onClick={load}>
          다시 읽기
        </button>
      </div>
      {!mail ? (
        <p className="muted small">리드가 보낸 답장 메일을 열면 여기서 읽어 분류합니다.</p>
      ) : (
        <>
          <p className="small">
            <b>{mail.senderName}</b> &lt;{mail.sender}&gt; · {mail.subject}
          </p>
          <blockquote className="quote">{mail.body.slice(0, 400)}</blockquote>
          <div className="row">
            <select className="grow" value={leadId} onChange={(e) => setLeadId(e.target.value)} aria-label="어느 리드의 답장인지">
              <option value="">리드 선택…</option>
              {(contactable.length ? contactable : leads).map((l) => (
                <option key={l.id} value={l.id}>
                  {l.company_name} · {l.name} ({l.email})
                </option>
              ))}
            </select>
            <button
              className="btn primary"
              disabled={!leadId || agent.state.busy}
              onClick={async () => {
                const r = await agent.run("답장 분류", (h) => triageReply(leadId, mail.body, h));
                if (r) {
                  setResult(r);
                  toast(`분류: ${CLASS_LABELS[r.triage.classification]} → ${ACTION_LABELS[r.triage.action]}`);
                }
              }}
            >
              분류
            </button>
          </div>
        </>
      )}
      <AgentProgress state={agent.state} onCancel={agent.cancel} onClose={agent.clear} />
      {result && (
        <div className="notice ok mt">
          <b>{CLASS_LABELS[result.triage.classification]}</b> (확신도 {Math.round(result.triage.confidence * 100)}%, {result.triage.by === "rule" ? "규칙" : "AI"}) → {ACTION_LABELS[result.triage.action]}
          <div className="small">{result.triage.reason}</div>
          <button className="link" onClick={() => nav.openLead(leadId)}>
            리드 열기
          </button>
        </div>
      )}
    </div>
  );
}
