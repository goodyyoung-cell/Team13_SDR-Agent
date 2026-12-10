// 모듈 2-2: 답장 분류와 후속 응대.
// 1. 규칙으로 수신 거부를 먼저 본다. 걸리면 LLM을 부르지 않고 즉시 중단한다 (가장 확실해야 하는 판단).
// 2. 아니면 에이전트가 답장을 분류한다. 질문이면 승인된 자료로 답변 초안을 쓴다.
// 3. 코드가 행동을 정한다. 애매하거나(unclear, 확신도 낮음) 근거가 없으면 사람에게 넘긴다.
// LLM만 수신 거부로 판단한 경우: 확신도 0.9 이상이면 즉시 중단, 미만이면 사람이 확인 (확인 전까지 전화 보류).

import { GroundingError, runAgent } from "../agent/loop";
import type { LLM } from "../agent/llm";
import type { Lead } from "../lib/types";
import { KnowledgeContext } from "../tools/kb";

export const CLASSES = ["interested", "question", "not_now", "not_decision_maker", "out_of_office", "unsubscribe", "unclear"];
export const CLASS_LABELS: Record<string, string> = {
  interested: "관심 있음",
  question: "질문",
  not_now: "나중에",
  not_decision_maker: "담당자 아님",
  out_of_office: "부재 자동응답",
  unsubscribe: "수신 거부",
  unclear: "불명확",
};
export const ACTION_LABELS: Record<string, string> = {
  unsubscribe: "모든 발송·전화 중단",
  confirm_unsubscribe: "수신 거부인지 담당자 확인 (전화 보류)",
  handoff: "인간 SDR에게 인계",
  answer_draft: "근거 있는 답변 초안 → 승인 대기",
  followup_later: "나중에 다시 연락 (담당자가 시점 확인)",
  needs_human: "담당자 판단 필요",
};
export const CONFIDENCE_THRESHOLD = 0.7;
export const UNSUBSCRIBE_CONFIDENCE = 0.9;

// 수신 거부 의사 표현. 넓게 잡는다 (놓치는 것보다 잘못 멈추는 편이 낫다)
const UNSUB = new RegExp(
  [
    "수신\\s*거부",
    "수신\\s*거절",
    "수신\\s*중단",
    "(메일|연락|발송).{0,6}(그만|중단|멈춰|사절|하지\\s*마)",
    "보내지\\s*(마|말아)",
    "연락\\s*(하지|주지)\\s*마",
    "구독\\s*취소",
    "빼\\s*주세요",
    "\\bunsubscribe\\b",
    "\\bstop\\b",
    "\\bremove me\\b",
    "\\bopt[\\s-]?out\\b",
  ].join("|"),
  "i",
);

const ACTIONS: Record<string, string> = {
  unsubscribe: "unsubscribe",
  interested: "handoff",
  question: "answer_draft",
  not_now: "followup_later",
  out_of_office: "followup_later",
  not_decision_maker: "needs_human",
  unclear: "needs_human",
};

const SYSTEM = `당신은 노바웍스(제품: 노바데스크) SDR을 돕는 답장 분류 에이전트입니다.
리드가 보낸 답장을 읽고 분류합니다.

분류:
- interested: 미팅·데모·상담 의사가 있음
- question: 제품·가격·도입에 관한 질문 (미팅 의사가 함께 있으면 interested)
- not_now: 지금은 아니지만 나중에 가능
- not_decision_maker: 본인이 담당자가 아님, 다른 사람 언급
- out_of_office: 부재 자동응답
- unsubscribe: 연락을 원하지 않음
- unclear: 위 어디에도 확실히 맞지 않음

규칙:
- 확신이 없으면 unclear로 두거나 confidence를 낮게 줍니다. 애매한 답장은 사람이 봅니다.
- question이면 search_kb로 근거를 찾아 짧은 답변 초안(answer_body)을 씁니다. 근거가 없는 질문은 answer_body를 비우고 reason에 "근거 없음"을 적습니다.
- 답변 초안에는 찾은 자료 내용만 씁니다. 약속(할인, 일정, 기능 추가)을 하지 않습니다.
- 마지막에 submit_triage를 호출합니다.`;

