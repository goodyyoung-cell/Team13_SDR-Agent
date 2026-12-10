// 규칙 기반 리드 점수 (만점 100).
// LLM은 점수를 매기지 않는다. 에이전트는 이 함수를 도구로 호출하고, 돌려받은 근거 태그로 "왜 이 순서인지"를 설명한다.

import type { Score } from "./types";

export const SOURCE_POINTS: Record<string, [number, string]> = {
  demo_request: [30, "데모 요청"],
  web_inquiry: [22, "웹 문의"],
  seminar: [12, "세미나 참석"],
  business_card: [6, "명함"],
  other: [6, "기타 유입"],
};

const DAYS_POINT_PER_DAY = 3;
const DAYS_POINT_MAX = 15;

const TITLE_LEVELS: [number, string, string[]][] = [
  [20, "대표·임원", ["대표", "ceo", "cto", "cfo", "coo", "사장", "부사장", "전무", "상무", "이사", "임원", "본부장", "founder"]],
  [15, "팀장·부장", ["팀장", "부장", "실장", "센터장", "head", "director"]],
  [10, "과장·차장", ["차장", "과장", "책임", "수석", "선임"]],
  [5, "실무자", ["대리", "주임", "사원", "연구원", "staff"]],
];
const TITLE_UNKNOWN_POINTS = 10; // 매니저·프로 같은 수평 호칭은 중간 점수 + 확인 필요

const FIT_MAX = 20;
const FIT_NEUTRAL = 10;
const RECENT_DISCLOSURE_POINTS = 5;
const EXTRA_CHANNEL_POINTS = 5;
const SIGNAL_MAX = 15;

export function titleLevel(title?: string | null): [number, string | null] {
  const t = (title ?? "").trim().toLowerCase();
  if (t) for (const [p, label, kws] of TITLE_LEVELS) if (kws.some((k) => t.includes(k))) return [p, label];
  return [TITLE_UNKNOWN_POINTS, null];
}

function fitPoints(rev?: number | null, margin?: number | null): [number, string[]] {
  if (rev == null && margin == null) return [FIT_NEUTRAL, ["재무정보 없음"]];
  const tags: string[] = [];
  let p = 0;
  if (rev == null) p += 6;
  else if (rev < 10) p += 3;
  else if (rev < 100) p += 7;
  else {
    p += 12;
    tags.push("매출 100억 이상");
  }
  if (margin == null) p += 4;
  else if (margin < 0) {
    p += 1;
    tags.push("영업적자");
  } else if (margin < 10) p += 4;
  else {
    p += 8;
    tags.push("영업이익률 10% 이상");
  }
  return [Math.min(p, FIT_MAX), tags];
}

export function scoreLead(a: {
  source: string;
  inbound_at: string;
  title?: string | null;
  revenue_100m_krw?: number | null;
  operating_margin_pct?: number | null;
  recent_disclosure?: boolean;
  channel_count?: number;
  now?: Date;
}): Score {
  const now = a.now ?? new Date();
  const tags: string[] = [];
  const breakdown: Record<string, number> = {};
  const [sp, stag] = SOURCE_POINTS[a.source] ?? SOURCE_POINTS.other;
  breakdown.source = sp;
  tags.push(stag);
  const days = Math.max(0, Math.floor((now.getTime() - new Date(a.inbound_at).getTime()) / 86400000));
  breakdown.elapsed = Math.min(days * DAYS_POINT_PER_DAY, DAYS_POINT_MAX);
  if (days >= 1) tags.push(`${days}일 경과`);
  const [tp, tl] = titleLevel(a.title);
  breakdown.title = tp;
  tags.push(tl ? `${tl}급` : "직급 확인 필요");
  const [fit, fitTags] = fitPoints(a.revenue_100m_krw, a.operating_margin_pct);
  breakdown.fit = fit;
  tags.push(...fitTags);
  let signal = 0;
  if (a.recent_disclosure) {
    signal += RECENT_DISCLOSURE_POINTS;
    tags.push("최근 공시");
  }
  const ch = a.channel_count ?? 1;
  if (ch > 1) {
    signal += EXTRA_CHANNEL_POINTS * (ch - 1);
    tags.push(`${ch}개 채널 유입`);
  }
  breakdown.signal = Math.min(signal, SIGNAL_MAX);
  const score = Math.round(Object.values(breakdown).reduce((x, y) => x + y, 0) * 10) / 10;
  return { score, tags, breakdown };
}

export const SOURCE_LABELS: Record<string, string> = Object.fromEntries(Object.entries(SOURCE_POINTS).map(([k, [, l]]) => [k, l]));
