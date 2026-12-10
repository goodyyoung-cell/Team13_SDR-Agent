// 피드백에서 배우기: 담당자의 수정·반려·대화형 피드백에서 '작성 지침'을 뽑는다.
// 모델을 다시 훈련하지 않는다. 지침 문장을 저장해 두고 다음 초안을 쓸 때 에이전트에게 함께 준다.
// 지침이 되지 않는 것: 특정 회사·사람에 대한 사실, 이번 메일에만 맞는 수정, 근거 없는 약속(할인·일정).
// 안전장치(근거 검사, 수신 거부, 승인)는 코드가 하므로 지침이 덮어쓸 수 없다.

import { GroundingError, runAgent } from "../agent/loop";
import type { LLM } from "../agent/llm";
import { stripFooter } from "./draft";

const MAX_LESSONS = 3;
const LESSON_MIN = 5;
const LESSON_MAX = 120;
// 지침으로 남기면 안 되는 약속 표현 (근거 규칙을 우회하려는 지침을 막는다)
const PROMISE = /할인(을|해)\s*(약속|제공|드리)|무료로\s*(드리|제공)|반드시\s*(계약|도입)|가격을\s*(낮춰|깎)/;

const SYSTEM = `당신은 노바웍스 SDR 팀의 메일 작성 코치입니다.
담당자가 AI가 쓴 메일 초안을 고치거나 반려하거나 피드백을 남겼습니다. 다음 초안부터 같은 지적을 받지 않도록, 여기서 배울 수 있는 '작성 지침'을 0~3개 뽑습니다.

좋은 지침:
- 다른 고객에게 보내는 다음 메일에도 그대로 통하는 일반적인 작성 방식입니다 (길이, 어조, 순서, 뺄 것, 강조할 것).
- 한 문장, 명령형, 구체적으로. 예: "첫 메일에서는 가격을 언급하지 않는다", "본문은 5문장 이내로 쓴다"
- 담당자가 실제로 바꾼 것·말한 것에서만 뽑습니다. 추측하지 않습니다.

뽑으면 안 되는 것:
- 특정 회사명·사람·이번 고객에게만 맞는 사실
- 오탈자 수정처럼 일반화할 수 없는 사소한 수정
- 근거 없는 약속을 하라는 내용 (할인, 일정, 기능 추가)
- 이미 있는 지침과 같은 내용 (목표에 기존 지침 목록이 있습니다)

배울 것이 없으면 빈 목록으로 제출합니다. 마지막에 submit_lessons를 호출합니다.`;

const norm = (t: string) => t.replace(/[\s.,!?·]+/g, "").toLowerCase();

export async function runExtractLessons(
  source: "edit" | "reject" | "chat",
  llm: LLM,
  a: { before?: string; after?: string; feedback?: string; reason?: string; existing?: string[]; bannedTerms?: string[]; leadId?: string; signal?: AbortSignal },
) {
  const existing = a.existing ?? [];
  const seen = new Set(existing.map(norm));
  const banned = (a.bannedTerms ?? []).filter((t) => t && t.length >= 2);
  const submit = ({ lessons }: any) => {
    if ((lessons ?? []).length > MAX_LESSONS) throw new GroundingError(`지침은 ${MAX_LESSONS}개 이하로 뽑으세요.`);
    const kept: { text: string; why: string }[] = [];
    const dropped: { text: string; reason: string }[] = [];
    for (const item of lessons ?? []) {
      const text = String(item.text ?? "").split(/\s+/).join(" ").trim();
      const why = String(item.why ?? "").trim();
      let drop: string | null = null;
      if (text.length < LESSON_MIN || text.length > LESSON_MAX) drop = `길이는 ${LESSON_MIN}~${LESSON_MAX}자`;
      else if (banned.some((t) => text.includes(t))) drop = "특정 회사·사람 이름이 들어감";
      else if (PROMISE.test(text)) drop = "근거 없는 약속을 지시함";
      else if (seen.has(norm(text))) drop = "기존 지침과 같음";
      if (drop) {
        dropped.push({ text, reason: drop });
        continue;
      }
      seen.add(norm(text));
      kept.push({ text, why });
    }
    return { lessons: kept, dropped };
  };
  const intro = { edit: "담당자가 초안을 직접 고쳐서 승인했습니다.", reject: "담당자가 초안을 반려했습니다.", chat: "담당자가 초안에 대해 이렇게 고쳐 달라고 말했습니다." }[source];
  const lines = [intro];
  if (a.reason) lines.push(`반려 사유: ${a.reason}`);
  if (a.feedback) lines.push(`담당자 말: ${a.feedback}`);
  if (a.before) lines.push(`AI 초안:\n"""\n${stripFooter(a.before).slice(0, 3000)}\n"""`);
  if (a.after) lines.push(`담당자가 고친 최종본:\n"""\n${stripFooter(a.after).slice(0, 3000)}\n"""`);
  lines.push("기존 지침: " + (existing.length ? JSON.stringify(existing) : "없음"));
  const result = await runAgent(
    llm,
    SYSTEM,
    lines.join("\n\n"),
    [
      {
        name: "submit_lessons",
        description: "작성 지침을 0~3개 제출한다. 배울 것이 없으면 빈 목록.",
        input_schema: {
          type: "object",
          properties: {
            lessons: {
              type: "array",
              items: {
                type: "object",
                properties: { text: { type: "string", description: "지침 한 문장 (120자 이내, 명령형)" }, why: { type: "string", description: "담당자의 어떤 수정·말에서 나왔는지" } },
                required: ["text"],
              },
            },
          },
          required: ["lessons"],
        },
        fn: submit,
        terminal: true,
      },
    ],
    { workflow: "learn_feedback", trigger: "feedback", lead_id: a.leadId, max_steps: 3, max_tokens: 2000, signal: a.signal },
  );
  const out = result.terminal_output ?? { lessons: [], dropped: [] };
  return { run_id: result.run_id, ...out } as { run_id: string; lessons: { text: string; why: string }[]; dropped: any[] };
}
