import { useState } from "react";
import { recordCallOutcome } from "../../lib/actions";
import { db } from "../../lib/store";
import type { CallOutcome, CallTask, Lead } from "../../lib/types";
import { CALL_OUTCOME_LABELS } from "../../workflows/handoff";
import { Empty, kstTime, relTime, useToast } from "../components";
import { useLive } from "../hooks";
import { useNav } from "../nav";

export function Calls() {
  const { data } = useLive(async () => {
    const [calls, leads] = await Promise.all([db.list<CallTask>("call"), db.list<Lead>("lead")]);
    return { calls: calls.sort((a, b) => a.due_at.localeCompare(b.due_at)), leads: new Map(leads.map((l) => [l.id, l])) };
  });
  const [tab, setTab] = useState<"todo" | "done">("todo");
  if (!data) return null;
  const now = Date.now();
  const todo = data.calls.filter((c) => c.status === "scheduled" || c.status === "on_hold");
  const done = data.calls.filter((c) => c.status === "done" || c.status === "cancelled").reverse();
  return (
    <div className="view">
      <p className="muted small">첫 메일을 보내고 1시간 뒤(평일 9~18시) 담당자가 직접 전화합니다. 목적: 메일 수신 확인 · 희망 미팅 시기 · Compelling Reason. 수신 거부 외에는 전화가 취소되지 않습니다.</p>
      <div className="seg">
        <button className={tab === "todo" ? "on" : ""} onClick={() => setTab("todo")}>
          해야 할 전화 ({todo.length})
        </button>
        <button className={tab === "done" ? "on" : ""} onClick={() => setTab("done")}>
          완료·취소 ({done.length})
        </button>
      </div>
      {(tab === "todo" ? todo : done).length === 0 && <Empty>{tab === "todo" ? "예정된 전화가 없습니다. 첫 메일을 보낸 것으로 표시하면 생깁니다." : "기록이 없습니다."}</Empty>}
      {(tab === "todo" ? todo : done).map((c) => (
        <CallCard key={c.id} task={c} lead={data.leads.get(c.lead_id)} due={c.status === "scheduled" && new Date(c.due_at).getTime() <= now} />
      ))}
    </div>
  );
}

function CallCard({ task, lead, due }: { task: CallTask; lead?: Lead; due: boolean }) {
  const nav = useNav();
  const toast = useToast();
  const [open, setOpen] = useState(due);
  const [rec, setRec] = useState({ outcome: "interested" as CallOutcome, email_received: null as boolean | null, meeting_preference: "", compelling_reason: "", outcome_notes: "" });
  const [recording, setRecording] = useState(false);
  const active = task.status === "scheduled" || task.status === "on_hold";
  return (
    <div className={`card call ${due ? "due" : ""} ${task.status}`}>
      <div className="row">
        <span className={`pill ${due ? "alert" : ""}`}>{task.status === "on_hold" ? "보류" : task.status === "done" ? CALL_OUTCOME_LABELS[task.outcome ?? ""] : task.status === "cancelled" ? "취소" : due ? "지금 전화" : relTime(task.due_at)}</span>
        <button className="link grow left" onClick={() => lead && nav.openLead(lead.id)}>
          <b>{lead?.company_name}</b> {lead?.name} {lead?.title}
        </button>
        <span className="muted small">{kstTime(task.due_at)}</span>
      </div>
      <div className="small">
        📞 {lead?.phone ?? "번호 없음"} {task.script_by === "agent" ? <span className="tag">AI 맞춤 스크립트</span> : <span className="tag">기본 스크립트{active ? " (AI 준비 중일 수 있음)" : ""}</span>}
      </div>
      {task.hold_reason && <div className="notice warn small">{task.hold_reason}</div>}
      {task.script?.notices?.map((n: any, i: number) => (
        <div key={i} className="notice warn small">
          {n.text}
        </div>
      ))}
      <button className="link" onClick={() => setOpen((v) => !v)}>
        {open ? "스크립트 접기" : "콜 스크립트 보기"}
      </button>
      {open && <pre className="script">{task.script_text}</pre>}
      {task.status === "done" && (
        <div className="small">
          메일 수신: {task.email_received === true ? "받음" : task.email_received === false ? "못 받음" : "-"} · 희망 미팅: {task.meeting_preference || "-"} · Compelling Reason: {task.compelling_reason || "-"}
          {task.outcome_notes && <div className="muted">{task.outcome_notes}</div>}
        </div>
      )}
      {task.status === "scheduled" && !recording && (
        <div className="row mt">
          <span className="grow" />
          <button className="btn small primary" onClick={() => setRecording(true)}>
            통화 결과 기록
          </button>
        </div>
      )}
      {recording && (
        <div className="form mt">
          <label>
            통화 결과
            <select value={rec.outcome} onChange={(e) => setRec({ ...rec, outcome: e.target.value as CallOutcome })}>
              {Object.entries(CALL_OUTCOME_LABELS).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
          </label>
          <label>
            메일 수신
            <select value={String(rec.email_received)} onChange={(e) => setRec({ ...rec, email_received: e.target.value === "null" ? null : e.target.value === "true" })}>
              <option value="null">확인 못 함</option>
              <option value="true">받음</option>
              <option value="false">못 받음</option>
            </select>
          </label>
          <label>
            희망 미팅 시기
            <input value={rec.meeting_preference} placeholder="예: 다음 주 화요일 오후" onChange={(e) => setRec({ ...rec, meeting_preference: e.target.value })} />
          </label>
          <label>
            Compelling Reason
            <input value={rec.compelling_reason} placeholder="예: 3월 성수기 전 응답 시간 단축 필요" onChange={(e) => setRec({ ...rec, compelling_reason: e.target.value })} />
          </label>
          <label>
            메모
            <textarea rows={2} value={rec.outcome_notes} onChange={(e) => setRec({ ...rec, outcome_notes: e.target.value })} />
          </label>
          <div className="row">
            <span className="grow" />
            <button className="btn" onClick={() => setRecording(false)}>
              취소
            </button>
            <button
              className="btn primary"
              onClick={async () => {
                await recordCallOutcome(task.id, rec);
                toast(rec.outcome === "unsubscribe" ? "연락 거부로 기록하고 모든 발송·전화를 중단했습니다" : "통화 결과를 기록했습니다. 인계 요약에 반영됩니다.");
                setRecording(false);
              }}
            >
              저장
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
