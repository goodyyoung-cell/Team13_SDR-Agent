// OpenDART 클라이언트 (기업개황, 최근 공시, 주요 재무). https://opendart.fss.or.kr/guide/main.do
// 비상장 소기업은 대부분 DART에 없다. 그 경우 에이전트가 홈페이지 등 다른 출처로 넘어간다.
// 회사 고유번호 목록(corpCode.xml, zip)은 처음 한 번 받아 이 브라우저에 저장해 두고 다시 쓴다.

import { unzipSync, strFromU8 } from "fflate";
import { db } from "../lib/store";

const BASE = "https://opendart.fss.or.kr/api";
const CACHE_KEY = "cache:dart_corp_codes";
const CACHE_DAYS = 30;

/** 억 원 단위 금액을 읽기 쉬운 한국어로. 49658 → '4조 9,658억 원' */
export function wonText(eok: number | null | undefined): string | null {
  if (eok == null) return null;
  const sign = eok < 0 ? "-" : "";
  eok = Math.abs(eok);
  let jo = Math.floor(eok / 10000);
  let rest = Math.round(eok % 10000);
  if (rest === 10000) {
    jo += 1;
    rest = 0;
  }
  if (jo && rest) return `${sign}${jo}조 ${rest.toLocaleString("en-US")}억 원`;
  return jo ? `${sign}${jo}조 원` : `${sign}${rest.toLocaleString("en-US")}억 원`;
}

export const normName = (name: string) => name.replace(/\(주\)|㈜|주식회사/g, "").replace(/\s+/g, "").toLowerCase();

type Corp = [code: string, name: string, stock: string];

export function parseCorpCodes(xml: string): Corp[] {
  const out: Corp[] = [];
  for (const m of xml.matchAll(/<list>([\s\S]*?)<\/list>/g)) {
    const b = m[1];
    const code = /<corp_code>([^<]*)<\/corp_code>/.exec(b)?.[1] ?? "";
    const name = /<corp_name>([^<]*)<\/corp_name>/.exec(b)?.[1] ?? "";
    const stock = (/<stock_code>([^<]*)<\/stock_code>/.exec(b)?.[1] ?? "").trim();
    if (code && name) out.push([code, name, stock]);
  }
  return out;
}

export class DartClient {
  private corps: Corp[] | null = null;
  constructor(private apiKey: string, private fetcher: typeof fetch = (...a) => fetch(...a)) {}

  private async getJson(path: string, params: Record<string, string>) {
    const q = new URLSearchParams({ crtfc_key: this.apiKey, ...params });
    const resp = await this.fetcher(`${BASE}/${path}?${q}`, { signal: AbortSignal.timeout(30000) });
    if (!resp.ok) throw new Error(`DART HTTP ${resp.status}`);
    const data = await resp.json();
    // 000: 정상, 013: 조회된 데이터 없음
    if (!["000", "013"].includes(data.status)) throw new Error(`DART 오류 ${data.status}: ${data.message}`);
    return data;
  }

  async corpCodes(): Promise<Corp[]> {
    if (this.corps) return this.corps;
    const cached = await db.getRaw<{ at: number; list: Corp[] }>(CACHE_KEY);
    if (cached && Date.now() - cached.at < CACHE_DAYS * 86400000) return (this.corps = cached.list);
    const resp = await this.fetcher(`${BASE}/corpCode.xml?crtfc_key=${encodeURIComponent(this.apiKey)}`, { signal: AbortSignal.timeout(60000) });
    if (!resp.ok) throw new Error(`DART 고유번호 목록 HTTP ${resp.status}`);
    const buf = new Uint8Array(await resp.arrayBuffer());
    if (buf[0] !== 0x50 || buf[1] !== 0x4b) throw new Error(`DART 고유번호 목록을 받지 못했습니다: ${strFromU8(buf.slice(0, 200))}`);
    const files = unzipSync(buf);
    const xml = strFromU8(Object.values(files)[0]);
    this.corps = parseCorpCodes(xml);
    await db.setRaw(CACHE_KEY, { at: Date.now(), list: this.corps });
    return this.corps;
  }

  /** 회사명으로 후보 찾기. 정확히 같은 이름을 먼저, 상장사를 먼저 보여 준다 */
  async searchCompany(name: string, limit = 5) {
    const q = normName(name);
    if (!q) return [];
    const hits = (await this.corpCodes()).filter((c) => normName(c[1]).includes(q));
    hits.sort((a, b) => Number(normName(a[1]) !== q) - Number(normName(b[1]) !== q) || Number(a[2] === "") - Number(b[2] === ""));
    return hits.slice(0, limit).map(([corp_code, corp_name, stock_code]) => ({ corp_code, corp_name, stock_code }));
  }

  async company(corpCode: string) {
    const d = await this.getJson("company.json", { corp_code: corpCode });
    const keys = ["corp_name", "ceo_nm", "corp_cls", "induty_code", "est_dt", "hm_url", "adres"];
    return { ...Object.fromEntries(keys.map((k) => [k, d[k]])), source_url: `${BASE}/company.json?corp_code=${corpCode}` };
  }

  async recentDisclosures(corpCode: string, days = 180, limit = 5) {
    const bgn = new Date(Date.now() - days * 86400000).toISOString().slice(0, 10).replace(/-/g, "");
    const d = await this.getJson("list.json", { corp_code: corpCode, bgn_de: bgn, page_count: String(limit) });
    return (d.list ?? []).slice(0, limit).map((r: any) => ({
      date: r.rcept_dt,
      title: r.report_nm,
      source_url: `https://dart.fss.or.kr/dsaf001/main.do?rcpNo=${r.rcept_no}`,
    }));
  }

  /** 사업보고서 주요 계정에서 매출액과 영업이익. 단위는 억 원. 직전 연도가 없으면 그 전 해 */
  async keyFinancials(corpCode: string) {
    const thisYear = new Date().getFullYear();
    for (const year of [thisYear - 1, thisYear - 2]) {
      const d = await this.getJson("fnlttSinglAcnt.json", { corp_code: corpCode, bsns_year: String(year), reprt_code: "11011" });
      const rows: any[] = d.list ?? [];
      if (!rows.length) continue;
      // 연결재무제표(CFS)가 있으면 우선, 없으면 개별(OFS)
      const fs = rows.some((r) => r.fs_div === "CFS") ? "CFS" : "OFS";
      const amount = (acc: string) => {
        const r = rows.find((x) => x.fs_div === fs && x.account_nm === acc);
        const raw = (r?.thstrm_amount ?? "").replace(/,/g, "").trim();
        return raw && raw !== "-" ? Number(raw) / 1e8 : null;
      };
      const revenue = amount("매출액") ?? amount("수익(매출액)") ?? amount("영업수익");
      const op = amount("영업이익") ?? amount("영업이익(손실)");
      return {
        year,
        revenue_100m_krw: revenue != null ? Math.round(revenue * 10) / 10 : null,
        revenue_text: wonText(revenue),
        operating_income_text: wonText(op),
        operating_margin_pct: revenue && op != null ? Math.round((op / revenue) * 1000) / 10 : null,
        unit_note: "revenue_100m_krw는 억 원 단위입니다 (1 = 1억 원). 사실로 쓸 때는 revenue_text 표기를 그대로 쓰세요.",
        source_url: `${BASE}/fnlttSinglAcnt.json?corp_code=${corpCode}&bsns_year=${year}&reprt_code=11011`,
      };
    }
    return { error: "최근 2년 사업보고서 재무 자료가 없습니다." };
  }
}
