// 메일 발송 1시간 뒤 전화 팔로업 콜 스크립트.
// 통화 목적: 1) 메일 수신 확인 2) 희망 미팅 시기 3) Compelling Reason(왜 지금 바꿔야 하는가) 찾기
// 전화는 사람이 직접 건다. 에이전트는 준비 자료만 만든다 (내부 작업이라 자율).
// 통화 허락·녹음 동의·수신 거부 시 즉시 종료 같은 필수 문구는 코드가 넣는다.

import { GroundingError, runAgent } from "../agent/loop";
import type { LLM } from "../agent/llm";
import type { Fact, Lead, Score } from "../lib/types";
import { defaultKb, KnowledgeContext } from "../tools/kb";

export const COMPLIANCE = {
  permission: "지금 2~3분 통화 괜찮으실까요? (어렵다고 하면 편한 시간을 여쭙고 바로 마무리)",
  recording: "통화를 녹음하거나 기록할 경우, 시작 전에 반드시 동의를 구합니다.",
  stop: "연락을 원하지 않는다고 하면 사과하고 즉시 통화를 마친 뒤, 결과를 '연락 거부'로 기록합니다.",
  no_promises: '자료에 없는 할인·일정·기능은 약속하지 않고 "확인해서 메일로 드리겠습니다"라고 답합니다.',
};
const MIN_CR = 3;

export const DEFAULT_CR_QUESTIONS = [
  { angle: "계기", question: "이번에 고객 문의 응대를 살펴보시게 된 계기가 있으셨을까요?", listen_for: "최근 사건(문의 폭주, 불만 증가), 성수기, 조직 변화, 경영진 지시" },
  { angle: "영향", question: "지금 응대 방식에서 숫자로 드러나는 어려움이 있을까요? 응답 시간이나 문의량 같은 것이요.", listen_for: "첫 응답 시간, 월 문의량, 상담원 수, 재문의율 같은 구체적인 지표" },
  { angle: "미해결 비용", question: "지금 방식을 그대로 두면 어떤 점이 가장 부담되실까요?", listen_for: "인건비 증가, 고객 이탈, 평판 하락, 상담원 이직" },
  { angle: "기한", question: "언제까지 해결되면 좋으실까요? 그 시점이 정해진 이유가 있을까요?", listen_for: "성수기·예산 주기·프로젝트 일정 같은 기한과 그 이유" },
  { angle: "반길 사람", question: "이 문제가 풀리면 사내에서 누가 가장 반기실까요?", listen_for: "결정권자, 예산 보유자, 함께 검토할 부서" },
];
const RECORD_FIELDS = ["메일 수신 여부", "희망 미팅 시기", "Compelling Reason", "통화 결과"];

const SYSTEM = `당신은 노바웍스(제품: 노바데스크) SDR이 전화 팔로업을 준비하도록 돕는 에이전트입니다.
고객에게 메일을 보냈고, SDR이 곧 전화합니다 (메일을 언제 보냈는지는 목표에 적힌 표현을 그대로 쓰세요). SDR이 전화로
1) 메일을 잘 받으셨는지 확인하고, 2) 미팅을 언제쯤 원하시는지 묻고,
3) 고객사의 Compelling Reason(왜 지금 바꿔야 하는가)을 찾도록 콜 스크립트를 씁니다.

규칙:
- 말로 하는 문장입니다. 짧고 자연스러운 존댓말, 한 문장에 하나의 내용. 캐묻는 느낌이 들지 않게.
- 리드 회사에 관한 내용은 주어진 리서치 사실만 씁니다. 없으면 문의 경로·문의 메모를 소재로 씁니다.
- 제품·가격·정책 내용은 search_kb로 찾은 자료만 씁니다. 반대 의견 대응은 반대 의견 대응 자료를 찾아 근거로 씁니다.
- email_summary: 보낸 메일의 핵심을 30초 안에 말할 수 있게 2~3문장.
- meeting_ask: 미팅 희망 시기를 묻는 한두 문장 (20분 화상 데모 제안).
- compelling_questions: 이 고객에게 맞춘 Compelling Reason 질문 3~5개. 각각 angle(계기·영향·미해결 비용·기한·반길 사람 중), question, listen_for(답에서 들어야 할 신호). 리서치 사실을 활용했으면 fact_ids를 답니다.
- objections: 이 고객에게 나올 법한 반대 의견 2~3개와 대응. 대응마다 근거 kb_ids.
- voicemail: 부재 시 남길 20초 이내 음성 메시지. 메일을 보냈다는 사실과 회신 방법만.
- 통화 허락·녹음 동의·수신 거부 처리 문구는 시스템이 붙이니 쓰지 마세요.
- 다 쓰면 submit_call_script를 호출합니다.`;

