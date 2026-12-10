// API 키 없이 도는 테스트. 가짜 LLM(ScriptedLLM)이 정해진 도구 호출을 순서대로 돌려준다.
import { beforeEach, describe, expect, it } from "vitest";
import type { ChatMessage, LLM, LLMResponse, ToolSpec } from "../src/agent/llm";
import { ClaudeLLM, GeminiLLM } from "../src/agent/llm";
import { runAgent } from "../src/agent/loop";
import { approveMessage, callDueAt, draftLead, intakeLeads, markSent, rejectMessage, triageReply, unsubscribeLead } from "../src/lib/actions";
import { scoreLead } from "../src/lib/scoring";
import { db, memoryBackend, saveSettings, useBackend } from "../src/lib/store";
import type { CallTask, Lead, Message, Run } from "../src/lib/types";
import { DEFAULT_SETTINGS } from "../src/lib/types";
import { defaultKb, KnowledgeContext } from "../src/tools/kb";
import { extract } from "../src/tools/web";
import { applyFooter, FOOTER_START } from "../src/workflows/draft";
import { decide, detectUnsubscribe } from "../src/workflows/reply";
import { ResearchContext, runResearch } from "../src/workflows/research";

class ScriptedLLM implements LLM {
  provider = "fake";
  model = "scripted";
  calls: ChatMessage[][] = [];
  constructor(private script: LLMResponse[]) {}
  async chat(_s: string, messages: ChatMessage[], _t: ToolSpec[]): Promise<LLMResponse> {
    this.calls.push(structuredClone(messages));
    const next = this.script.shift();
    if (!next) return { text: "끝", tool_calls: [], truncated: false };
    return next;
  }
}
const call = (name: string, args: any, text = `${name}를 부릅니다`): LLMResponse => ({ text, tool_calls: [{ id: crypto.randomUUID(), name, args }], truncated: false });

beforeEach(() => useBackend(memoryBackend()));

describe("에이전트 루프", () => {
  it("도구를 실행하고 terminal 도구에서 끝나며 모든 단계를 기록한다", async () => {
    const llm = new ScriptedLLM([call("echo", { x: 1 }), call("done", { ok: true })]);
    const r = await runAgent(llm, "sys", "goal", [
      { name: "echo", description: "", input_schema: {}, fn: (a) => ({ got: a.x }) },
      { name: "done", description: "", input_schema: {}, fn: (a) => a, terminal: true },
    ], { workflow: "test" });
    expect(r.stop_reason).toBe("terminal_tool");
    expect(r.terminal_output).toEqual({ ok: true });
    const run = await db.get<Run>("run", r.run_id);
    expect(run?.steps.map((s) => s.kind)).toEqual(["llm", "tool", "llm", "tool"]);
    expect(run?.steps[0].text).toContain("echo");
  });

  it("도구 오류와 없는 도구는 LLM에게 돌려준다", async () => {
    const llm = new ScriptedLLM([call("boom", {}), call("nope", {})]);
    const r = await runAgent(llm, "s", "g", [{ name: "boom", description: "", input_schema: {}, fn: () => { throw new Error("실패"); } }], { workflow: "t" });
    expect(r.stop_reason).toBe("finished");
    const toolMsgs = llm.calls[2].filter((m) => m.role === "tool").map((m) => m.tool_results![0]);
    expect(toolMsgs[0].is_error).toBe(true);
    expect(toolMsgs[1].content.error).toContain("없는 도구");
  });

  it("단계 한도에 닿으면 조사 도구를 막고 결과 제출만 시킨다", async () => {
    const llm = new ScriptedLLM([call("echo", {}), call("echo", {}), call("echo", {}), call("done", { ok: 1 })]);
    const r = await runAgent(llm, "s", "g", [
      { name: "echo", description: "", input_schema: {}, fn: () => ({}) },
      { name: "done", description: "", input_schema: {}, fn: (a) => a, terminal: true },
    ], { workflow: "t", max_steps: 2 });
    expect(r.stop_reason).toBe("terminal_tool");
    expect(r.terminal_output).toEqual({ ok: 1 });
    const third = llm.calls[2];
    expect(third[third.length - 1]).toMatchObject({ role: "user" });
    expect(third[third.length - 1].text).toContain("단계 한도");
    // 한도 뒤의 조사 도구 호출은 실행하지 않고 오류로 돌려준다
    const blocked = llm.calls[3].filter((m) => m.role === "tool").pop()!.tool_results![0];
    expect(blocked.is_error).toBe(true);
  });

  it("잘린 응답의 도구 호출은 실행하지 않는다", async () => {
    let ran = false;
    const llm = new ScriptedLLM([{ ...call("t", {}), truncated: true }]);
    await runAgent(llm, "s", "g", [{ name: "t", description: "", input_schema: {}, fn: () => { ran = true; }, terminal: true }], { workflow: "t" });
    expect(ran).toBe(false);
  });
});

