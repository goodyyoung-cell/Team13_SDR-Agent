// 모듈 4: 인간 SDR 인계 요약 (모듈 3 스크리닝 콜은 '확인할 질문'으로 축소해 여기에 포함).
// 사실 부분(리서치, 접촉 이력, 선별 근거)은 코드가 기록에서 그대로 옮긴다. LLM이 바꿀 수 없다.
// LLM은 해석 부분(관심사, 권장 후속 조치, 고객 맞춤 스크리닝 질문)만 쓴다. 실패해도 기본 질문과 사실 부분으로 인계 자료를 만든다.

import { runAgent } from "../agent/loop";
import type { LLM } from "../agent/llm";
import type { CallTask, Fact, Lead, Message, Reply } from "../lib/types";
import { FACT_LABELS } from "./research";

export const SCREENING_TOPICS: Record<string, string> = { purpose: "도입 목적", environment: "사용 환경", decision: "의사결정 구조", timing: "도입 시점" };
const DEFAULT_QUESTIONS: Record<string, string> = {
  purpose: "지금 고객 문의 응대에서 가장 해결하고 싶은 문제는 무엇인가요?",
  environment: "상담 인원과 월 문의량, 주로 쓰는 채널(메일·채팅·카카오톡)은 어떻게 되나요?",
  decision: "도입 검토에는 어느 분들이 참여하고, 최종 결정은 누가 하시나요?",
  timing: "언제까지 도입하거나 결정하실 계획인가요?",
};
export const CALL_OUTCOME_LABELS: Record<string, string> = {
  interested: "관심",
  not_now: "나중에",
  needs_info: "자료 요청",
  no_answer: "부재",
  voicemail: "음성 메시지 남김",
  wrong_contact: "담당자 아님",
  unsubscribe: "연락 거부",
};

const SYSTEM = `당신은 노바웍스 SDR 팀의 인계 담당 에이전트입니다.
AI가 처리한 리드를 인간 SDR에게 넘기며, 담당자가 바로 상담을 준비할 수 있도록 해석을 덧붙입니다.

규칙:
- 주어진 기록(리서치 사실, 메일, 답장)에 있는 내용만 근거로 씁니다. 추측은 "추정"이라고 표시합니다.
- interests: 고객이 관심을 보인 주제 (답장·문의 메모 근거). 없으면 빈 목록.
- recommended_actions: 담당자가 다음에 할 일 2~4개, 구체적으로.
- call_insights(전화 팔로업 기록)가 있으면 희망 미팅 시기와 Compelling Reason을 관심사·권장 조치에 반영합니다.
- screening_questions: purpose(도입 목적), environment(사용 환경), decision(의사결정 구조), timing(도입 시점) 네 가지 각각에 대해 이 고객 상황에 맞춘 질문 하나씩. 이미 답장에서 확인된 항목은 그 내용을 확인하는 질문으로 씁니다.
- 마지막에 submit_handoff를 호출합니다.`;

export function baseSummary(lead: Lead, facts: Fact[], messages: Message[], replies: Reply[], calls: CallTask[], reason: string) {
  const history = [
    ...messages.filter((m) => m.status === "sent").map((m) => ({ at: m.sent_at ?? m.created_at, type: `메일(${m.kind === "initial" ? "첫 메일" : "답변"})`, detail: m.subject })),
    ...replies.map((r) => ({ at: r.received_at, type: "답장", detail: `${r.classification} · ${r.body.slice(0, 120)}` })),
    ...calls.filter((c) => c.status === "done").map((c) => ({ at: c.called_at ?? "", type: "전화", detail: `${CALL_OUTCOME_LABELS[c.outcome ?? ""] ?? c.outcome} · ${(c.outcome_notes ?? "").slice(0, 120)}` })),
  ].sort((a, b) => String(a.at).localeCompare(String(b.at)));
  const callInsights = calls
    .filter((c) => c.status === "done")
    .map((c) => ({ called_at: c.called_at, outcome: CALL_OUTCOME_LABELS[c.outcome ?? ""] ?? c.outcome, email_received: c.email_received, meeting_preference: c.meeting_preference, compelling_reason: c.compelling_reason }));
  return {
    lead: { id: lead.id, name: lead.name, company_name: lead.company_name, title: lead.title, email: lead.email, source: lead.source, inbound_at: lead.inbound_at },
    handoff_reason: reason,
    research: facts.map((f) => ({ field: f.field, value: f.value, source_url: f.source_url })),
    selection: { score: lead.score?.score, tags: lead.score?.tags ?? [], breakdown: lead.score?.breakdown ?? {}, note: "점수는 규칙 기반이며, 영업기회 등록 여부는 담당자가 결정합니다." },
    contact_history: history,
    call_insights: callInsights,
    interests: [] as string[],
    recommended_actions: ["답장 내용을 확인하고 스크리닝 미팅 일정을 잡는다."],
  };
}

