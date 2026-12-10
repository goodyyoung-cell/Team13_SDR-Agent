// 확장 프로그램 전체에서 쓰는 데이터 모양. 모두 브라우저 안(chrome.storage.local)에 저장한다.

export type LeadSource = "demo_request" | "web_inquiry" | "seminar" | "business_card" | "other";

export type LeadStatus =
  | "new" // 들어옴, 아직 조사 전
  | "researched" // 리서치 끝 (점수 있음)
  | "awaiting_approval" // 첫 메일 초안이 승인을 기다림
  | "contacted" // 첫 메일 보냄
  | "replied" // 답장 받음
  | "needs_human" // 사람이 판단해야 함
  | "handed_off" // 인간 SDR에게 인계
  | "unsubscribed"; // 수신 거부. 모든 발송·전화 중단

export interface Score {
  score: number;
  tags: string[];
  breakdown: Record<string, number>;
}

export interface Lead {
  id: string;
  company_name: string;
  company_domain?: string;
  name?: string;
  email?: string;
  phone?: string;
  title?: string;
  source: LeadSource;
  inbound_at: string;
  notes?: string;
  channel_count: number;
  intake_channel: "sample" | "manual" | "page_capture" | "csv";
  status: LeadStatus;
  score?: Score;
  unsubscribed_at?: string;
  unsubscribe_pending?: boolean; // LLM만 판단했고 확신도가 0.9 미만 → 사람이 확인할 때까지 전화 보류
  pages?: string[]; // 이 회사를 조사하려고 열어 둔 페이지(기사 등). 다시 열면 같은 회사 카드를 보여 준다
  created_at: string;
  updated_at: string;
}

export interface Fact {
  id: string;
  lead_id: string;
  field: string;
  value: string;
  source_type: string;
  source_url: string;
  run_id: string;
  created_at: string;
}

export interface Citation {
  type: "fact" | "kb";
  id: string;
}

export type MessageStatus = "pending_approval" | "approved" | "sent" | "rejected" | "cancelled";

export interface Message {
  id: string;
  lead_id: string;
  kind: "initial" | "answer";
  subject: string;
  body: string;
  ai_body: string; // AI가 처음 쓴 본문 (사람이 고쳤는지 비교용)
  citations: Citation[];
  status: MessageStatus;
  run_id?: string;
  applied_lessons?: { id: string; text: string }[];
  decided_by?: string;
  decided_at?: string;
  reject_reason?: string;
  sent_at?: string;
  created_at: string;
}

export interface Revision {
  id: string;
  message_id: string;
  feedback: string;
  requested_by: string;
  run_id?: string;
  created_at: string;
}

export type CallOutcome = "interested" | "not_now" | "needs_info" | "no_answer" | "voicemail" | "wrong_contact" | "unsubscribe";

export interface CallTask {
  id: string;
  lead_id: string;
  message_id: string;
  due_at: string;
  status: "scheduled" | "on_hold" | "done" | "cancelled";
  script?: any;
  script_text?: string;
  script_by?: "agent" | "rule";
  notified_at?: string;
  outcome?: CallOutcome;
  email_received?: boolean | null;
  meeting_preference?: string;
  compelling_reason?: string;
  outcome_notes?: string;
  called_by?: string;
  called_at?: string;
  hold_reason?: string;
  created_at: string;
}

export interface Reply {
  id: string;
  lead_id: string;
  body: string;
  received_at: string;
  classification: string;
  confidence: number;
  reason: string;
  action: string;
  by: "rule" | "agent";
  run_id?: string;
  answer_message_id?: string;
}

export interface Handoff {
  id: string;
  lead_id: string;
  reason: string;
  summary: any;
  questions: { topic: string; label: string; question: string }[];
  text: string;
  by: "agent" | "rule";
  run_id?: string;
  created_at: string;
}

export interface Lesson {
  id: string;
  text: string;
  why?: string;
  source: "edit" | "reject" | "chat";
  status: "active" | "disabled";
  message_id?: string;
  created_by?: string;
  created_at: string;
}

export interface Step {
  step_no: number;
  kind: "llm" | "tool";
  text?: string;
  tool_name?: string;
  input?: any;
  output?: any;
  is_error?: boolean;
  duration_ms: number;
}

export interface Run {
  id: string;
  workflow: string;
  trigger: string;
  model: string;
  lead_id?: string;
  status: "running" | "succeeded" | "stopped" | "failed";
  stop_reason?: string;
  final_text?: string;
  error?: string;
  steps: Step[];
  started_at: string;
  finished_at?: string;
}

export interface Settings {
  provider: "claude" | "gemini";
  anthropic_key: string;
  anthropic_model: string;
  gemini_key: string;
  gemini_model: string;
  dart_key: string;
  naver_id: string;
  naver_secret: string;
  naver_api: "hub" | "legacy";
  sdr_name: string; // 승인·통화 기록에 남는 이름
  sender_name: string;
  sender_contact: string;
  booking_url: string;
  call_delay_minutes: number;
  call_hours_start: number;
  call_hours_end: number;
  max_steps_research: number;
}

export const DEFAULT_SETTINGS: Settings = {
  provider: "claude",
  anthropic_key: "",
  anthropic_model: "claude-sonnet-5-5",
  gemini_key: "",
  gemini_model: "gemini-3.8-flash",
  dart_key: "",
  naver_id: "",
  naver_secret: "",
  naver_api: "hub",
  sdr_name: "",
  sender_name: "노바웍스",
  sender_contact: "",
  booking_url: "",
  call_delay_minutes: 60,
  call_hours_start: 9,
  call_hours_end: 18,
  max_steps_research: 14,
};
