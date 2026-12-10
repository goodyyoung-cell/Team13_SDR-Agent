import { useEffect, useState } from "react";
import { triageReply } from "../../lib/actions";
import { db } from "../../lib/store";
import type { Lead, Message, Reply } from "../../lib/types";
import { ACTION_LABELS, CLASS_LABELS } from "../../workflows/reply";
import { readOpenGmail, type GmailMail, type PageInfo } from "../browser";
import { Empty, ScoreBadge, useToast } from "../components";
import { useAgent, useLive } from "../hooks";
import { CompanyCard } from "./Company";
import { MessageCard } from "./MessageCard";

/** Gmail에서: 열어 둔 고객 답장을 분류하고(수신 거부는 규칙으로 즉시), 질문이면 근거 있는 답변 초안을 답장 창에 넣는다.
 *  메일을 열지 않았으면 승인했지만 아직 '보냄'으로 표시하지 않은 메일을 보여 준다. */
export function GmailPanel({ page }: { page: PageInfo }) {
  const [mail, setMail] = useState<GmailMail | null | undefined>(undefined);
  useEffect(() => {
    let alive = true;
    readOpenGmail()
      .then((m) => alive && setMail(m))
      .catch(() => alive && setMail(null));
    return () => {
      alive = false;
    };
  }, [page.url, page.title]);
  const { data } = useLive(async () => ({ leads: await db.list<Lead>("lead"), approved: await db.list<Message>("message", (m) => m.status === "approved") }));
  if (mail === undefined || !data) return null;
  return mail ? <ReplyTriage mail={mail} leads={data.leads} /> : <Outbox approved={data.approved} />;
}

function Outbox({ approved }: { approved: Message[] }) {
  return (
    <div className="view">
      <div className="card hero">
        <span className="pill gmail">Gmail</span>
        <h2 className="mt">고객 답장을 열어 보세요</h2>
        <p className="muted small">고객이 보낸 답장 메일을 열면, 패널이 읽어서 분류합니다. 수신 거부는 규칙으로 바로 감지해 모든 연락을 멈추고, 질문이면 승인된 자료에 근거한 답변 초안을 만들어 답장 창에 넣어 드립니다.</p>
      </div>
      {approved.length > 0 && <h3 className="section-title">승인했지만 아직 '보냄'으로 표시하지 않은 메일</h3>}
      {approved.map((m) => (
        <MessageCard key={m.id} message={m} />
      ))}
    </div>
  );
}

function ReplyTriage({ mail, leads }: { mail: GmailMail; leads: Lead[] }) {
  const toast = useToast();
  const agent = useAgent();
  const sender = mail.sender?.toLowerCase();
  const matched = sender ? leads.find((l) => l.email?.toLowerCase() === sender) : undefined;
  const [picked, setPicked] = useState("");
  const leadId = matched?.id ?? picked;
  const body = mail.body.trim();
  // 같은 메일을 이미 분류했으면 그 결과를 보여 준다 (두 번 분류하지 않는다)
  const { data } = useLive(async () => {
    if (!leadId) return { reply: undefined, answer: undefined };
    const reply = (await db.list<Reply>("reply", (r) => r.lead_id === leadId && r.body.trim() === body)).sort((a, b) => b.received_at.localeCompare(a.received_at))[0];
    const answer = reply?.answer_message_id ? await db.get<Message>("message", reply.answer_message_id) : undefined;
    return { reply, answer };
  }, [leadId, body]);
  const reply = data?.reply;

  return (
    <div className="view">
      <div className="card">
        <div className="row">
          <span className="pill gmail">Gmail · 열어 둔 메일</span>
          <span className="grow" />
          {matched && (
            <span className="small">
              <ScoreBadge score={matched.score} /> {matched.company_name}
            </span>
          )}
        </div>
        <p className="small mt">
          <b>{mail.senderName}</b> &lt;{mail.sender}&gt; · {mail.subject}
        </p>
        <blockquote className="quote">{body.slice(0, 500)}</blockquote>
        {!matched && (
          <div className="row">
            {leads.length ? (
              <select className="grow" value={picked} onChange={(e) => setPicked(e.target.value)} aria-label="어느 고객의 답장인지">
                <option value="">보낸 사람과 이메일이 같은 고객이 없습니다. 고객을 고르세요…</option>
                {leads.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.company_name} · {l.name ?? ""} {l.email ? `(${l.email})` : ""}
                  </option>
                ))}
              </select>
            ) : (
              <Empty>조사한 회사가 없습니다. 먼저 고객사 홈페이지에서 리서치하고 첫 메일을 보내 보세요.</Empty>
            )}
          </div>
        )}
        {leadId && !reply && (
          <button
            className="btn primary big mt"
            disabled={agent.state.busy}
            onClick={async () => {
              const r = await agent.run("답장 분류", (h) => triageReply(leadId, body, h));
              if (r) toast(`분류: ${CLASS_LABELS[r.triage.classification]} → ${ACTION_LABELS[r.triage.action]}`);
            }}
          >
            📨 이 답장 분류
          </button>
        )}
      </div>

      {reply && (
        <div className={`notice ${reply.action === "unsubscribe" ? "err" : reply.action === "confirm_unsubscribe" || reply.action === "needs_human" ? "warn" : "ok"}`}>
          <b>
            {CLASS_LABELS[reply.classification]} → {ACTION_LABELS[reply.action]}
          </b>{" "}
          <span className="small">({reply.by === "rule" ? "규칙으로 감지" : `AI 확신도 ${Math.round(reply.confidence * 100)}%`})</span>
          <div className="small">{reply.reason}</div>
          {reply.action === "unsubscribe" && <div className="small mt">⛔ 이 고객에게 나갈 메일과 전화를 모두 멈췄습니다. 자동으로 다시 연락하지 않습니다.</div>}
        </div>
      )}
      {data?.answer && <MessageCard message={data.answer} />}
      {leadId && reply && <CompanyCard leadId={leadId} hideMessageId={data?.answer?.id} />}
    </div>
  );
}
