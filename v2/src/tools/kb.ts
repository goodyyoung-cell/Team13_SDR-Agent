// 승인된 자료(지식베이스) 검색과 근거 확인.
// 제품·가격·정책에 관한 문장은 여기서 찾은 조각을 근거로만 쓴다. 근거가 없으면 모른다고 하고 사람에게 넘긴다.
// 자료: 가상 제품 '노바데스크' 문서 6개 (src/knowledge/*.md). '## 제목' 단위 조각으로 나누고,
// 한국어에 맞게 글자 2-gram 겹침(IDF 가중)으로 점수를 매기는 키워드 검색이다. 임베딩 키가 필요 없고 결과를 설명하기 쉽다.

import { GroundingError, type Tool } from "../agent/loop";
import product from "../knowledge/01_product.md?raw";
import pricing from "../knowledge/02_pricing.md?raw";
import faq from "../knowledge/03_faq.md?raw";
import objections from "../knowledge/04_objections.md?raw";
import security from "../knowledge/05_security.md?raw";
import cases from "../knowledge/06_cases.md?raw";

export const MIN_SCORE = 0.08;
export const PRICE_PATTERN = /\d[\d,]*\s*(원|만\s*원)|할인|무료\s*체험|가격|요금/;
export const PRICING_DOC = "02_pricing";

export interface Chunk {
  id: string;
  doc: string;
  heading: string;
  text: string;
}

export function bigrams(text: string): Set<string> {
  const s = text.toLowerCase().replace(/[^0-9a-z가-힣]+/g, " ");
  const grams = new Set<string>();
  for (const w of s.split(" ").filter(Boolean)) {
    if (w.length === 1) grams.add(w);
    for (let i = 0; i < w.length - 1; i++) grams.add(w.slice(i, i + 2));
  }
  return grams;
}

export function splitMarkdown(stem: string, text: string): Chunk[] {
  let doc = stem;
  const chunks: Chunk[] = [];
  let heading = "";
  let buf: string[] = [];
  const flush = () => {
    const body = buf.join("\n").trim();
    if (heading && body) chunks.push({ id: `${stem}#${heading}`, doc, heading, text: body });
  };
  for (const line of text.split(/\r?\n/)) {
    if (line.startsWith("# ")) doc = line.slice(2).trim();
    else if (line.startsWith("## ")) {
      flush();
      heading = line.slice(3).trim();
      buf = [];
    } else if (heading) buf.push(line);
  }
  flush();
  return chunks;
}

export class KnowledgeBase {
  private grams: Set<string>[];
  private idf = new Map<string, number>();
  private unknownIdf: number;
  constructor(public chunks: Chunk[]) {
    this.grams = chunks.map((c) => bigrams(`${c.doc} ${c.heading} ${c.text}`));
    const n = chunks.length;
    const df = new Map<string, number>();
    for (const g of this.grams) for (const x of g) df.set(x, (df.get(x) ?? 0) + 1);
    for (const [g, d] of df) this.idf.set(g, Math.log((n + 1) / (d + 0.5)));
    this.unknownIdf = Math.log((n + 1) / 0.5);
  }
  get(id: string) {
    return this.chunks.find((c) => c.id === id);
  }
  search(query: string, k = 3) {
    const q = bigrams(query);
    if (!q.size) return [];
    const weight = new Map([...q].map((g) => [g, this.idf.get(g) ?? this.unknownIdf]));
    const total = [...weight.values()].reduce((a, b) => a + b, 0);
    const scored: [number, Chunk][] = [];
    this.chunks.forEach((c, i) => {
      let hit = 0;
      for (const g of q) if (this.grams[i].has(g)) hit += weight.get(g)!;
      if (hit) scored.push([hit / total, c]);
    });
    scored.sort((a, b) => b[0] - a[0]);
    return scored
      .slice(0, k)
      .filter(([s]) => s >= MIN_SCORE)
      .map(([s, c]) => ({ id: c.id, doc: c.doc, heading: c.heading, text: c.text, score: Math.round(s * 1000) / 1000 }));
  }
}

let _kb: KnowledgeBase | null = null;
export function defaultKb(): KnowledgeBase {
  if (!_kb) {
    const docs: [string, string][] = [
      ["01_product", product],
      ["02_pricing", pricing],
      ["03_faq", faq],
      ["04_objections", objections],
      ["05_security", security],
      ["06_cases", cases],
    ];
    _kb = new KnowledgeBase(docs.flatMap(([stem, text]) => splitMarkdown(stem, text)));
  }
  return _kb;
}

/** 이번 실행에서 search_kb로 실제 받은 조각 id만 근거로 인정한다 */
export class KnowledgeContext {
  seen = new Set<string>();
  constructor(public kb: KnowledgeBase = defaultKb()) {}

  searchKb(query: string) {
    const hits = this.kb.search(query);
    hits.forEach((h) => this.seen.add(h.id));
    if (!hits.length) return { results: [], note: "승인된 자료에 근거가 없습니다. 이 내용은 쓰지 말고, 필요하면 사람에게 넘기세요." };
    return { results: hits };
  }

  /** kb_ids를 검증하고 정리해 돌려준다. 규칙 위반이면 GroundingError */
  check(body: string, kbIds: string[]): string[] {
    const unseen = kbIds.filter((i) => !this.seen.has(i));
    if (unseen.length) throw new GroundingError(`이번에 search_kb로 받지 않은 자료 id입니다: ${JSON.stringify(unseen)}. 검색 결과의 id만 쓰세요.`);
    if (PRICE_PATTERN.test(body) && !kbIds.some((i) => i.startsWith(PRICING_DOC)))
      throw new GroundingError("가격·할인·체험 조건을 언급했지만 가격 자료(02_pricing) 근거가 없습니다. search_kb로 가격 자료를 찾아 kb_ids에 넣거나, 해당 문장을 빼세요.");
    return [...new Set(kbIds)];
  }

  tool(): Tool {
    return {
      name: "search_kb",
      description:
        "승인된 제품 자료(소개, 가격, FAQ, 반대 의견 대응, 보안, 고객 사례)를 검색한다. 제품·가격·정책에 관한 문장은 반드시 여기서 찾은 내용만 쓴다. 결과가 없으면 그 내용은 쓰지 않는다.",
      input_schema: { type: "object", properties: { query: { type: "string", description: "찾을 내용, 한국어" } }, required: ["query"] },
      fn: ({ query }) => this.searchKb(String(query ?? "")),
    };
  }
}
