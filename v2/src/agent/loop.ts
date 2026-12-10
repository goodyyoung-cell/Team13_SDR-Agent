// 에이전트 루프: 목표를 받은 LLM이 도구를 고르고, 결과를 보고 다시 판단한다.
//   LLM 호출 → 도구 호출이 있으면 실행하고 결과를 돌려줌 → 다시 LLM 호출 → …
//   끝나는 조건: 도구 호출 없이 답함 / terminal 도구 호출 / 최대 단계 도달 / 오류
// 도구 실행은 여기서 직접 한다. 그래야 모든 단계가 실행 로그에 남고, 최대 단계와 오류를 우리가 통제한다.

import { db, nowIso, uid } from "../lib/store";
import type { Run, Step } from "../lib/types";
import type { ChatMessage, LLM, ToolResult, ToolSpec } from "./llm";

export interface Tool {
  name: string;
  description: string;
  input_schema: Record<string, any>;
  fn: (args: any) => any | Promise<any>;
  terminal?: boolean; // 이 도구를 부르면 루프가 끝난다 (예: 결과 제출)
}

/** 근거 규칙 위반. 루프가 메시지를 LLM에게 돌려줘 다시 쓰게 한다 */
export class GroundingError extends Error {}

// 실행 로그에 '어떤 도구를 왜 골랐는지'를 남기기 위해 모든 에이전트에 붙이는 규칙
export const REASON_RULE =
  "\n\n실행 기록 규칙: 도구를 호출할 때는 호출 직전에, 왜 이 도구를 고르는지(무엇을 확인하려는지) 한 문장으로 먼저 쓰세요. 이 문장은 평가용 실행 로그에 남습니다.";

export interface AgentResult {
  status: "succeeded" | "stopped" | "failed";
  stop_reason: string;
  final_text: string;
  terminal_output?: any;
  steps: number;
  run_id: string;
}

export interface RunOptions {
  workflow: string;
  trigger?: string;
  lead_id?: string;
  max_steps?: number;
  max_tokens?: number;
  signal?: AbortSignal;
  onStep?: (step: Step) => void;
}

const MAX_LOG_CHARS = 4000;

/** 실행 로그용으로 큰 출력을 줄인다 (저장 공간 절약). LLM에게는 원본을 준다 */
function shrink(value: any): any {
  const s = JSON.stringify(value ?? null);
  if (s.length <= MAX_LOG_CHARS) return value;
  return { _truncated: true, preview: s.slice(0, MAX_LOG_CHARS) };
}

export class RunLog {
  run: Run;
  private saving: Promise<void> = Promise.resolve();
  constructor(workflow: string, trigger: string, model: string, lead_id?: string) {
    this.run = { id: uid(), workflow, trigger, model, lead_id, status: "running", steps: [], started_at: nowIso() };
  }
  private save() {
    const snapshot = structuredClone(this.run);
    this.saving = this.saving.then(() => db.put("run", snapshot).then(() => undefined));
    return this.saving;
  }
  start() {
    return this.save();
  }
  step(s: Step) {
    this.run.steps.push({ ...s, input: shrink(s.input), output: shrink(s.output) });
    return this.save();
  }
  finish(status: Run["status"], stop_reason: string, final_text: string, error?: string) {
    Object.assign(this.run, { status, stop_reason, final_text, error, finished_at: nowIso() });
    return this.save();
  }
}

