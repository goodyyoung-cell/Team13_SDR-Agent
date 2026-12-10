// 모델에 상관없이 쓰는 LLM 인터페이스와 Claude·Gemini 어댑터.
// 서버 없이 확장 프로그램이 직접 API를 부른다. 키는 사용자가 설정 화면에 넣고 이 브라우저에만 저장된다.

export interface ToolSpec {
  name: string;
  description: string;
  input_schema: Record<string, any>;
}

export interface ToolCall {
  id: string;
  name: string;
  args: Record<string, any>;
}

export interface ToolResult {
  call_id: string;
  name: string;
  content: any;
  is_error: boolean;
}

export interface ChatMessage {
  role: "user" | "assistant" | "tool";
  text?: string;
  tool_calls?: ToolCall[];
  tool_results?: ToolResult[];
  raw?: any; // 모델이 돌려준 원본 (Gemini는 함수 호출 서명을 그대로 돌려줘야 한다)
  provider?: string;
}

export interface LLMResponse {
  text: string;
  tool_calls: ToolCall[];
  raw?: any;
  truncated: boolean;
}

export interface LLM {
  provider: string;
  model: string;
  chat(system: string, messages: ChatMessage[], tools: ToolSpec[], maxTokens?: number, signal?: AbortSignal): Promise<LLMResponse>;
}

const contentStr = (c: any) => (typeof c === "string" ? c : JSON.stringify(c));

async function postJson(url: string, headers: Record<string, string>, body: any, signal?: AbortSignal, label = "LLM") {
  let lastErr: any;
  for (let attempt = 0; attempt < 3; attempt++) {
    const resp = await fetch(url, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body), signal });
    if (resp.ok) return resp.json();
    const text = await resp.text();
    lastErr = new Error(`${label} 호출 실패 (HTTP ${resp.status}): ${text.slice(0, 300)}`);
    // 과부하·속도 제한은 잠깐 기다렸다 다시
    if (![429, 500, 502, 503, 529].includes(resp.status)) break;
    await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
  }
  throw lastErr;
}

export class ClaudeLLM implements LLM {
  provider = "claude";
  constructor(private apiKey: string, public model: string) {}

  static toProvider(messages: ChatMessage[]) {
    const out: any[] = [];
    for (const m of messages) {
      if (m.role === "user") out.push({ role: "user", content: m.text ?? "" });
      else if (m.role === "assistant") {
        const blocks: any[] = [];
        if (m.text) blocks.push({ type: "text", text: m.text });
        for (const c of m.tool_calls ?? []) blocks.push({ type: "tool_use", id: c.id, name: c.name, input: c.args });
        out.push({ role: "assistant", content: blocks.length ? blocks : [{ type: "text", text: "(계속)" }] });
      } else {
        out.push({
          role: "user",
          content: (m.tool_results ?? []).map((r) => ({ type: "tool_result", tool_use_id: r.call_id, content: contentStr(r.content), is_error: r.is_error })),
        });
      }
    }
    return out;
  }

  async chat(system: string, messages: ChatMessage[], tools: ToolSpec[], maxTokens = 8000, signal?: AbortSignal): Promise<LLMResponse> {
    const data = await postJson(
      "https://api.anthropic.com/v1/messages",
      {
        "x-api-key": this.apiKey,
        "anthropic-version": "2023-06-01",
        // 확장 프로그램(브라우저)에서 직접 부를 때 필요한 헤더. 키는 사용자 본인의 것이고 이 브라우저에만 있다
        "anthropic-dangerous-direct-browser-access": "true",
      },
      {
        model: this.model,
        max_tokens: maxTokens,
        system,
        messages: ClaudeLLM.toProvider(messages),
        tools: tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.input_schema })),
      },
      signal,
      "Claude",
    );
    const text: string[] = [];
    const calls: ToolCall[] = [];
    for (const b of data.content ?? []) {
      if (b.type === "text") text.push(b.text);
      else if (b.type === "tool_use") calls.push({ id: b.id, name: b.name, args: b.input ?? {} });
    }
    return { text: text.join("\n"), tool_calls: calls, raw: data, truncated: data.stop_reason === "max_tokens" };
  }
}

function asObject(c: any): Record<string, any> {
  if (c && typeof c === "object" && !Array.isArray(c)) return c;
  if (typeof c === "string") {
    try {
      const p = JSON.parse(c);
      return p && typeof p === "object" && !Array.isArray(p) ? p : { result: p };
    } catch {
      return { result: c };
    }
  }
  return { result: c };
}

export class GeminiLLM implements LLM {
  provider = "gemini";
  constructor(private apiKey: string, public model: string) {}

  static toProvider(messages: ChatMessage[]) {
    const out: any[] = [];
    for (const m of messages) {
      if (m.role === "user") out.push({ role: "user", parts: [{ text: m.text ?? "" }] });
      else if (m.role === "assistant") {
        if (m.provider === "gemini" && m.raw) {
          out.push(m.raw); // 함수 호출 서명(thoughtSignature) 보존
          continue;
        }
        const parts: any[] = [];
        if (m.text) parts.push({ text: m.text });
        for (const c of m.tool_calls ?? []) parts.push({ functionCall: { name: c.name, args: c.args } });
        out.push({ role: "model", parts });
      } else {
        out.push({
          role: "user",
          parts: (m.tool_results ?? []).map((r) => ({ functionResponse: { name: r.name, response: asObject(r.content) } })),
        });
      }
    }
    return out;
  }

  async chat(system: string, messages: ChatMessage[], tools: ToolSpec[], maxTokens = 8000, signal?: AbortSignal): Promise<LLMResponse> {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(this.model)}:generateContent`;
    const data = await postJson(
      url,
      { "x-goog-api-key": this.apiKey },
      {
        systemInstruction: { parts: [{ text: system }] },
        contents: GeminiLLM.toProvider(messages),
        tools: tools.length
          ? [{ functionDeclarations: tools.map((t) => ({ name: t.name, description: t.description, parametersJsonSchema: t.input_schema })) }]
          : undefined,
        generationConfig: { maxOutputTokens: maxTokens },
      },
      signal,
      "Gemini",
    );
    const cand = data.candidates?.[0];
    const content = cand?.content ?? { role: "model", parts: [] };
    const text: string[] = [];
    const calls: ToolCall[] = [];
    for (const p of content.parts ?? []) {
      if (p.functionCall) calls.push({ id: p.functionCall.id ?? `call_${crypto.randomUUID().slice(0, 8)}`, name: p.functionCall.name, args: p.functionCall.args ?? {} });
      else if (p.text && !p.thought) text.push(p.text);
    }
    if (!content.role) content.role = "model";
    return { text: text.join("\n"), tool_calls: calls, raw: content, truncated: String(cand?.finishReason ?? "").includes("MAX_TOKENS") };
  }
}

export interface LLMKeys {
  provider: "claude" | "gemini";
  anthropic_key: string;
  anthropic_model: string;
  gemini_key: string;
  gemini_model: string;
}

export function makeLLM(s: LLMKeys, provider?: "claude" | "gemini"): LLM {
  const p = provider ?? s.provider;
  if (p === "claude") {
    if (!s.anthropic_key) throw new Error("Claude API 키가 없습니다. 설정에서 넣어 주세요.");
    return new ClaudeLLM(s.anthropic_key, s.anthropic_model);
  }
  if (!s.gemini_key) throw new Error("Gemini API 키가 없습니다. 설정에서 넣어 주세요.");
  return new GeminiLLM(s.gemini_key, s.gemini_model);
}
