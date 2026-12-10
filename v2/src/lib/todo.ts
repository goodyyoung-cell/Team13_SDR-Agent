// 할 일 수: 승인 대기 메일 + 전화할 시간이 된 콜 과제. 백그라운드(배지·알림)와 화면이 함께 쓴다.
import { db } from "./store";
import type { CallTask, Message } from "./types";

export async function todoCounts(now = new Date()) {
  const [pending, calls] = await Promise.all([
    db.list<Message>("message", (m) => m.status === "pending_approval"),
    db.list<CallTask>("call", (c) => c.status === "scheduled"),
  ]);
  const due = calls.filter((c) => new Date(c.due_at) <= now);
  return { pending: pending.length, due: due.length, dueCalls: due };
}
