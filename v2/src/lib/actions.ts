// 화면과 백그라운드가 부르는 실행 단위. 워크플로우(에이전트)를 부르고 결과를 브라우저 저장소에 반영한다.
// 안전장치는 여기서 코드로 지킨다:
// - 수신 거부한 리드에게는 초안·승인·발송·전화를 만들지 않는다 (서버 DB 트리거 대신 이 파일이 막는다).
// - 고객에게 나가는 행동(발송)은 도구가 아니다. 사람이 승인하고 Gmail에서 직접 보낸다.
// - 콜 과제를 취소하는 경우는 수신 거부 하나뿐이다. 답장이 와도 전화는 그대로 두고 알림만 붙인다.

import { makeLLM, type LLM } from "../agent/llm";
import { DartClient } from "../tools/dart";
import { GoogleNewsClient, NaverNewsClient } from "../tools/news";
import { runCallScript, renderScriptText, sentPhrase } from "../workflows/callScript";
import { applyFooter, composeBody, runDraft, stripFooter } from "../workflows/draft";
import { runExtractLessons } from "../workflows/feedback";
import { renderHandoffText, runHandoff } from "../workflows/handoff";
import { runReplyTriage } from "../workflows/reply";
import { ResearchContext, runResearch } from "../workflows/research";
import { normName } from "../tools/dart";
import { db, getSettings, nowIso, uid } from "./store";
import type { CallOutcome, CallTask, Fact, Handoff, Lead, LeadSource, Lesson, Message, Reply, Revision, Settings, Step } from "./types";

export interface RunHooks {
  onStep?: (s: Step) => void;
  signal?: AbortSignal;
  provider?: "claude" | "gemini";
}

async function llmFor(s: Settings, provider?: "claude" | "gemini"): Promise<LLM> {
  return makeLLM(s, provider);
}

/** LLM 없이도 되는 일(규칙 스크립트 등)을 위해, 키가 없으면 null */
function llmOrNull(s: Settings, provider?: "claude" | "gemini"): LLM | null {
  try {
    return makeLLM(s, provider);
  } catch {
    return null;
  }
}

const who = (s: Settings) => s.sdr_name || "담당자";

// ---------- 리드 유입 (중복 병합) ----------

export interface LeadInput {
  company_name: string;
  company_domain?: string;
  name?: string;
  email?: string;
  phone?: string;
  title?: string;
  source?: LeadSource;
  notes?: string;
  inbound_at?: string;
}

export const cleanDomain = (d?: string) =>
  (d ?? "")
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/^www\./, "")
    .replace(/\/.*$/, "");

/** 중복 규칙: ① 같은 이메일 → 같은 사람, 병합 ② 같은 회사(도메인 또는 법인 표기를 뺀 회사명) → 대표 리드에 병합 ③ 그 외 신규.
 *  회사당 대표 리드 하나만 에이전트가 처리해 같은 회사에 메일이 몰리지 않게 한다. 병합 수는 점수의 '여러 채널 유입' 가점이 된다. */
export async function intakeLeads(rows: LeadInput[], channel: Lead["intake_channel"]) {
  const existing = await db.list<Lead>("lead");
  const out = { created: [] as Lead[], merged: [] as Lead[], skipped: [] as { row: LeadInput; reason: string }[] };
  for (const row of rows) {
    if (!row.company_name?.trim()) {
      out.skipped.push({ row, reason: "회사명 없음" });
      continue;
    }
    const email = row.email?.trim().toLowerCase();
    const domain = cleanDomain(row.company_domain);
    const cname = normName(row.company_name);
    const match =
      (email && existing.find((l) => l.email?.toLowerCase() === email)) ||
      existing.find((l) => (domain && cleanDomain(l.company_domain) === domain) || normName(l.company_name) === cname);
    const now = nowIso();
    if (match) {
      if (match.status === "unsubscribed") {
        out.skipped.push({ row, reason: "수신 거부한 회사·사람입니다. 자동으로 연락을 재개하지 않습니다." });
        continue;
      }
      const sameEmail = email && match.email?.toLowerCase() === email;
      const merged: Lead = {
        ...match,
        channel_count: match.channel_count + 1,
        notes: [match.notes, row.notes && `[추가 유입] ${row.notes}`].filter(Boolean).join("\n"),
        phone: match.phone || row.phone,
        company_domain: match.company_domain || row.company_domain,
        updated_at: now,
      };
      if (!sameEmail && row.name) merged.notes += `\n[같은 회사 다른 담당자] ${row.name} ${row.title ?? ""} ${row.email ?? ""}`.trimEnd();
      await db.put("lead", merged);
      Object.assign(match, merged);
      out.merged.push(merged);
      continue;
    }
    const lead: Lead = {
      id: uid(),
      company_name: row.company_name.trim(),
      company_domain: domain || undefined,
      name: row.name?.trim() || undefined,
      email: email || undefined,
      phone: row.phone?.trim() || undefined,
      title: row.title?.trim() || undefined,
      source: row.source ?? "other",
      inbound_at: row.inbound_at ?? now,
      notes: row.notes?.trim() || undefined,
      channel_count: 1,
      intake_channel: channel,
      status: "new",
      created_at: now,
      updated_at: now,
    };
    await db.put("lead", lead);
    existing.push(lead);
    out.created.push(lead);
  }
  return out;
}