describe("LLM 어댑터 메시지 변환", () => {
  const msgs: ChatMessage[] = [
    { role: "user", text: "목표" },
    { role: "assistant", text: "이유", tool_calls: [{ id: "c1", name: "t", args: { a: 1 } }] },
    { role: "tool", tool_results: [{ call_id: "c1", name: "t", content: { ok: 1 }, is_error: false }] },
  ];
  it("Claude 형식", () => {
    const out = ClaudeLLM.toProvider(msgs);
    expect(out[1].content[1]).toMatchObject({ type: "tool_use", id: "c1", name: "t" });
    expect(out[2].content[0]).toMatchObject({ type: "tool_result", tool_use_id: "c1" });
  });
  it("Gemini 형식: 같은 모델 원본은 그대로 돌려준다", () => {
    const raw = { role: "model", parts: [{ functionCall: { name: "t", args: {} }, thoughtSignature: "sig" }] };
    const out = GeminiLLM.toProvider([msgs[0], { ...msgs[1], provider: "gemini", raw }, msgs[2]]);
    expect(out[1]).toBe(raw);
    expect(out[2].parts[0].functionResponse).toEqual({ name: "t", response: { ok: 1 } });
  });
});

const lead = (p: Partial<Lead> = {}): Lead => ({
  id: crypto.randomUUID(), company_name: "테스트전자", company_domain: "test.example", name: "김테스트", email: "kim@test.example", title: "팀장",
  source: "demo_request", inbound_at: new Date().toISOString(), channel_count: 1, intake_channel: "manual", status: "new",
  created_at: new Date().toISOString(), updated_at: new Date().toISOString(), ...p,
});

describe("리서치 근거 규칙", () => {
  it("이번 실행에서 본 URL을 단 사실만 받아들인다", async () => {
    const l = lead();
    const ctx = new ResearchContext(l, null, null, null, async (url) => ({ url, title: "테스트", text: "테스트전자는 B2B 고객 응대 솔루션을 만든다. ".repeat(10), truncated: false, links: [] }));
    const llm = new ScriptedLLM([
      call("fetch_company_homepage", {}),
      call("submit_findings", { facts: [
        { field: "summary", value: "B2B 고객 응대 솔루션", source_type: "homepage", source_url: "https://test.example" },
        { field: "revenue", value: "1조 원", source_type: "other", source_url: "https://made-up.example" },
      ] }),
    ]);
    const r = await runResearch(l, llm, ctx);
    expect(r.facts).toHaveLength(1);
    expect(r.rejected).toHaveLength(1);
    expect(r.score.score).toBeGreaterThan(0); // 점수 도구를 안 불러도 규칙으로 계산
  });
});

describe("지식베이스와 근거 확인", () => {
  it("가격 질문에 가격 자료를 찾는다", () => {
    expect(defaultKb().search("상담원 1인당 가격")[0].id.startsWith("02_pricing")).toBe(true);
  });
  it("검색하지 않은 자료 id와 근거 없는 가격 언급을 막는다", () => {
    const k = new KnowledgeContext();
    expect(() => k.check("본문", ["02_pricing#플랜"])).toThrow(/받지 않은/);
    k.searchKb("고객 사례");
    const id = [...k.seen][0];
    expect(() => k.check("월 3만 원입니다", [id].filter((i) => !i.startsWith("02_pricing")))).toThrow(/가격 자료/);
  });
});

describe("규칙 점수", () => {
  it("데모 요청 + 임원 + 매출 100억 이상", () => {
    const s = scoreLead({ source: "demo_request", inbound_at: new Date().toISOString(), title: "상무", revenue_100m_krw: 500, operating_margin_pct: 12 });
    expect(s.breakdown).toMatchObject({ source: 30, title: 20, fit: 20 });
    expect(s.tags).toContain("매출 100억 이상");
  });
});

