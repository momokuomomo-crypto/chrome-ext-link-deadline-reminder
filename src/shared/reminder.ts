import type { ReminderEntry } from "./types";

export function isHttpUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

export type ReminderStatus = "scheduled" | "overdue" | "acknowledged";

export function getStatus(entry: ReminderEntry, now: number): ReminderStatus {
  if (entry.acknowledgedAt !== null) return "acknowledged";
  if (entry.dueAt <= now) return "overdue";
  return "scheduled";
}

export function formatBadgeCount(count: number): string {
  if (count <= 0) return "";
  if (count > 99) return "99+";
  return String(count);
}

// datetime-local入力値（ローカルタイムゾーン、秒無し）をepoch millisecondsへ
// 変換する。不正な入力にはnullを返す。
export function datetimeLocalToEpoch(value: string): number | null {
  if (!value) return null;
  const time = new Date(value).getTime();
  return Number.isNaN(time) ? null : time;
}

// popupの<input type="datetime-local">の初期値表示用（ローカルタイムゾーン）。
export function epochToDatetimeLocal(epochMs: number): string {
  const d = new Date(epochMs);
  const pad = (n: number): string => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export const NOTIFICATION_ID_PREFIX = "reminder:";

export function toNotificationId(id: string): string {
  return `${NOTIFICATION_ID_PREFIX}${id}`;
}

export function fromNotificationId(notificationId: string): string | undefined {
  return notificationId.startsWith(NOTIFICATION_ID_PREFIX)
    ? notificationId.slice(NOTIFICATION_ID_PREFIX.length)
    : undefined;
}

export const HISTORY_DISPLAY_LIMIT = 50;

export function sortByDueAtAscending(entries: ReminderEntry[]): ReminderEntry[] {
  return [...entries].sort((a, b) => a.dueAt - b.dueAt);
}

export function sortHistoryByAcknowledgedAtDescending(entries: ReminderEntry[]): ReminderEntry[] {
  return [...entries].sort((a, b) => (b.acknowledgedAt ?? 0) - (a.acknowledgedAt ?? 0));
}
