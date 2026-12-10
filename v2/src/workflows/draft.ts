// 모듈 2-1: 첫 메일 초안. 초안은 발송되지 않는다. 승인 대기로 들어가고 사람이 승인해야 나간다.
// 근거 규칙
// - 회사에 관한 문장은 이번 리서치에서 저장된 사실(fact id)만 근거로 쓴다.
// - 제품·가격·정책 문장은 search_kb로 받은 자료 id만 근거로 쓴다. 가격을 말하면 가격 자료가 있어야 한다.
// - AI 사용 고지, 미팅 예약 링크, 수신 거부 안내는 LLM이 아니라 코드가 붙인다 (빠뜨릴 수 없게).
// 피드백 반영: lessons(담당자 수정·반려·대화에서 배운 작성 지침)를 목표에 넣는다. 지침이 근거 규칙과 충돌하면 근거 규칙이 이긴다.

import { GroundingError, runAgent } from "../agent/loop";
import type { LLM } from "../agent/llm";
import type { Fact, Lead, Score, Settings } from "../lib/types";
import { KnowledgeContext } from "../tools/kb";

export const SYSTEM = `당신은 한국 B2B SaaS 회사 노바웍스(제품: 노바데스크)의 SDR을 돕는 메일 작성 에이전트입니다.
리드에게 보낼 첫 메일 초안을 씁니다. 초안은 사람이 검토한 뒤에만 발송됩니다.

규칙:
- 리드 회사에 관한 내용은 주어진 리서치 사실만 씁니다. 사실이 없으면 회사 이야기를 지어내지 말고 문의 경로(데모 요청 등)를 소재로 씁니다.
- 제품·가격·정책 내용은 search_kb로 찾은 자료만 씁니다. 찾지 못한 내용은 쓰지 않습니다.
- 가격·할인은 첫 메일에 꼭 필요할 때만 쓰고, 쓰면 가격 자료를 근거로 답니다.
- 6~10문장, 정중한 존댓말. 과장("업계 최고", "무조건")과 압박 표현을 쓰지 않습니다.
- 마지막 문장은 짧은 화상 미팅(20분)을 제안합니다. 예약 링크·AI 고지·수신 거부 안내는 시스템이 붙이니 쓰지 마세요.
- 담당자 작성 지침이 주어지면 따릅니다. 단 위 근거 규칙과 충돌하면 근거 규칙이 우선입니다.
- 다 쓰면 submit_draft를 호출합니다. 쓴 근거를 fact_ids와 kb_ids에 모두 넣습니다.`;

export const FOOTER_START = "\n\n---\n이 메일은 AI의 도움을 받아 작성되었고";

/** 메일 하단 안내 (AI 사용 고지, 수신 거부 방법 한·영, 전송자). 서버가 없어 수신 거부는 회신으로 받는다 */
export function renderFooter(s: Pick<Settings, "sender_name" | "sender_contact">): string {
  const lines = [
    "\n\n---\n이 메일은 AI의 도움을 받아 작성되었고, 노바웍스 담당자가 검토한 뒤 발송했습니다.",
    '더 이상 연락을 원하지 않으시면 이 메일에 "수신 거부"라고 답장해 주세요. 즉시 발송과 전화를 중단합니다.',
    'If you do not want to receive further emails, reply "unsubscribe" to this message. We will stop immediately.',
    `발신: ${s.sender_name || "발신자 미설정"}${s.sender_contact ? ` | 연락처: ${s.sender_contact}` : ""}`,
  ];
  return lines.join("\n");
}

/** 본문 끝의 기존 안내를 걷어내고 새로 붙인다. 사람이 고치면서 지워도, 이미 붙어 있어도 한 번만 남는다 */
export function applyFooter(body: string, s: Pick<Settings, "sender_name" | "sender_contact">): string {
  const cut = body.indexOf(FOOTER_START);
  const base = cut >= 0 ? body.slice(0, cut) : body;
  return base.trimEnd() + renderFooter(s);
}

export function stripFooter(body?: string): string {
  if (!body) return "";
  let cut = body.indexOf(FOOTER_START);
  if (cut < 0) cut = body.indexOf("\n---\n");
  return (cut >= 0 ? body.slice(0, cut) : body).trim();
}

