// 모듈 1: 리서치 에이전트. 목표: "이 리드의 카드를 출처 있는 사실로 채워라."
// 에이전트가 고객사 홈페이지·DART·네이버 뉴스·Google 뉴스 중 무엇을 볼지 스스로 고르고, 빈칸이 남으면 다른 출처를 찾는다.
// 할루시네이션 방지: 이번 실행에서 도구가 실제로 돌려준 URL만 출처로 인정한다. 그 밖의 출처를 단 사실은 버린다.

import { runAgent, type Tool } from "../agent/loop";
import type { LLM } from "../agent/llm";
import { scoreLead } from "../lib/scoring";
import type { Lead, Score } from "../lib/types";
import type { DartClient } from "../tools/dart";
import type { GoogleNewsClient, NaverNewsClient } from "../tools/news";
import { fetchPage, type Page } from "../tools/web";

export const FACT_FIELDS = ["summary", "products", "customers", "employees", "revenue", "operating_margin", "recent_news", "talking_point"];
export const FACT_LABELS: Record<string, string> = {
  summary: "한 줄 소개",
  products: "주요 제품·서비스",
  customers: "주요 고객층",
  employees: "직원 수",
  revenue: "매출",
  operating_margin: "영업이익률",
  recent_news: "최근 소식·공시",
  talking_point: "대화 소재",
};

export const SYSTEM = `당신은 한국 B2B SaaS 회사의 SDR(영업개발 담당자)을 돕는 리서치 에이전트입니다.
목표는 리드의 회사에 대해 출처가 확인된 사실만 모으는 것입니다.

출처와 쓰임:
- 고객사 홈페이지(fetch_company_homepage → fetch_webpage): 한 줄 소개, 주요 제품·서비스, 주요 고객층. 첫 화면 링크 중 회사 소개·제품·고객사례 페이지를 골라 더 읽습니다.
- DART(dart_search → dart_company/dart_disclosures/dart_financials): 매출, 영업이익률, 최근 공시. 없으면 비상장 소기업일 수 있습니다.
- 뉴스(naver_news_search, google_news_search): 최근 소식과 첫 연락 때 쓸 대화 소재(talking_point). 국내 소식은 네이버를 먼저, 부족하면 Google로 보완합니다.
  고객 응대·디지털 전환·AI 도입·채용·신사업처럼 우리 제품(AI 고객문의 관리)과 이어지는 소식을 우선합니다.

규칙:
- 도구가 실제로 돌려준 내용만 사실로 씁니다. 추측하거나 일반 지식으로 채우지 않습니다.
- 한 번에 여러 도구를 함께 호출해도 됩니다 (예: 홈페이지와 뉴스 검색을 동시에).
- 동명 회사나 무관한 기사는 버립니다. 같은 소식이 여러 기사에 있으면 하나만 씁니다.
- 한 도구가 실패하면 다른 출처를 시도합니다. 같은 실패를 반복하지 않습니다.
- 재무정보와 공시 여부를 확인했으면 compute_score를 호출합니다. 모르는 값은 비워 둡니다.
- 마지막에 반드시 submit_findings를 호출합니다. 찾지 못한 항목은 missing에 적습니다.
- 개인정보(담당자 연락처 등)는 조사하지 않습니다.`;

export function buildGoal(lead: Lead): string {
  const card = { company_name: lead.company_name, company_domain: lead.company_domain, title: lead.title, source: lead.source, inbound_at: lead.inbound_at, notes: lead.notes };
  return `다음 리드의 회사를 조사해 카드를 채우세요.\n리드 정보: ${JSON.stringify(card)}\n채울 항목: ${FACT_FIELDS.join(", ")}`;
}

export interface FactIn {
  field: string;
  value: string;
  source_type: string;
  source_url: string;
}

export class ResearchContext {
  seenUrls = new Set<string>();
  score: Score | null = null;
  constructor(
    public lead: Lead,
    public dart: DartClient | null,
    public naver: NaverNewsClient | null,
    public google: GoogleNewsClient | null,
    public fetch: (url: string) => Promise<Page> = (u) => fetchPage(u),
  ) {}

  private remember(...urls: (string | null | undefined)[]) {
    urls.forEach((u) => u && this.seenUrls.add(u));
  }

  async fetchWebpage(url: string) {
    const page: any = await this.fetch(url);
    this.remember(url, page.url);
    if ((page.text ?? "").length < 100 && !page.links?.length) page.note = "본문이 거의 없습니다. 자바스크립트로 그리는 페이지일 수 있으니 뉴스나 DART를 쓰세요.";
    return page;
  }