const questions = (given?: Record<string, string>) =>
  Object.entries(SCREENING_TOPICS).map(([topic, label]) => ({ topic, label, question: String(given?.[topic] || DEFAULT_QUESTIONS[topic]).trim() }));

export async function runHandoff(lead: Lead, facts: Fact[], messages: Message[], replies: Reply[], calls: CallTask[], llm: LLM | null, reason: string, signal?: AbortSignal) {
  const summary = baseSummary(lead, facts, messages, replies, calls, reason);
  if (!llm) return { run_id: undefined, summary, questions: questions(), by: "rule" as const };
  const record = { ...summary, lead_notes: lead.notes };
  delete (record as any).interests;
  delete (record as any).recommended_actions;
  const result = await runAgent(
    llm,
    SYSTEM,
    `다음 리드를 인간 SDR에게 인계합니다. 기록:\n${JSON.stringify(record)}`,
    [
      {
        name: "submit_handoff",
        description: "인계 요약의 해석 부분을 제출한다.",
        input_schema: {
          type: "object",
          properties: {
            interests: { type: "array", items: { type: "string" } },
            recommended_actions: { type: "array", items: { type: "string" } },
            screening_questions: {
              type: "object",
              properties: Object.fromEntries(Object.entries(SCREENING_TOPICS).map(([k, v]) => [k, { type: "string", description: v }])),
              required: Object.keys(SCREENING_TOPICS),
            },
          },
          required: ["interests", "recommended_actions", "screening_questions"],
        },
        fn: (a) => a,
        terminal: true,
      },
    ],
    { workflow: "handoff", trigger: "manual", lead_id: lead.id, max_steps: 3, signal },
  );
  const out = result.terminal_output ?? {};
  if (out.interests?.length) summary.interests = out.interests;
  if (out.recommended_actions?.length) summary.recommended_actions = out.recommended_actions;
  return { run_id: result.run_id, summary, questions: questions(out.screening_questions), by: (result.terminal_output ? "agent" : "rule") as "agent" | "rule" };
}

export function renderHandoffText(summary: ReturnType<typeof baseSummary>, qs: { label: string; question: string }[]): string {
  const { lead, selection: sel } = summary;
  const L = [
    `[인계] ${lead.company_name} · ${lead.name || "이름 미상"} (${lead.title || "직급 미상"})`,
    `인계 사유: ${summary.handoff_reason}`,
    `선별 점수: ${sel.score ?? "-"}점 · ${sel.tags.join(", ")}`,
    "",
    "■ 리서치",
    ...(summary.research.length ? summary.research.map((f) => `- ${FACT_LABELS[f.field] ?? f.field}: ${f.value} (${f.source_url})`) : ["- (출처 있는 사실 없음)"]),
    "",
    "■ 접촉 이력",
    ...(summary.contact_history.length ? summary.contact_history.map((e) => `- ${e.at ? new Date(e.at).toLocaleString("ko-KR") : ""} ${e.type} ${e.detail ?? ""}`) : ["- (없음)"]),
  ];
  for (const ci of summary.call_insights) {
    const received = ci.email_received === true ? "받음" : ci.email_received === false ? "못 받음" : "확인 안 함";
    L.push("", `■ 전화 팔로업 (${ci.called_at ? new Date(ci.called_at).toLocaleString("ko-KR") : ""} · ${ci.outcome})`, `- 메일 수신: ${received}`, `- 희망 미팅 시기: ${ci.meeting_preference || "-"}`, `- Compelling Reason: ${ci.compelling_reason || "-"}`);
  }
  L.push("", "■ 관심사", ...(summary.interests.length ? summary.interests.map((i) => `- ${i}`) : ["- (확인된 관심사 없음)"]));
  L.push("", "■ 권장 후속 조치", ...summary.recommended_actions.map((a) => `- ${a}`));
  L.push("", "■ 스크리닝에서 확인할 질문", ...qs.map((q) => `- ${q.label}: ${q.question}`), "", sel.note);
  return L.join("\n");
}