export function composeBody(body: string, s: Pick<Settings, "sender_name" | "sender_contact" | "booking_url">): string {
  const cta = s.booking_url ? `\n\n편하신 시간을 아래 링크에서 골라 주세요.\n${s.booking_url}` : "";
  return applyFooter(body.trimEnd() + cta, s);
}

export function buildGoal(lead: Lead, facts: Fact[], score: Score | undefined, lessons: { id: string; text: string }[] = [], revision?: { subject: string; body: string; feedback: string }) {
  const card = { name: lead.name, company_name: lead.company_name, title: lead.title, source: lead.source, notes: lead.notes };
  const factCard = facts.map((f) => ({ fact_id: f.id, field: f.field, value: f.value, source_url: f.source_url }));
  let goal =
    (revision ? "다음 리드에게 보낼 첫 메일 초안을 담당자 피드백에 맞춰 다시 쓰세요.\n" : "다음 리드에게 보낼 첫 메일 초안을 쓰세요.\n") +
    `리드: ${JSON.stringify(card)}\n리서치 사실: ${JSON.stringify(factCard)}\n선별 근거 태그: ${JSON.stringify(score?.tags ?? [])}`;
  if (lessons.length) goal += "\n\n담당자 작성 지침 (지난 수정·반려·피드백에서 배운 것. 따르되 근거 규칙이 우선):\n" + lessons.map((l) => `- ${l.text}`).join("\n");
  if (revision)
    goal +=
      `\n\n이전 초안 제목: ${revision.subject}\n이전 초안 본문:\n"""\n${stripFooter(revision.body)}\n"""\n담당자 피드백: ${revision.feedback}\n` +
      "피드백을 반영해 다시 쓰고, 피드백이 말하지 않은 부분은 이전 초안을 최대한 살리세요. 이전 초안에 쓴 근거도 다시 인용해야 하면 search_kb로 다시 찾으세요.";
  return goal;
}

export interface DraftOut {
  subject: string;
  body: string;
  citations: { type: "fact" | "kb"; id: string }[];
}

export async function runDraft(
  lead: Lead,
  facts: Fact[],
  score: Score | undefined,
  llm: LLM,
  opts: { lessons?: { id: string; text: string }[]; revision?: { subject: string; body: string; feedback: string }; trigger?: string; signal?: AbortSignal; kctx?: KnowledgeContext } = {},
) {
  const kctx = opts.kctx ?? new KnowledgeContext();
  const factIds = new Set(facts.map((f) => f.id));
  const submit = ({ subject, body, fact_ids_used, kb_ids }: any): DraftOut => {
    const used = [...new Set<string>(fact_ids_used ?? [])];
    const unknown = used.filter((i) => !factIds.has(i));
    if (unknown.length) throw new GroundingError(`주어진 리서치 사실에 없는 fact_id입니다: ${JSON.stringify(unknown)}`);
    if (!String(subject ?? "").trim() || !String(body ?? "").trim()) throw new GroundingError("제목과 본문이 모두 필요합니다.");
    const kb = kctx.check(`${subject}\n${body}`, kb_ids ?? []);
    return {
      subject: String(subject).trim(),
      body: String(body).trim(),
      citations: [...used.map((id) => ({ type: "fact" as const, id })), ...kb.map((id) => ({ type: "kb" as const, id }))],
    };
  };
  const result = await runAgent(
    llm,
    SYSTEM,
    buildGoal(lead, facts, score, opts.lessons, opts.revision),
    [
      kctx.tool(),
      {
        name: "submit_draft",
        description: "메일 초안을 제출한다. 근거 규칙을 어기면 오류가 돌아오니 고쳐서 다시 제출한다.",
        input_schema: {
          type: "object",
          properties: {
            subject: { type: "string" },
            body: { type: "string", description: "인사부터 미팅 제안까지. 서명·링크·고지는 빼고" },
            fact_ids_used: { type: "array", items: { type: "string" } },
            kb_ids: { type: "array", items: { type: "string" } },
          },
          required: ["subject", "body"],
        },
        fn: submit,
        terminal: true,
      },
    ],
    { workflow: opts.revision ? "draft_revise" : "draft", trigger: opts.trigger ?? "manual", lead_id: lead.id, max_steps: 6, signal: opts.signal },
  );
  return { run_id: result.run_id, status: result.status, stop_reason: result.stop_reason, draft: result.terminal_output as DraftOut | undefined };
}