  async fetchCompanyHomepage() {
    const domain = (this.lead.company_domain ?? "").trim().replace(/^https?:\/\//, "").replace(/\/+$/, "");
    if (!domain) return { error: "리드에 회사 도메인이 없습니다. DART 기업개황의 홈페이지 주소나 뉴스를 쓰세요." };
    const cands = [`https://${domain}`, ...(domain.startsWith("www.") ? [] : [`https://www.${domain}`])];
    const errors: string[] = [];
    for (const url of cands) {
      try {
        return await this.fetchWebpage(url);
      } catch (e: any) {
        errors.push(`${url}: ${e?.message ?? e}`);
      }
    }
    return { error: `홈페이지를 열지 못했습니다 (${errors.join("; ")}). 뉴스나 DART를 쓰세요.` };
  }

  private async news(client: NaverNewsClient | GoogleNewsClient | null, name: string, query: string) {
    if (!client) return { error: `${name} 뉴스 검색을 쓸 수 없습니다(키 없음). 다른 뉴스 출처나 홈페이지를 쓰세요.` };
    const items = await client.search(query);
    this.remember(...items.map((i) => i.url));
    if (!items.length) return { articles: [], note: "최근 1년 안의 기사가 없습니다. 검색어를 바꾸거나 다른 출처를 쓰세요." };
    return { articles: items, note: "제목·요약만 있습니다. 사실로 쓸 때는 기사 url을 출처로 달고, 회사와 무관한 동명 기사는 버리세요." };
  }

  computeScore(a: { revenue_100m_krw?: number; operating_margin_pct?: number; recent_disclosure?: boolean } = {}) {
    this.score = scoreLead({
      source: this.lead.source,
      inbound_at: this.lead.inbound_at,
      title: this.lead.title,
      revenue_100m_krw: a.revenue_100m_krw ?? null,
      operating_margin_pct: a.operating_margin_pct ?? null,
      recent_disclosure: !!a.recent_disclosure,
      channel_count: this.lead.channel_count,
    });
    return this.score;
  }

  submitFindings(facts: FactIn[], missing: string[] = []) {
    const accepted: FactIn[] = [];
    const rejected: any[] = [];
    for (const f of facts ?? []) {
      const url = (f.source_url ?? "").trim();
      if (FACT_FIELDS.includes(f.field) && f.value && this.seenUrls.has(url))
        accepted.push({ field: f.field, value: f.value, source_type: f.source_type, source_url: url });
      else rejected.push({ fact: f, reason: "출처가 이번 조사에서 확인한 URL이 아니거나 형식이 잘못됨" });
    }
    return { accepted, rejected, missing, score: this.score };
  }

  tools(): Tool[] {
    const corp = { type: "object", properties: { corp_code: { type: "string" } }, required: ["corp_code"] };
    const query = {
      type: "object",
      properties: { query: { type: "string", description: "검색어. 보통 회사명, 필요하면 '회사명 고객센터', '회사명 AI' 처럼 좁힌다" } },
      required: ["query"],
    };
    const needDart = () => {
      if (!this.dart) throw new Error("DART API 키가 없어 사용할 수 없습니다. 다른 출처를 쓰세요.");
      return this.dart;
    };
    return [
      {
        name: "fetch_company_homepage",
        description: "리드가 남긴 회사 도메인의 홈페이지 첫 화면을 읽는다 (https, www 순으로 시도). 본문과 같은 사이트 링크 목록을 돌려준다.",
        input_schema: { type: "object", properties: {} },
        fn: () => this.fetchCompanyHomepage(),
      },
      {
        name: "fetch_webpage",
        description: "웹 페이지 하나를 읽어 제목, 본문(최대 6000자), 같은 사이트의 링크 목록을 돌려준다. 홈페이지 링크 중 회사 소개·제품·고객사례 페이지를 골라 더 읽거나, 뉴스 원문을 읽을 때 쓴다.",
        input_schema: { type: "object", properties: { url: { type: "string" } }, required: ["url"] },
        fn: ({ url }) => this.fetchWebpage(String(url)),
      },
      {
        name: "naver_news_search",
        description: "네이버 뉴스에서 최근 1년 기사를 최신순으로 최대 6건 찾는다 (제목, 요약, 언론사, 날짜, 원문 url). 국내 기업 소식에 강하다.",
        input_schema: query,
        fn: ({ query: q }) => this.news(this.naver, "네이버", String(q)),
      },
      {
        name: "google_news_search",
        description: "Google 뉴스에서 최근 1년 기사를 최신순으로 최대 6건 찾는다 (제목, 언론사, 날짜, url). 네이버에 없는 매체나 해외 보도를 보완한다.",
        input_schema: query,
        fn: ({ query: q }) => this.news(this.google, "Google", String(q)),
      },
      {
        name: "dart_search",
        description: "DART에서 회사명으로 고유번호(corp_code) 후보를 찾는다. 상장·외감 법인 위주라 소기업은 없을 수 있다.",
        input_schema: { type: "object", properties: { company_name: { type: "string" } }, required: ["company_name"] },
        fn: async ({ company_name }) => ({ candidates: await needDart().searchCompany(String(company_name)), note: "후보가 없으면 비상장 소기업일 수 있습니다." }),
      },
      {
        name: "dart_company",
        description: "DART 기업개황: 대표자, 업종, 설립일, 홈페이지 주소.",
        input_schema: corp,
        fn: async ({ corp_code }) => {
          const info = await needDart().company(String(corp_code));
          this.remember(info.source_url);
          return info;
        },
      },
      {
        name: "dart_disclosures",
        description: "DART 최근 6개월 공시 최대 5건 (제목, 날짜, 원문 링크).",
        input_schema: corp,
        fn: async ({ corp_code }) => {
          const items = await needDart().recentDisclosures(String(corp_code));
          this.remember(...items.map((i: any) => i.source_url));
          return { disclosures: items };
        },
      },
      {
        name: "dart_financials",
        description: "DART 사업보고서 기준 직전 연도 매출액(억 원)과 영업이익률(%).",
        input_schema: corp,
        fn: async ({ corp_code }) => {
          const fin: any = await needDart().keyFinancials(String(corp_code));
          this.remember(fin.source_url);
          return fin;
        },
      },
      {
        name: "compute_score",
        description: "규칙 기반 우선순위 점수와 근거 태그를 계산한다. 찾은 재무정보와 최근 공시 여부를 넣는다. 모르는 값은 비워 둔다 (중립 점수 처리).",
        input_schema: {
          type: "object",
          properties: {
            revenue_100m_krw: { type: "number", description: "매출, 억 원" },
            operating_margin_pct: { type: "number", description: "영업이익률, %" },
            recent_disclosure: { type: "boolean" },
          },
        },
        fn: (a) => this.computeScore(a),
      },
      {
        name: "submit_findings",
        description: "조사를 마치고 결과를 제출한다. 각 사실에는 이번 조사에서 도구가 돌려준 URL을 출처로 단다. 출처가 없는 사실은 제출하지 말고, 찾지 못한 항목은 missing에 적는다.",
        input_schema: {
          type: "object",
          properties: {
            facts: {
              type: "array",
              items: {
                type: "object",
                properties: {
                  field: { type: "string", enum: FACT_FIELDS },
                  value: { type: "string" },
                  source_type: { type: "string", enum: ["dart", "homepage", "news", "lead_record", "other"] },
                  source_url: { type: "string" },
                },
                required: ["field", "value", "source_type", "source_url"],
              },
            },
            missing: { type: "array", items: { type: "string" } },
          },
          required: ["facts"],
        },
        fn: ({ facts, missing }) => this.submitFindings(facts ?? [], missing ?? []),
        terminal: true,
      },
    ];
  }
}

export interface ResearchResult {
  run_id: string;
  status: string;
  stop_reason: string;
  facts: FactIn[];
  rejected: any[];
  missing: string[];
  score: Score;
}

export async function runResearch(lead: Lead, llm: LLM, ctx: ResearchContext, opts: { trigger?: string; max_steps?: number; signal?: AbortSignal; onStep?: (s: any) => void } = {}): Promise<ResearchResult> {
  const result = await runAgent(llm, SYSTEM, buildGoal(lead), ctx.tools(), {
    workflow: "research",
    trigger: opts.trigger ?? "manual",
    lead_id: lead.id,
    max_steps: opts.max_steps ?? 14,
    signal: opts.signal,
    onStep: opts.onStep,
  });
  const findings = result.terminal_output ?? { accepted: [], rejected: [], missing: FACT_FIELDS, score: null };
  // 에이전트가 점수 도구를 부르지 않았으면 리드 정보만으로 계산한다 (재무는 중립 처리)
  const score = findings.score ?? ctx.score ?? ctx.computeScore();
  return { run_id: result.run_id, status: result.status, stop_reason: result.stop_reason, facts: findings.accepted, rejected: findings.rejected, missing: findings.missing ?? [], score };
}