/** 지금 보는 페이지를 이 회사와 이어 둔다. 같은 페이지를 다시 열면 같은 회사 카드를 보여 준다 */
export async function linkPage(leadId: string, url: string) {
  const lead = await db.get<Lead>("lead", leadId);
  if (!lead || lead.pages?.includes(url)) return;
  await db.patch<Lead>("lead", leadId, { pages: [...(lead.pages ?? []), url].slice(-20) });
}

export async function updateContact(leadId: string, c: { name?: string; title?: string; email?: string }) {
  const email = c.email?.trim().toLowerCase();
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error("이메일 형식을 확인해 주세요");
  return db.patch<Lead>("lead", leadId, { name: c.name?.trim() || undefined, title: c.title?.trim() || undefined, email: email || undefined, updated_at: nowIso() });
}

// ---------- 모듈 1: 리서치 ----------

const running = new Set<string>();
async function exclusive<T>(key: string, fn: () => Promise<T>): Promise<T> {
  if (running.has(key)) throw new Error("이미 실행 중입니다. 끝날 때까지 기다려 주세요.");
  running.add(key);
  try {
    return await fn();
  } finally {
    running.delete(key);
  }
}

export async function researchLead(leadId: string, hooks: RunHooks = {}) {
  return exclusive(`research:${leadId}`, async () => {
    const s = await getSettings();
    const lead = await db.get<Lead>("lead", leadId);
    if (!lead) throw new Error("리드를 찾을 수 없습니다");
    const llm = await llmFor(s, hooks.provider);
    const ctx = new ResearchContext(
      lead,
      s.dart_key ? new DartClient(s.dart_key) : null,
      s.naver_id && s.naver_secret ? new NaverNewsClient(s.naver_id, s.naver_secret, s.naver_api) : null,
      new GoogleNewsClient(),
    );
    const r = await runResearch(lead, llm, ctx, { max_steps: s.max_steps_research, signal: hooks.signal, onStep: hooks.onStep });
    // 이번 조사 결과로 사실을 바꾼다 (출처가 확인된 것만)
    const old = await db.list<Fact>("fact", (f) => f.lead_id === leadId);
    await db.remove("fact", old.map((f) => f.id));
    const now = nowIso();
    const facts: Fact[] = r.facts.map((f) => ({ id: uid(), lead_id: leadId, ...f, run_id: r.run_id, created_at: now }));
    await db.putMany("fact", facts);
    const cur = (await db.get<Lead>("lead", leadId))!;
    await db.put("lead", { ...cur, score: r.score, status: cur.status === "new" ? "researched" : cur.status, updated_at: nowIso() });
    return { ...r, facts };
  });
}

// ---------- 모듈 2-1: 첫 메일 초안 ----------

export async function activeLessons() {
  return (await db.list<Lesson>("lesson", (l) => l.status === "active")).sort((a, b) => a.created_at.localeCompare(b.created_at));
}

