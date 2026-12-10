import { useEffect, useState } from "react";
import { approveMessage, gmailComposeUrl, markSent, rejectMessage, reviseMessage } from "../../lib/actions";
import { db } from "../../lib/store";
import type { Fact, Lead, Message, Revision } from "../../lib/types";
import { openTab } from "../browser";
import { AgentProgress, Citations, Empty, kstTime, ScoreBadge, useToast } from "../components";
import { useAgentRun, useLive } from "../hooks";
import { useNav } from "../nav";

export function Approvals() {
  const { data } = useLive(async () => {
    const msgs = await db.list<Message>("message", (m) => m.status === "pending_approval" || m.status === "approved");
    return msgs.sort((a, b) => a.created_at.localeCompare(b.created_at));
  });
  if (!data) return null;
  const approved = data.filter((m) => m.status === "approved");
  const pending = data.filter((m) => m.status === "pending_approval");
  return (
    <div className="view">
      <p className="muted small">AI가 쓴 메일은 사람이 승인해야 나갑니다. 승인하면 Gmail 작성창이 열리고, 보내기 버튼은 담당자가 직접 누릅니다.</p>
      {approved.length > 0 && <h3 className="section-title">발송 확인 ({approved.length})</h3>}
      {approved.map((m) => (
        <MessageCard key={m.id} message={m} showLead />
      ))}
      <h3 className="section-title">승인 대기 ({pending.length})</h3>
      {!pending.length && <Empty>승인할 메일이 없습니다. 리드에서 첫 메일 초안을 만들어 보세요.</Empty>}
      {pending.map((m) => (
        <MessageCard key={m.id} message={m} showLead />
      ))}
    </div>
  );
}

export function MessageCard({ message, showLead }: { message: Message; showLead?: boolean }) {
  const nav = useNav();
  const toast = useToast();
  const [subject, setSubject] = useState(message.subject);
  const [body, setBody] = useState(message.body);
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState("");
  const { data } = useLive(async () => {
    const [lead, facts] = await Promise.all([db.get<Lead>("lead", message.lead_id), db.list<Fact>("fact", (f) => f.lead_id === message.lead_id)]);
    return { lead, facts };
  }, [message.lead_id]);
  // AI가 다시 쓰면 편집 칸도 새 내용으로
  useEffect(() => {
    setSubject(message.subject);
    setBody(message.body);
  }, [message.subject, message.body]);

  const lead = data?.lead;
  const pending = message.status === "pending_approval";
  const edited = subject !== message.subject || body !== message.body;

  const openGmail = (s = subject, b = body) => openTab(gmailComposeUrl(lead?.email ?? "", s, b));

  return (
    <div className={`card msg ${message.status}`}>
      <div className="row">
        <span className={`pill ${message.kind}`}>{message.kind === "initial" ? "첫 메일" : "답장에 대한 답변"}</span>
        {showLead && lead && (
          <button className="link grow left" onClick={() => nav.openLead(lead.id)}>
            <ScoreBadge score={lead.score} /> {lead.company_name} · {lead.name} {lead.title}
          </button>
        )}
        <span className="muted small">{kstTime(message.created_at)}</span>
      </div>
      <div className="muted small">받는 사람: {lead?.email ?? "(이메일 없음)"}</div>
      {pending ? (
        <>
          <input className="subject" value={subject} onChange={(e) => setSubject(e.target.value)} aria-label="제목" />
          <textarea className="body" rows={12} value={body} onChange={(e) => setBody(e.target.value)} aria-label="본문" />
          {edited && <p className="muted small">✏️ 고친 내용으로 승인하면, 무엇을 고쳤는지에서 작성 지침을 배웁니다.</p>}
        </>
      ) : (
        <>
          <b>{message.subject}</b>
          <pre className="mail-body">{message.body}</pre>
        </>
      )}
      <details>
        <summary className="small">근거 {message.citations.length}개 (회사 사실·승인된 자료)</summary>
        <Citations citations={message.citations} facts={data?.facts ?? []} />
      </details>
      {!!message.applied_lessons?.length && (
        <details>
          <summary className="small">지난 피드백에서 배운 작성 지침 {message.applied_lessons.length}개를 반영한 초안입니다</summary>
          <ul className="small">
            {message.applied_lessons.map((l) => (
              <li key={l.id}>{l.text}</li>
            ))}
          </ul>
        </details>
      )}

      {pending ? (
        <>
          <div className="row mt">
            <button className="btn" onClick={() => setRejecting((v) => !v)}>
              반려
            </button>
            <span className="grow" />
            <button
              className="btn primary"
              disabled={lead?.status === "unsubscribed"}
              onClick={async () => {
                try {
                  const r = await approveMessage(message.id, { subject, body });
                  openGmail(r.message.subject, r.message.body);
                  toast("승인했습니다. Gmail 작성창에서 확인하고 보내 주세요.");
                  r.learning.then((x) => x?.saved.length && toast(`고친 내용에서 작성 지침 ${x.saved.length}개를 배웠습니다`));
                } catch (e: any) {
                  toast(e.message, "err");
                }
              }}
            >
              승인하고 Gmail에서 열기
            </button>
          </div>
          {rejecting && (
            <div className="form mt">
              <textarea rows={2} placeholder="반려 사유 (예: 너무 길고 제품 홍보가 많음). 사유에서 작성 지침을 배웁니다." value={reason} onChange={(e) => setReason(e.target.value)} />
              <div className="row">
                <span className="grow" />
                <button
                  className="btn danger"
                  disabled={!reason.trim()}
                  onClick={async () => {
                    const p = rejectMessage(message.id, reason);
                    toast("반려했습니다");
                    const r = await p;
                    if (r?.saved.length) toast(`반려 사유에서 작성 지침 ${r.saved.length}개를 배웠습니다`);
                  }}
                >
                  반려 확정
                </button>
              </div>
            </div>
          )}
          {message.kind === "initial" && <FeedbackBox message={message} />}
        </>
      ) : (
        <div className="row mt">
          <span className="small grow">Gmail에서 보내셨나요? 보낸 것으로 표시하면 1시간 뒤 전화 팔로업 과제가 생깁니다.</span>
          <button className="btn small" onClick={() => openGmail(message.subject, message.body)}>
            Gmail 다시 열기
          </button>
          <button
            className="btn small primary"
            onClick={async () => {
              try {
                const r = await markSent(message.id);
                toast(r.call ? `보낸 것으로 기록했습니다. 전화 팔로업: ${kstTime(r.call.due_at)}` : "보낸 것으로 기록했습니다");
                r.scripting?.then(() => toast("콜 스크립트를 준비했습니다"));
              } catch (e: any) {
                toast(e.message, "err");
              }
            }}
          >
            보냄으로 표시
          </button>
        </div>
      )}
    </div>
  );
}