/** 통화 시점에서 본 메일 발송 시점 표현 */
export function sentPhrase(sentAt?: string, callAt?: string): string {
  if (!sentAt || !callAt) return "조금 전에";
  const kst = (iso: string) => new Date(new Date(iso).getTime() + 9 * 3600000).toISOString().slice(0, 10);
  const s = kst(sentAt);
  const c = kst(callAt);
  if (s === c) return "조금 전에";
  if ((new Date(c).getTime() - new Date(s).getTime()) / 86400000 === 1) return "어제";
  const d = new Date(s);
  return `${d.getUTCMonth() + 1}월 ${d.getUTCDate()}일에`;
}

export function defaultObjections(limit = 3) {
  return defaultKb()
    .chunks.filter((c) => c.id.startsWith("04_objections"))
    .slice(0, limit)
    .map((c) => ({ objection: c.heading, response: c.text, kb_ids: [c.id] }));
}

export function assemble(lead: Lead, sent: { subject: string; body: string }, parts: any, bookingUrl: string, whenSent = "조금 전에", sdrName = "") {
  const who = lead.name || "담당자";
  const title = lead.title ? ` ${lead.title}` : "";
  let opening = `안녕하세요, ${who}${title}님. 노바웍스 노바데스크 담당자 ${sdrName || "○○○"}입니다. ${whenSent} '${sent.subject}' 제목으로 메일을 드렸는데, 잘 받아 보셨을까요?`;
  if (parts.opening_hook) opening += " " + String(parts.opening_hook).trim();
  let meetingAsk = parts.meeting_ask || "20분 정도 화면으로 직접 보여 드리고 싶은데, 미팅은 언제쯤이 편하실까요? 이번 주나 다음 주 중 원하시는 요일과 시간대를 말씀해 주시면 맞추겠습니다.";
  if (bookingUrl) meetingAsk += ` (통화 뒤 예약 링크 다시 보내기: ${bookingUrl})`;
  return {
    phone: lead.phone,
    compliance: COMPLIANCE,
    opening,
    if_not_received: "메일함(스팸함 포함)을 한번 봐 주실 수 있을지 여쭙고, 핵심만 짧게 말씀드린 뒤 통화 끝나고 다시 보내 드립니다.",
    email_summary: parts.email_summary || `메일에서는 '${sent.subject}'에 대해 안내드렸습니다.`,
    talking_points: parts.talking_points || [],
    meeting_ask: meetingAsk,
    compelling_questions: parts.compelling_questions || DEFAULT_CR_QUESTIONS,
    objections: parts.objections || defaultObjections(),
    voicemail:
      parts.voicemail ||
      `안녕하세요, 노바웍스 ${sdrName || "○○○"}입니다. ${who}님께 ${whenSent} 노바데스크 관련 메일을 드려서 확인차 연락드렸습니다. 메일로 편한 시간을 알려 주시면 다시 연락드리겠습니다. 감사합니다.`,
    record_fields: RECORD_FIELDS,
    citations: parts.citations || [],
  };
}

export function renderScriptText(script: any, lead: Lead, dueAt?: string): string {
  const c = script.compliance;
  const L: string[] = [
    `[콜 팔로업] ${lead.company_name} · ${lead.name || "담당자"} (${lead.title || "직급 미상"})`,
    `전화: ${script.phone || "번호 없음 (대표번호 경유 또는 메일 회신 유도)"}${dueAt ? ` · 예정: ${new Date(dueAt).toLocaleString("ko-KR")}` : ""}`,
    "",
    "■ 시작 전",
    `- ${c.permission}`,
    `- ${c.recording}`,
    "",
    "■ 1. 메일 수신 확인",
    script.opening,
    `- 못 받았다면: ${script.if_not_received}`,
    "",
    "■ 메일 핵심 (30초)",
    script.email_summary,
  ];
  if (script.talking_points?.length) L.push("", "■ 대화 소재", ...script.talking_points.map((t: any) => `- ${t.text}`));
  L.push("", "■ 2. 미팅 희망 시기", script.meeting_ask, "", "■ 3. Compelling Reason 찾기");
  L.push(...script.compelling_questions.map((q: any) => `- [${q.angle ?? ""}] ${q.question}\n    들을 신호: ${q.listen_for}`));
  L.push("", "■ 예상 반대 의견", ...script.objections.map((o: any) => `- ${o.objection} → ${o.response}`));
  L.push("", "■ 부재 시 음성 메시지", script.voicemail, "", "■ 지킬 것", `- ${c.stop}`, `- ${c.no_promises}`, "", "■ 기록할 것: " + script.record_fields.join(" / "));
  return L.join("\n");
}

