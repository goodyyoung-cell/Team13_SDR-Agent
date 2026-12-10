// 뉴스 검색: 네이버 뉴스(NAVER API HUB 검색 API)와 Google 뉴스(공개 RSS, 키 불필요).
// 두 출처 모두 같은 형식으로 돌려준다: {title, summary, url, publisher, published_at, provider}
// 본문 전체가 아니라 제목·요약만 준다. 원문이 더 필요하면 에이전트가 fetch_webpage로 읽는다.

import { unescapeHtml } from "./web";

const MAX_ITEMS = 6;
const MAX_AGE_DAYS = 365; // 1년보다 오래된 기사는 '최근 소식'으로 쓰지 않는다

export interface Article {
  title: string;
  summary: string;
  url: string;
  publisher: string;
  published_at: string | null;
  provider: string;
}

const clean = (s: string | null | undefined, sep = " ") => unescapeHtml((s ?? "").replace(/<[^>]+>/g, sep)).split(/\s+/).join(" ").trim();

function recent(items: (Article & { _dt?: Date | null })[], maxAgeDays = MAX_AGE_DAYS, now = new Date()): Article[] {
  const cutoff = now.getTime() - maxAgeDays * 86400000;
  const out: Article[] = [];
  for (const it of items) {
    const d = it._dt;
    delete it._dt;
    if (d && d.getTime() < cutoff) continue;
    it.published_at = d ? d.toISOString().slice(0, 10) : null;
    out.push(it);
  }
  return out.slice(0, MAX_ITEMS);
}

const parseDate = (v?: string | null) => {
  if (!v) return null;
  const d = new Date(v);
  return isNaN(d.getTime()) ? null : d;
};

export class NaverNewsClient {
  static ENDPOINTS = {
    hub: ["https://naverapihub.apigw.ntruss.com/search/v1/news", "X-NCP-APIGW-API-KEY-ID", "X-NCP-APIGW-API-KEY"],
    legacy: ["https://openapi.naver.com/v1/search/news.json", "X-Naver-Client-Id", "X-Naver-Client-Secret"],
  } as const;
  private url: string;
  private headers: Record<string, string>;
  constructor(clientId: string, clientSecret: string, api: "hub" | "legacy" = "hub", private fetcher: typeof fetch = (...a) => fetch(...a)) {
    const [url, idH, secH] = NaverNewsClient.ENDPOINTS[api];
    this.url = url;
    this.headers = { [idH]: clientId, [secH]: clientSecret };
  }
  async search(query: string): Promise<Article[]> {
    const q = new URLSearchParams({ query, display: "20", sort: "date" });
    const resp = await this.fetcher(`${this.url}?${q}`, { headers: this.headers, signal: AbortSignal.timeout(15000) });
    if (!resp.ok) {
      let detail = (await resp.text()).slice(0, 200);
      try {
        const body = JSON.parse(detail);
        const err = body.error ?? body;
        detail = `${err.errorCode ?? ""} ${err.errorMessage ?? err.message ?? ""}`.trim();
      } catch {
        /* 원문 그대로 */
      }
      throw new Error(`네이버 뉴스 검색 실패 (HTTP ${resp.status}): ${detail}`);
    }
    const data = await resp.json();
    const items = (data.items ?? []).map((it: any) => {
      const url = it.originallink || it.link;
      let publisher = "";
      try {
        publisher = new URL(url).host;
      } catch {
        /* 무시 */
      }
      // 네이버는 검색어를 <b>로 감싼다. 인라인 태그라 공백 없이 지운다
      return { title: clean(it.title, ""), summary: clean(it.description, ""), url, publisher, provider: "naver", published_at: null, _dt: parseDate(it.pubDate) };
    });
    return recent(items);
  }
}

export class GoogleNewsClient {
  constructor(private fetcher: typeof fetch = (...a) => fetch(...a)) {}
  async search(query: string): Promise<Article[]> {
    const q = new URLSearchParams({ q: `${query} when:${MAX_AGE_DAYS}d`, hl: "ko", gl: "KR", ceid: "KR:ko" });
    const resp = await this.fetcher(`https://news.google.com/rss/search?${q}`, { signal: AbortSignal.timeout(15000) });
    if (!resp.ok) throw new Error(`Google 뉴스 HTTP ${resp.status}`);
    const xml = await resp.text();
    const tag = (block: string, name: string) => {
      const m = new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`).exec(block);
      return m ? m[1].replace(/^<!\[CDATA\[|\]\]>$/g, "") : "";
    };
    const items = [...xml.matchAll(/<item>([\s\S]*?)<\/item>/g)].map((m) => {
      const b = m[1];
      let title = clean(tag(b, "title"));
      const publisher = clean(tag(b, "source"));
      if (publisher && title.endsWith(` - ${publisher}`)) title = title.slice(0, -publisher.length - 3);
      return { title, summary: clean(tag(b, "description")), url: tag(b, "link").trim(), publisher, provider: "google", published_at: null, _dt: parseDate(tag(b, "pubDate")) };
    });
    items.sort((a, b) => (b._dt?.getTime() ?? 0) - (a._dt?.getTime() ?? 0));
    return recent(items);
  }
}
