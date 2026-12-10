// 웹 페이지 읽기. 본문 텍스트와 같은 사이트 안의 링크를 돌려준다.
// 링크 목록을 함께 주는 이유: 어떤 페이지(회사 소개, 제품, 고객사례)를 더 읽을지 에이전트가 스스로 고르게 하기 위해서다.
// 확장 프로그램은 host_permissions가 있어 다른 사이트를 직접 읽을 수 있다 (서버 경유 없음).

export const MAX_TEXT = 6000;
const MAX_LINKS = 30;
const THIN_TEXT = 200;

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", middot: "·" };
export function unescapeHtml(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === "#") {
      const code = e[1].toLowerCase() === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : m;
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

const site = (url: string) => {
  try {
    return new URL(url).host.toLowerCase().replace(/^www\./, "");
  } catch {
    return "";
  }
};

export interface Page {
  url: string;
  title: string;
  text: string;
  truncated: boolean;
  links: { url: string; text: string }[];
  note?: string;
}

export function extract(html: string, baseUrl: string): Page {
  const titleM = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  const title = titleM ? unescapeHtml(titleM[1]).trim() : "";
  const host = site(baseUrl);
  const links: Page["links"] = [];
  const seen = new Set<string>();
  const hrefRe = /<a\s[^>]*href=["']([^"'#]+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  let m: RegExpExecArray | null;
  while ((m = hrefRe.exec(html)) && links.length < MAX_LINKS) {
    let url: string;
    try {
      url = new URL(m[1].trim(), baseUrl).toString();
    } catch {
      continue;
    }
    if (site(url) !== host || seen.has(url) || url.replace(/\/$/, "") === baseUrl.replace(/\/$/, "")) continue;
    seen.add(url);
    links.push({ url, text: unescapeHtml(m[2].replace(/<[^>]+>/g, " ")).split(/\s+/).join(" ").trim().slice(0, 60) });
  }
  const body = html.replace(/<(script|style|noscript|svg)[^>]*>[\s\S]*?<\/\1>/gi, " ").replace(/<[^>]+>/g, " ");
  const text = unescapeHtml(body).split(/\s+/).join(" ").trim();
  return { url: baseUrl, title, text: text.slice(0, MAX_TEXT), truncated: text.length > MAX_TEXT, links };
}

/** 본문이 거의 없는 첫 화면이 meta refresh나 스크립트로 다른 경로로 보내는 경우 그 주소 */
export function redirectTarget(html: string, baseUrl: string): string | null {
  const cands: string[] = [];
  const meta = /<meta[^>]+http-equiv=["']?refresh["']?[^>]+content=["'][^"']*url=([^"'>]+)/i.exec(html);
  if (meta) cands.push(meta[1]);
  for (const s of html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/gi)) {
    for (const r of s[1].matchAll(/(?:location(?:\.href)?|\bhref)\s*=\s*["']([^"']+)["']|location\.replace\(\s*["']([^"']+)["']/g)) cands.push(r[1] ?? r[2]);
  }
  for (const c of cands) {
    try {
      const url = new URL(c.trim(), baseUrl).toString();
      if (url.startsWith("http") && site(url) === site(baseUrl) && !/\.(ico|css|js|png|jpe?g|gif|svg|webp|woff2?)(\?|$)/i.test(url) && url.replace(/\/$/, "") !== baseUrl.replace(/\/$/, ""))
        return url;
    } catch {
      /* 무시 */
    }
  }
  return null;
}

async function decode(resp: Response): Promise<string> {
  const buf = await resp.arrayBuffer();
  const ct = resp.headers.get("content-type") ?? "";
  let charset = /charset=([\w-]+)/i.exec(ct)?.[1];
  let text = new TextDecoder(charset || "utf-8").decode(buf);
  if (!charset) {
    // 오래된 한국 사이트는 EUC-KR이 meta 태그에만 적혀 있다
    const meta = /<meta[^>]+charset=["']?([\w-]+)/i.exec(text.slice(0, 3000))?.[1];
    if (meta && !/utf-?8/i.test(meta)) {
      try {
        text = new TextDecoder(meta).decode(buf);
      } catch {
        /* 모르는 인코딩이면 utf-8 그대로 */
      }
    }
  }
  return text;
}

export async function fetchPage(url: string, fetcher: typeof fetch = fetch): Promise<Page> {
  if (!/^https?:\/\//.test(url)) url = "https://" + url;
  const get = (u: string) => fetcher(u, { redirect: "follow", signal: AbortSignal.timeout(20000) });
  const resp = await get(url);
  if ([401, 403, 429].includes(resp.status)) throw new Error(`사이트가 자동 접근을 막았습니다 (HTTP ${resp.status}). 우회하지 말고 다른 출처를 쓰세요.`);
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
  const html = await decode(resp);
  const finalUrl = resp.url || url;
  const page = extract(html, finalUrl);
  if (page.text.length < THIN_TEXT && !page.links.length) {
    const target = redirectTarget(html, finalUrl);
    if (target) {
      const next = await get(target);
      if (next.ok) return extract(await decode(next), next.url || target);
    }
  }
  return page;
}