export const detectUnsubscribe = (text: string) => UNSUB.test(text ?? "");

export function decide(classification: string, confidence: number, hasAnswer: boolean): string {
  if (classification === "unsubscribe") return confidence >= UNSUBSCRIBE_CONFIDENCE ? "unsubscribe" : "confirm_unsubscribe";
  if (!(classification in ACTIONS) || confidence < CONFIDENCE_THRESHOLD) return "needs_human";
  const action = ACTIONS[classification];
  if (action === "answer_draft" && !hasAnswer) return "needs_human";
  return action;
}

export interface TriageResult {
  run_id?: string;
  classification: string;
  confidence: number;
  reason: string;
  action: string;
  answer: { subject: string; body: string; citations: { type: "kb"; id: string }[] } | null;
  by: "rule" | "agent";
}

export async function runReplyTriage(lead: Lead, replyBody: string, llm: LLM | null, opts: { lastMessageBody?: string; signal?: AbortSignal } = {}): Promise<TriageResult> {
  if (detectUnsubscribe(replyBody))
    return { classification: "unsubscribe", confidence: 1, reason: "수신 거부 표현 감지 (규칙)", action: "unsubscribe", answer: null, by: "rule" };
  if (!llm) return { classification: "unclear", confidence: 0, reason: "LLM 없음", action: "needs_human", answer: null, by: "rule" };
  const kctx = new KnowledgeContext();
  const submit = (a: any) => {
    if (!CLASSES.includes(a.classification)) throw new GroundingError(`classification은 ${CLASSES.join(", ")} 중 하나여야 합니다.`);
    let answer = null;
    if (a.answer_body && String(a.answer_body).trim()) {
      if (!a.kb_ids?.length) throw new GroundingError("답변 초안에는 search_kb로 찾은 근거(kb_ids)가 필요합니다. 근거가 없으면 answer_body를 비우세요.");
      const ids = kctx.check(a.answer_body, a.kb_ids);
      answer = { subject: String(a.answer_subject || "문의하신 내용 답변드립니다").trim(), body: String(a.answer_body).trim(), citations: ids.map((id) => ({ type: "kb" as const, id })) };
    }
    return { classification: a.classification, confidence: Math.max(0, Math.min(1, Number(a.confidence) || 0)), reason: String(a.reason ?? ""), answer };
  };
  const context = { company_name: lead.company_name, title: lead.title, our_last_message: (opts.lastMessageBody ?? "").slice(0, 1500) };
  const goal = `다음 답장을 분류하세요.\n맥락: ${JSON.stringify(context)}\n답장 원문:\n"""\n${replyBody.slice(0, 4000)}\n"""`;
  const result = await runAgent(
    llm,
    SYSTEM,
    goal,
    [
      kctx.tool(),
      {
        name: "submit_triage",
        description: "답장 분류 결과를 제출한다. question이면 근거 있는 답변 초안을 함께 낸다.",
        input_schema: {
          type: "object",
          properties: {
            classification: { type: "string", enum: CLASSES },
            confidence: { type: "number", description: "0~1" },
            reason: { type: "string", description: "분류 근거 한두 문장" },
            answer_subject: { type: "string" },
            answer_body: { type: "string" },
            kb_ids: { type: "array", items: { type: "string" } },
          },
          required: ["classification", "confidence", "reason"],
        },
        fn: submit,
        terminal: true,
      },
    ],
    { workflow: "reply_triage", trigger: "reply", lead_id: lead.id, max_steps: 5, signal: opts.signal },
  );
  const out = result.terminal_output;
  if (!out) return { run_id: result.run_id, classification: "unclear", confidence: 0, reason: `분류 실패 (${result.stop_reason})`, action: "needs_human", answer: null, by: "agent" };
  return { run_id: result.run_id, ...out, action: decide(out.classification, out.confidence, out.answer != null), by: "agent" };
}