export async function draftLead(leadId: string, hooks: RunHooks = {}) {
  return exclusive(`draft:${leadId}`, async () => {
    const s = await getSettings();
    const lead = await db.get<Lead>("lead", leadId);
    if (!lead) throw new Error("리드를 찾을 수 없습니다");
    if (lead.status === "unsubscribed") throw new Error("수신 거부한 리드에게는 메일을 쓰지 않습니다.");
    const facts = await db.list<Fact>("fact", (f) => f.lead_id === leadId);
    const lessons = (await activeLessons()).map((l) => ({ id: l.id, text: l.text }));
    const llm = await llmFor(s, hooks.provider);
    const r = await runDraft(lead, facts, lead.score, llm, { lessons, signal: hooks.signal });
    if (!r.draft) throw new Error(`초안을 만들지 못했습니다 (${r.stop_reason}). 실행 기록을 확인해 주세요.`);
    // 같은 리드의 이전 승인 대기 초안은 새 초안으로 대체한다
    const olds = await db.list<Message>("message", (m) => m.lead_id === leadId && m.kind === "initial" && m.status === "pending_approval");
    for (const o of olds) await db.patch<Message>("message", o.id, { status: "cancelled" });
    const body = composeBody(r.draft.body, s);
    const msg: Message = {
      id: uid(),
      lead_id: leadId,
      kind: "initial",
      subject: r.draft.subject,
      body,
      ai_body: body,
      citations: r.draft.citations,
      status: "pending_approval",
      run_id: r.run_id,
      applied_lessons: lessons,
      created_at: nowIso(),
    };
    await db.put("message", msg);
    await db.patch<Lead>("lead", leadId, { status: "awaiting_approval", updated_at: nowIso() });
    return msg;
  });
}

// ---------- 승인·반려·대화형 수정 ----------

async function assertContactable(leadId: string) {
  const lead = await db.get<Lead>("lead", leadId);
  if (!lead) throw new Error("리드를 찾을 수 없습니다");
  if (lead.status === "unsubscribed") throw new Error("수신 거부한 리드입니다. 발송할 수 없습니다.");
  return lead;
}

async function learn(source: "edit" | "reject" | "chat", msg: Message, extra: { before?: string; after?: string; feedback?: string; reason?: string }) {
  const s = await getSettings();
  const llm = llmOrNull(s);
  if (!llm) return { saved: [] as Lesson[], dropped: [] as any[] };
  const lead = await db.get<Lead>("lead", msg.lead_id);
  const existing = (await activeLessons()).map((l) => l.text);
  const banned = [lead?.company_name, lead?.name, lead?.company_domain?.split(".")[0]].filter(Boolean) as string[];
  const out = await runExtractLessons(source, llm, { ...extra, existing, bannedTerms: banned, leadId: msg.lead_id });
  const now = nowIso();
  const saved: Lesson[] = out.lessons.map((l) => ({ id: uid(), text: l.text, why: l.why, source, status: "active", message_id: msg.id, created_by: who(s), created_at: now }));
  await db.putMany("lesson", saved);
  return { saved, dropped: out.dropped };
}

export async function approveMessage(id: string, edited?: { subject: string; body: string }) {
  const s = await getSettings();
  const msg = await db.get<Message>("message", id);
  if (!msg || msg.status !== "pending_approval") throw new Error("승인 대기 중인 메일이 아닙니다");
  await assertContactable(msg.lead_id);
  const subject = (edited?.subject ?? msg.subject).trim();
  const body = applyFooter(edited?.body ?? msg.body, s);
  const changed = stripFooter(body) !== stripFooter(msg.ai_body) || subject !== msg.subject;
  const next = await db.patch<Message>("message", id, { subject, body, status: "approved", decided_by: who(s), decided_at: nowIso() });
  // 담당자가 고쳐서 승인했으면 무엇을 고쳤는지에서 배운다 (실패해도 승인은 유지)
  const learning = changed && msg.kind === "initial" ? learn("edit", msg, { before: msg.ai_body, after: body }).catch(() => null) : Promise.resolve(null);
  return { message: next!, learning };
}

export async function rejectMessage(id: string, reason: string) {
  const s = await getSettings();
  const msg = await db.get<Message>("message", id);
  if (!msg || msg.status !== "pending_approval") throw new Error("승인 대기 중인 메일이 아닙니다");
  await db.patch<Message>("message", id, { status: "rejected", reject_reason: reason, decided_by: who(s), decided_at: nowIso() });
  const lead = await db.get<Lead>("lead", msg.lead_id);
  if (lead && lead.status === "awaiting_approval") await db.patch<Lead>("lead", lead.id, { status: "researched", updated_at: nowIso() });
  // '연락하면 안 되는 대상'처럼 작성 방식이 아닌 사유는 배울 것이 없을 수 있다 (코치가 빈 목록을 낸다)
  return msg.kind === "initial" && reason.trim() ? learn("reject", msg, { before: msg.ai_body, reason }).catch(() => null) : null;
}