export async function runAgent(llm: LLM, system: string, goal: string, tools: Tool[], opts: RunOptions): Promise<AgentResult> {
  const log = new RunLog(opts.workflow, opts.trigger ?? "manual", `${llm.provider}:${llm.model}`, opts.lead_id);
  await log.start();
  const specs: ToolSpec[] = tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.input_schema }));
  const byName = new Map(tools.map((t) => [t.name, t]));
  const sys = system + REASON_RULE;
  const messages: ChatMessage[] = [{ role: "user", text: goal }];
  const maxSteps = opts.max_steps ?? 8;
  let stepNo = 0;
  let lastText = "";

  const finals = tools.filter((t) => t.terminal);

  /** LLM 한 번 부르고, 고른 도구를 실행한다. 끝났으면 결과를, 아니면 null을 돌려준다 */
  const turn = async (turnSpecs: ToolSpec[]): Promise<AgentResult | null> => {
    if (opts.signal?.aborted) throw new Error("사용자가 중단했습니다");
    const t0 = performance.now();
    const resp = await llm.chat(sys, messages, turnSpecs, opts.max_tokens ?? 8000, opts.signal);
    lastText = resp.text || lastText;
    const llmStep: Step = {
      step_no: ++stepNo,
      kind: "llm",
      text: resp.text,
      output: { tool_calls: resp.tool_calls.map((c) => ({ name: c.name, args: c.args })) },
      duration_ms: Math.round(performance.now() - t0),
    };
    await log.step(llmStep);
    opts.onStep?.(llmStep);
    messages.push({ role: "assistant", text: resp.text, tool_calls: resp.tool_calls, raw: resp.raw, provider: llm.provider });

    if (!resp.tool_calls.length) {
      await log.finish("succeeded", "finished", resp.text);
      return { status: "succeeded", stop_reason: "finished", final_text: resp.text, steps: stepNo, run_id: log.run.id };
    }

    // 한 응답 안의 여러 도구 호출은 함께 실행한다 (예: 홈페이지와 뉴스 검색 동시에)
    const allowed = new Set(turnSpecs.map((t) => t.name));
    const outcomes = await Promise.all(
      resp.tool_calls.map(async (call) => {
        const tool = allowed.has(call.name) ? byName.get(call.name) : undefined;
        const t1 = performance.now();
        let output: any;
        let isError = false;
        if (resp.truncated) {
          output = { error: "응답이 최대 길이에서 잘려 이 호출의 입력이 불완전합니다. 내용을 더 짧게 줄여서 다시 호출하세요." };
          isError = true;
        } else if (!tool) {
          output = { error: `지금 쓸 수 없는 도구입니다: ${call.name}. 사용 가능: ${[...allowed].join(", ")}` };
          isError = true;
        } else {
          try {
            output = await tool.fn(call.args ?? {});
          } catch (e: any) {
            // 도구 오류는 LLM에게 알려 다른 방법을 찾게 한다
            output = { error: `${e?.name ?? "Error"}: ${e?.message ?? e}` };
            isError = true;
          }
        }
        return { call, tool, output: output ?? null, isError, ms: Math.round(performance.now() - t1) };
      }),
    );

    const results: ToolResult[] = [];
    let terminalHit = false;
    let terminalOutput: any;
    for (const o of outcomes) {
      const step: Step = { step_no: ++stepNo, kind: "tool", tool_name: o.call.name, input: o.call.args, output: o.output, is_error: o.isError, duration_ms: o.ms };
      await log.step(step);
      opts.onStep?.(step);
      results.push({ call_id: o.call.id, name: o.call.name, content: o.output, is_error: o.isError });
      if (o.tool?.terminal && !o.isError) {
        terminalHit = true;
        terminalOutput = o.output;
      }
    }
    messages.push({ role: "tool", tool_results: results });
    if (terminalHit) {
      await log.finish("succeeded", "terminal_tool", lastText);
      return { status: "succeeded", stop_reason: "terminal_tool", final_text: lastText, terminal_output: terminalOutput, steps: stepNo, run_id: log.run.id };
    }
    return null;
  };

  try {
    for (let i = 0; i < maxSteps; i++) {
      const r = await turn(specs);
      if (r) return r;
    }
    // 단계 한도에 닿았는데 결과를 제출하지 않았다 → 더 조사하지 말고 지금까지 확인한 것으로 제출하게 한다 (최대 2번)
    if (finals.length) {
      const names = finals.map((t) => t.name).join(" 또는 ");
      messages.push({ role: "user", text: `단계 한도에 도달했습니다. 더 조사하지 말고, 지금까지 도구로 확인한 내용만으로 ${names}를 지금 바로 호출하세요. 확인하지 못한 항목은 비워 두세요.` });
      const finalSpecs = specs.filter((t) => finals.some((f) => f.name === t.name));
      for (let k = 0; k < 2; k++) {
        const r = await turn(finalSpecs);
        if (r) return r;
      }
    }
    await log.finish("stopped", "max_steps", lastText);
    return { status: "stopped", stop_reason: "max_steps", final_text: lastText, steps: stepNo, run_id: log.run.id };
  } catch (e: any) {
    await log.finish("failed", "error", lastText, String(e?.message ?? e));
    throw e;
  }
}
