// CSV 리드 업로드. 열 이름은 한국어·영어 별칭을 인식한다.
import type { LeadInput } from "../lib/actions";
import type { LeadSource } from "../lib/types";

export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let q = false;
  const s = text.replace(/^﻿/, "");
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (q) {
      if (ch === '"' && s[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') q = false;
      else cell += ch;
    } else if (ch === '"') q = true;
    else if (ch === ",") {
      row.push(cell);
      cell = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && s[i + 1] === "\n") i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else cell += ch;
  }
  if (cell || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows.filter((r) => r.some((c) => c.trim()));
}

const ALIASES: Record<keyof LeadInput, string[]> = {
  company_name: ["company_name", "company", "회사명", "회사", "기업명"],
  company_domain: ["company_domain", "domain", "website", "homepage", "도메인", "홈페이지", "웹사이트"],
  name: ["name", "contact", "이름", "담당자", "성명"],
  email: ["email", "e-mail", "이메일", "메일"],
  phone: ["phone", "tel", "전화", "전화번호", "연락처"],
  title: ["title", "position", "직급", "직책", "직위"],
  source: ["source", "유입", "유입경로", "유입 경로", "채널"],
  notes: ["notes", "note", "memo", "메모", "비고", "문의내용"],
  inbound_at: ["inbound_at", "date", "유입일", "날짜"],
};
const SOURCE_ALIASES: Record<string, LeadSource> = {
  demo_request: "demo_request",
  데모: "demo_request",
  "데모 요청": "demo_request",
  데모요청: "demo_request",
  web_inquiry: "web_inquiry",
  "웹 문의": "web_inquiry",
  웹문의: "web_inquiry",
  문의: "web_inquiry",
  seminar: "seminar",
  세미나: "seminar",
  웨비나: "seminar",
  business_card: "business_card",
  명함: "business_card",
};

export function rowsToLeads(rows: string[][]): LeadInput[] {
  if (rows.length < 2) return [];
  const header = rows[0].map((h) => h.trim().toLowerCase());
  const idx = Object.fromEntries(
    Object.entries(ALIASES).map(([k, al]) => [k, header.findIndex((h) => al.map((a) => a.toLowerCase()).includes(h))]),
  ) as Record<keyof LeadInput, number>;
  return rows.slice(1).map((r) => {
    const get = (k: keyof LeadInput) => (idx[k] >= 0 ? (r[idx[k]] ?? "").trim() : "");
    const src = get("source");
    const inbound = get("inbound_at");
    return {
      company_name: get("company_name"),
      company_domain: get("company_domain") || undefined,
      name: get("name") || undefined,
      email: get("email") || undefined,
      phone: get("phone") || undefined,
      title: get("title") || undefined,
      source: SOURCE_ALIASES[src] ?? SOURCE_ALIASES[src.toLowerCase()] ?? "other",
      notes: get("notes") || undefined,
      inbound_at: inbound && !isNaN(new Date(inbound).getTime()) ? new Date(inbound).toISOString() : undefined,
    };
  });
}