/** 대화형 피드백: 승인 전 초안을 "이렇게 고쳐 줘"라고 말해 다시 쓰게 하고, 원하면 다음 초안부터 쓸 작성 지침으로 남긴다 */
function FeedbackBox({ message }: { message: Message }) {
  const toast = useToast();
  const agent = useAgentRun();
  const [text, setText] = useState("");
  const [save, setSave] = useState(true);
  const { data: history } = useLive(async () => (await db.list<Revision>("revision", (r) => r.message_id === message.id)).sort((a, b) => a.created_at.localeCompare(b.created_at)), [message.id]);
  return (
    <section className="feedback-box">
      <h4>AI에게 고쳐 달라고 하기</h4>
      {!!history?.length && (
        <ol className="feedback-thread">
          {history.map((r) => (
            <li key={r.id}>
              <div className="bubble human">
                <span className="who">{r.requested_by}</span>
                {r.feedback}
              </div>
              <div className="bubble agent">
                <span className="who">AI</span>피드백대로 다시 썼습니다 · {kstTime(r.created_at)}
              </div>
            </li>
          ))}
        </ol>
      )}
      <textarea rows={2} value={text} maxLength={2000} disabled={agent.state.busy} placeholder="예: 더 짧게 써 줘. 회사 최근 소식으로 시작하고 가격 이야기는 빼 줘" onChange={(e) => setText(e.target.value)} aria-label="초안에 대한 피드백" />
      <div className="row">
        <label className="small grow">
          <input type="checkbox" checked={save} onChange={(e) => setSave(e.target.checked)} /> 앞으로의 초안에도 반영 (작성 지침으로 저장)
        </label>
        <button
          className="btn small primary"
          disabled={agent.state.busy || !text.trim()}
          onClick={async () => {
            const r = await agent.run("피드백대로 다시 쓰기", (h) => reviseMessage(message.id, text.trim(), save, h));
            if (r) {
              toast(`초안을 다시 썼습니다.${r.saved.length ? ` 작성 지침 ${r.saved.length}개를 배워 다음 초안부터 반영합니다.` : ""}`);
              setText("");
            }
          }}
        >
          {agent.state.busy ? "다시 쓰는 중…" : "다시 쓰기"}
        </button>
      </div>
      <AgentProgress state={agent.state} onCancel={agent.cancel} onClose={agent.clear} />
      <p className="muted small">다시 써도 발송되지 않고 승인을 기다립니다. 근거 규칙과 수신 거부 안내는 그대로 지켜집니다.</p>
    </section>
  );
}