export async function reviseMessage(id: string, feedback: string, saveLesson: boolean, hooks: RunHooks = {}) {
  const s = await getSettings();
  const msg = await db.get<Message>("message", id);
  if (!msg || msg.status !== "pending_approval") throw new Error("승인 대기 중인 메일이 아닙니다");
  if (!feedback.trim()) throw new Error("피드백을 적어 주세요");
  const lead = await assertContactable(msg.lead_id);
  const facts = await db.list<Fact>("fact", (f) => f.lead_id === lead.id);
  const lessons = (await activeLessons()).map((l) => ({ id: l.id, text: l.text }));
  const llm = await llmFor(s, hooks.provider);
  const r = await runDraft(lead, facts, lead.score, llm, { lessons, revision: { subject: msg.subject, body: msg.body, feedback }, signal: hooks.signal });
  if (!r.draft) throw new Error(`다시 쓰지 못했습니다 (${r.stop_reason}). 피드백을 조금 바꿔 다시 시도해 주세요.`);
  const body = composeBody(r.draft.body, s);
  await db.patch<Message>("message", id, { subject: r.draft.subject, body, ai_body: body, citations: r.draft.citations, applied_lessons: lessons, run_id: r.run_id });
  const rev: Revision = { id: uid(), message_id: id, feedback, requested_by: who(s), run_id: r.run_id, created_at: nowIso() };
  await db.put("revision", rev);
  const learned = saveLesson ? await learn("chat", msg, { before: msg.body, feedback }).catch(() => null) : null;
  return { saved: learned?.saved ?? [] };
}

/** 승인된 메일을 Gmail 작성창에 채워 연다. 보내기 버튼은 사람이 누른다 */
export function gmailComposeUrl(to: string, subject: string, body: string) {
  const q = new URLSearchParams({ view: "cm", fs: "1", to, su: subject, body });
  return `https://mail.google.com/mail/?${q}`;
}

// ---------- 발송 기록과 전화 팔로업 ----------

/** 발송 시각 + 지연(기본 60분)을 평일 전화 가능 시간(한국 시간)으로 맞춘다 */
export function callDueAt(sentAt: Date, s: Pick<Settings, "call_delay_minutes" | "call_hours_start" | "call_hours_end">): Date {
  const KST = 9 * 3600000;
  let t = new Date(sentAt.getTime() + s.call_delay_minutes * 60000);
  for (let i = 0; i < 14; i++) {
    const k = new Date(t.getTime() + KST);
    const day = k.getUTCDay();
    const hour = k.getUTCHours() + k.getUTCMinutes() / 60;
    const dayStart = Date.UTC(k.getUTCFullYear(), k.getUTCMonth(), k.getUTCDate(), s.call_hours_start) - KST;
    if (day === 0 || day === 6 || hour >= s.call_hours_end) {
      t = new Date(dayStart + 86400000); // 다음 날 시작 시각
      continue;
    }
    if (hour < s.call_hours_start) t = new Date(dayStart);
    return t;
  }
  return t;
}