export async function runCallScript(
  lead: Lead,
  facts: Fact[],
  score: Score | undefined,
  sent: { subject: string; body: string },
  llm: LLM | null,
  opts: { bookingUrl?: string; whenSent?: string; sdrName?: string; signal?: AbortSignal } = {},
) {
  const whenSent = opts.whenSent ?? "조금 전에";
  if (!llm) return { run_id: undefined, by: "rule" as const, script: assemble(lead, sent, {}, opts.bookingUrl ?? "", whenSent, opts.sdrName) };
  const kctx = new KnowledgeContext();
  const factIds = new Set(facts.map((f) => f.id));
  const checkFacts = (items: any[]) => {
    const used: string[] = [];
    for (const it of items) {
      const bad = (it.fact_ids ?? []).filter((i: string) => !factIds.has(i));
      if (bad.length) throw new GroundingError(`주어진 리서치 사실에 없는 fact_id입니다: ${JSON.stringify(bad)}`);
      used.push(...(it.fact_ids ?? []));
    }
    return used;
  };
  const submit = (a: any) => {
    const tps = a.talking_points ?? [];
    const crs = a.compelling_questions ?? [];
    const obs = a.objections ?? [];
    if (crs.length < MIN_CR) throw new GroundingError(`compelling_questions를 ${MIN_CR}개 이상 쓰세요.`);
    if (crs.some((q: any) => !(q.question && q.listen_for))) throw new GroundingError("compelling_questions마다 question과 listen_for가 필요합니다.");
    const usedFacts = [...checkFacts(tps), ...checkFacts(crs)];
    let kbIds: string[] = [];
    for (const ob of obs) {
      if (!ob.kb_ids?.length) throw new GroundingError(`반대 의견 '${ob.objection}'의 대응에 근거(kb_ids)가 없습니다. search_kb로 찾아 넣으세요.`);
      kbIds.push(...ob.kb_ids);
    }
    kbIds.push(...tps.flatMap((t: any) => t.kb_ids ?? []));
    const spoken = [a.email_summary, a.opening_hook, a.meeting_ask, a.voicemail, ...tps.map((t: any) => t.text), ...crs.map((q: any) => q.question), ...obs.map((o: any) => `${o.objection} ${o.response}`)].join("\n");
    kbIds = kctx.check(spoken, [...new Set(kbIds)]);
    return {
      ...a,
      talking_points: tps,
      citations: [...[...new Set(usedFacts)].map((id) => ({ type: "fact", id })), ...kbIds.map((id) => ({ type: "kb", id }))],
    };
  };
  const ids = { type: "array", items: { type: "string" } };
  const factCard = facts.map((f) => ({ fact_id: f.id, field: f.field, value: f.value }));
  const goal =
    "다음 리드에게 보낸 메일을 전화로 팔로업할 콜 스크립트를 쓰세요.\n" +
    `리드: ${JSON.stringify({ name: lead.name, company_name: lead.company_name, title: lead.title, source: lead.source, notes: lead.notes })}\n` +
    `리서치 사실: ${JSON.stringify(factCard)}\n선별 근거 태그: ${JSON.stringify(score?.tags ?? [])}\n` +
    `메일을 보낸 때 (통화 시점 기준, 이 표현을 그대로 쓰세요): ${whenSent}\n보낸 메일 제목: ${sent.subject}\n보낸 메일 본문:\n"""\n${sent.body.slice(0, 3000)}\n"""`;
  const result = await runAgent(
    llm,
    SYSTEM,
    goal,
    [
      kctx.tool(),
      {
        name: "submit_call_script",
        description: "콜 스크립트를 제출한다. 근거 규칙을 어기면 오류가 돌아오니 고쳐서 다시 제출한다.",
        input_schema: {
          type: "object",
          properties: {
            opening_hook: { type: "string", description: "수신 확인 뒤 관심을 끌 한 문장 (리서치 사실이나 문의 메모 기반)" },
            email_summary: { type: "string" },
            meeting_ask: { type: "string" },
            talking_points: { type: "array", items: { type: "object", properties: { text: { type: "string" }, fact_ids: ids, kb_ids: ids }, required: ["text"] } },
            compelling_questions: {
              type: "array",
              items: {
                type: "object",
                properties: { angle: { type: "string", enum: ["계기", "영향", "미해결 비용", "기한", "반길 사람"] }, question: { type: "string" }, listen_for: { type: "string" }, fact_ids: ids },
                required: ["angle", "question", "listen_for"],
              },
            },
            objections: { type: "array", items: { type: "object", properties: { objection: { type: "string" }, response: { type: "string" }, kb_ids: ids }, required: ["objection", "response", "kb_ids"] } },
            voicemail: { type: "string" },
          },
          required: ["email_summary", "meeting_ask", "compelling_questions", "objections", "voicemail"],
        },
        fn: submit,
        terminal: true,
      },
    ],
    { workflow: "call_script", trigger: "email_sent", lead_id: lead.id, max_steps: 8, signal: opts.signal },
  );
  const parts = result.terminal_output ?? {};
  return { run_id: result.run_id, by: (result.terminal_output ? "agent" : "rule") as "agent" | "rule", script: assemble(lead, sent, parts, opts.bookingUrl ?? "", whenSent, opts.sdrName) };
}