describe("수신 거부", () => {
  it("규칙 표현을 잡는다", () => {
    expect(detectUnsubscribe("더 이상 메일 보내지 마세요")).toBe(true);
    expect(detectUnsubscribe("Please unsubscribe me")).toBe(true);
    expect(detectUnsubscribe("다음 주에 통화 가능합니다")).toBe(false);
  });
  it("LLM만 판단하면 0.9 미만은 사람이 확인", () => {
    expect(decide("unsubscribe", 0.95, false)).toBe("unsubscribe");
    expect(decide("unsubscribe", 0.8, false)).toBe("confirm_unsubscribe");
    expect(decide("question", 0.9, false)).toBe("needs_human");
    expect(decide("interested", 0.5, false)).toBe("needs_human");
  });
  it("규칙이 잡으면 LLM 없이 모든 발송과 전화를 멈춘다", async () => {
    const l = lead({ status: "contacted" });
    await db.put("lead", l);
    await db.put<Message>("message", { id: "m1", lead_id: l.id, kind: "answer", subject: "s", body: "b", ai_body: "b", citations: [], status: "pending_approval", created_at: "" });
    await db.put<CallTask>("call", { id: "c1", lead_id: l.id, message_id: "m0", due_at: new Date().toISOString(), status: "scheduled", created_at: "" });
    const r = await triageReply(l.id, "수신 거부합니다");
    expect(r.triage.by).toBe("rule");
    expect((await db.get<Lead>("lead", l.id))?.status).toBe("unsubscribed");
    expect((await db.get<Message>("message", "m1"))?.status).toBe("cancelled");
    expect((await db.get<CallTask>("call", "c1"))?.status).toBe("cancelled");
  });
  it("수신 거부한 리드에게는 초안·승인을 막는다", async () => {
    const l = lead();
    await db.put("lead", l);
    await db.put<Message>("message", { id: "m2", lead_id: l.id, kind: "initial", subject: "s", body: "b", ai_body: "b", citations: [], status: "pending_approval", created_at: "" });
    await unsubscribeLead(l.id, "테스트");
    await expect(draftLead(l.id)).rejects.toThrow(/수신 거부/);
    await expect(approveMessage("m2")).rejects.toThrow();
  });
});

describe("유입 중복 병합", () => {
  it("같은 이메일·같은 도메인은 병합하고 채널 수를 올린다", async () => {
    const a = await intakeLeads([{ company_name: "(주)가나다", company_domain: "https://www.gnd.example/", email: "a@gnd.example" }], "manual");
    expect(a.created).toHaveLength(1);
    const b = await intakeLeads([{ company_name: "가나다", email: "b@gnd.example", name: "박" }, { company_name: "다른회사" }], "csv");
    expect(b.merged).toHaveLength(1);
    expect(b.merged[0].channel_count).toBe(2);
    expect(b.created).toHaveLength(1);
  });
});

describe("메일과 전화 팔로업", () => {
  it("하단 안내는 한 번만 붙는다", () => {
    const s = DEFAULT_SETTINGS;
    const once = applyFooter("본문", s);
    expect(applyFooter(once, s).split(FOOTER_START).length).toBe(2);
    expect(once).toContain("수신 거부");
    expect(once).toContain("unsubscribe");
  });
  it("전화 시각은 발송 60분 뒤, 평일 9~18시로 맞춘다", () => {
    const s = { call_delay_minutes: 60, call_hours_start: 9, call_hours_end: 18 };
    const kst = (iso: string) => new Date(new Date(iso).getTime() - 9 * 3600000); // KST 시각 → Date
    expect(callDueAt(kst("2026-12-10T10:00:00Z"), s).toISOString()).toBe(kst("2026-12-10T11:00:00Z").toISOString()); // 목 10시 → 11시
    expect(callDueAt(kst("2026-12-10T17:30:00Z"), s).toISOString()).toBe(kst("2026-12-11T09:00:00Z").toISOString()); // 목 17:30 → 금 9시
    expect(callDueAt(kst("2026-12-11T18:00:00Z"), s).toISOString()).toBe(kst("2026-12-14T09:00:00Z").toISOString()); // 금 18시 → 월 9시
  });
  it("승인 → 보냄 표시 → 콜 과제 생성, 반려는 리드를 되돌린다", async () => {
    await saveSettings({}); // 키 없음: 콜 스크립트는 규칙 기본본
    const l = lead({ status: "awaiting_approval" });
    await db.put("lead", l);
    await db.put<Message>("message", { id: "m3", lead_id: l.id, kind: "initial", subject: "제목", body: applyFooter("본문", DEFAULT_SETTINGS), ai_body: applyFooter("본문", DEFAULT_SETTINGS), citations: [], status: "pending_approval", created_at: "" });
    const a = await approveMessage("m3");
    expect(a.message.status).toBe("approved");
    const s = await markSent("m3");
    expect(s.call?.status).toBe("scheduled");
    expect(s.call?.script_text).toContain("Compelling Reason");
    expect((await db.get<Lead>("lead", l.id))?.status).toBe("contacted");
    const l2 = lead({ status: "awaiting_approval" });
    await db.put("lead", l2);
    await db.put<Message>("message", { id: "m4", lead_id: l2.id, kind: "initial", subject: "s", body: "b", ai_body: "b", citations: [], status: "pending_approval", created_at: "" });
    await rejectMessage("m4", "너무 깁니다");
    expect((await db.get<Lead>("lead", l2.id))?.status).toBe("researched");
  });
});

describe("웹 페이지 읽기", () => {
  it("본문과 같은 사이트 링크만 뽑는다", () => {
    const p = extract('<title>회사 &amp; 소개</title><script>x</script><a href="/about">회사 소개</a><a href="https://other.example/">외부</a><p>본문</p>', "https://co.example/");
    expect(p.title).toBe("회사 & 소개");
    expect(p.links).toEqual([{ url: "https://co.example/about", text: "회사 소개" }]);
    expect(p.text).not.toContain("x");
  });
});