export async function markSent(id: string, hooks: RunHooks = {}) {
  const s = await getSettings();
  const msg = await db.get<Message>("message", id);
  if (!msg || msg.status !== "approved") throw new Error("승인된 메일만 발송 처리할 수 있습니다");
  const lead = await assertContactable(msg.lead_id);
  const sentAt = new Date();
  await db.patch<Message>("message", id, { status: "sent", sent_at: sentAt.toISOString() });
  if (msg.kind !== "initial") return { call: null };
  await db.patch<Lead>("lead", lead.id, { status: "contacted", updated_at: nowIso() });
  // 첫 메일 1시간 뒤 SDR 전화 팔로업 과제. 스크립트는 규칙 기본본을 먼저 넣고, 에이전트 결과가 나오면 바꾼다
  const due = callDueAt(sentAt, s);
  const when = sentPhrase(sentAt.toISOString(), due.toISOString());
  const base = await runCallScript(lead, [], lead.score, { subject: msg.subject, body: msg.body }, null, { bookingUrl: s.booking_url, whenSent: when, sdrName: s.sdr_name });
  const task: CallTask = {
    id: uid(),
    lead_id: lead.id,
    message_id: id,
    due_at: due.toISOString(),
    status: "scheduled",
    script: base.script,
    script_text: renderScriptText(base.script, lead, due.toISOString()),
    script_by: "rule",
    created_at: nowIso(),
  };
  await db.put("call", task);
  const llm = llmOrNull(s, hooks.provider);
  const scripting = (async () => {
    if (!llm) return task;
    const facts = await db.list<Fact>("fact", (f) => f.lead_id === lead.id);
    const r = await runCallScript(lead, facts, lead.score, { subject: msg.subject, body: msg.body }, llm, { bookingUrl: s.booking_url, whenSent: when, sdrName: s.sdr_name, signal: hooks.signal });
    const cur = await db.get<CallTask>("call", task.id);
    if (!cur || cur.status === "cancelled") return cur;
    return db.patch<CallTask>("call", task.id, { script: { ...r.script, notices: cur.script?.notices ?? [] }, script_text: renderScriptText({ ...r.script, notices: cur.script?.notices ?? [] }, lead, task.due_at), script_by: r.by });
  })().catch(() => task);
  return { call: task, scripting };
}

export async function recordCallOutcome(
  taskId: string,
  r: { outcome: CallOutcome; email_received?: boolean | null; meeting_preference?: string; compelling_reason?: string; outcome_notes?: string },
) {
  const s = await getSettings();
  const task = await db.get<CallTask>("call", taskId);
  if (!task) throw new Error("콜 과제를 찾을 수 없습니다");
  await db.patch<CallTask>("call", taskId, { ...r, status: "done", called_by: who(s), called_at: nowIso() });
  if (r.outcome === "unsubscribe") await unsubscribeLead(task.lead_id, "전화에서 연락 거부");
  return db.get<CallTask>("call", taskId);
}

// ---------- 모듈 2-2: 답장 분류 ----------

export async function unsubscribeLead(leadId: string, reason: string) {
  const now = nowIso();
  const lead = await db.get<Lead>("lead", leadId);
  if (lead)
    await db.put("lead", { ...lead, status: "unsubscribed", unsubscribed_at: now, unsubscribe_pending: false, notes: [lead.notes, `[수신 거부] ${reason}`].filter(Boolean).join("\n"), updated_at: now });
  // 모든 발송과 전화를 즉시 멈춘다
  for (const m of await db.list<Message>("message", (m) => m.lead_id === leadId && ["pending_approval", "approved"].includes(m.status))) await db.patch<Message>("message", m.id, { status: "cancelled" });
  for (const c of await db.list<CallTask>("call", (c) => c.lead_id === leadId && ["scheduled", "on_hold"].includes(c.status)))
    await db.patch<CallTask>("call", c.id, { status: "cancelled", hold_reason: reason });
}

async function addCallNotice(leadId: string, text: string) {
  for (const c of await db.list<CallTask>("call", (c) => c.lead_id === leadId && ["scheduled", "on_hold"].includes(c.status))) {
    const lead = (await db.get<Lead>("lead", leadId))!;
    const script = { ...c.script, notices: [...(c.script?.notices ?? []), { text }] };
    await db.patch<CallTask>("call", c.id, { script, script_text: renderScriptText(script, lead, c.due_at) });
  }
}

export async function triageReply(leadId: string, body: string, hooks: RunHooks = {}) {
  const s = await getSettings();
  const lead = await db.get<Lead>("lead", leadId);
  if (!lead) throw new Error("리드를 찾을 수 없습니다");
  const lastSent = (await db.list<Message>("message", (m) => m.lead_id === leadId && m.status === "sent")).sort((a, b) => (b.sent_at ?? "").localeCompare(a.sent_at ?? ""))[0];
  const llm = llmOrNull(s, hooks.provider);
  const t = await runReplyTriage(lead, body, llm, { lastMessageBody: lastSent?.body, signal: hooks.signal });
  const reply: Reply = { id: uid(), lead_id: leadId, body, received_at: nowIso(), classification: t.classification, confidence: t.confidence, reason: t.reason, action: t.action, by: t.by, run_id: t.run_id };
  let handoff: Handoff | null = null;
  if (t.action === "unsubscribe") {
    await db.put("reply", reply);
    await unsubscribeLead(leadId, `답장에서 수신 거부 (${t.by === "rule" ? "규칙" : `AI 확신도 ${t.confidence}`})`);
    return { reply, triage: t, handoff };
  }
  if (t.action === "confirm_unsubscribe") {
    // LLM만 판단했고 확신이 부족하다 → 담당자가 확정할 때까지 전화 보류
    await db.patch<Lead>("lead", leadId, { status: "needs_human", unsubscribe_pending: true, updated_at: nowIso() });
    for (const c of await db.list<CallTask>("call", (c) => c.lead_id === leadId && c.status === "scheduled"))
      await db.patch<CallTask>("call", c.id, { status: "on_hold", hold_reason: "수신 거부 의사 확인 필요" });
  } else if (t.action === "answer_draft" && t.answer) {
    const msgBody = applyFooter(t.answer.body, s);
    const m: Message = { id: uid(), lead_id: leadId, kind: "answer", subject: t.answer.subject, body: msgBody, ai_body: msgBody, citations: t.answer.citations, status: "pending_approval", run_id: t.run_id, created_at: nowIso() };
    await db.put("message", m);
    reply.answer_message_id = m.id;
    await db.patch<Lead>("lead", leadId, { status: "replied", updated_at: nowIso() });
  } else if (t.action === "handoff") {
    await db.put("reply", reply);
    handoff = await handoffLead(leadId, "답장에서 관심 표명", hooks);
    return { reply, triage: t, handoff };
  } else {
    await db.patch<Lead>("lead", leadId, { status: t.action === "followup_later" ? "replied" : "needs_human", updated_at: nowIso() });
  }
  await db.put("reply", reply);
  await addCallNotice(leadId, `고객이 답장했습니다 (${t.classification}): "${body.slice(0, 60)}" — 통화 전에 확인하세요.`);
  return { reply, triage: t, handoff };
}

/** 확신도가 낮았던 수신 거부를 담당자가 확정하거나 풀어 준다 */
export async function confirmUnsubscribe(leadId: string, isUnsubscribe: boolean) {
  if (isUnsubscribe) return unsubscribeLead(leadId, "담당자가 수신 거부로 확정");
  await db.patch<Lead>("lead", leadId, { unsubscribe_pending: false, status: "replied", updated_at: nowIso() });
  for (const c of await db.list<CallTask>("call", (c) => c.lead_id === leadId && c.status === "on_hold")) await db.patch<CallTask>("call", c.id, { status: "scheduled", hold_reason: undefined });
}

// ---------- 모듈 4: 인계 ----------

export async function handoffLead(leadId: string, reason: string, hooks: RunHooks = {}) {
  const s = await getSettings();
  const lead = await db.get<Lead>("lead", leadId);
  if (!lead) throw new Error("리드를 찾을 수 없습니다");
  const [facts, messages, replies, calls] = await Promise.all([
    db.list<Fact>("fact", (f) => f.lead_id === leadId),
    db.list<Message>("message", (m) => m.lead_id === leadId),
    db.list<Reply>("reply", (r) => r.lead_id === leadId),
    db.list<CallTask>("call", (c) => c.lead_id === leadId),
  ]);
  const r = await runHandoff(lead, facts, messages, replies, calls, llmOrNull(s, hooks.provider), reason, hooks.signal);
  const h: Handoff = { id: uid(), lead_id: leadId, reason, summary: r.summary, questions: r.questions, text: renderHandoffText(r.summary, r.questions), by: r.by, run_id: r.run_id, created_at: nowIso() };
  await db.put("handoff", h);
  if (lead.status !== "unsubscribed") await db.patch<Lead>("lead", leadId, { status: "handed_off", updated_at: nowIso() });
  return h;
}

// ---------- 지침 관리, 내보내기 ----------

export async function setLessonStatus(id: string, status: Lesson["status"]) {
  return db.patch<Lesson>("lesson", id, { status });
}

export async function exportData() {
  return { exported_at: nowIso(), app: "SDR 에이전트 v2 (Chrome 확장, 서버 없음)", data: await db.exportAll() };
}

export async function resetData() {
  await db.clearAll(["settings", "cache:dart_corp_codes"]);
}

