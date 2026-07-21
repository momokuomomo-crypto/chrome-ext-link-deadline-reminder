import type { ReminderEntry, ReminderStorage } from "./types";
import { isHttpUrl } from "./reminder";

const STORAGE_KEY = "reminders";
export const SOFT_LIMIT_BYTES = 4 * 1024 * 1024;

function defaultStorage(): ReminderStorage {
  return { schemaVersion: 1, entries: {} };
}

function isValidEntry(id: string, value: unknown): value is ReminderEntry {
  if (typeof value !== "object" || value === null) return false;
  const entry = value as Partial<ReminderEntry>;
  return (
    entry.id === id &&
    typeof entry.title === "string" &&
    typeof entry.url === "string" &&
    typeof entry.dueAt === "number" &&
    typeof entry.createdAt === "number" &&
    (entry.notifiedAt === null || typeof entry.notifiedAt === "number") &&
    (entry.acknowledgedAt === null || typeof entry.acknowledgedAt === "number")
  );
}

export class UnsupportedSchemaError extends Error {
  constructor(actual: unknown) {
    super(`未対応のschemaVersionです: ${String(actual)}`);
    this.name = "UnsupportedSchemaError";
  }
}

// 破損・旧バージョンのデータで通知処理や並び替えが例外化しないよう、
// 各エントリの型を検証し、不正なものは破棄する（Stage5実装レビューでの
// minor指摘に対応）。
//
// ただし、この検証はschemaVersion 1の形状を前提にしている。将来
// schemaVersionを上げた際にstored.schemaVersionを無視して常に1として
// 扱うと、旧形状のエントリが新しい必須フィールドの検証に全件失敗し、
// 無警告で全データが破棄される（監査で発見：saveStorage()を呼ぶ全ての
// 書き込み系関数が、この関数の戻り値をそのまま「現在の全データ」として
// 上書き保存するため、silent-emptyは実質的な全データ消失になる）。
// 何が期待される形状か判断できない未知のschemaVersionでは、空として
// 扱わず例外を投げて停止する。
export async function loadStorage(): Promise<ReminderStorage> {
  const result = await chrome.storage.local.get(STORAGE_KEY);
  const stored = result[STORAGE_KEY] as ReminderStorage | undefined;
  if (!stored) return defaultStorage();
  if (stored.schemaVersion !== 1) {
    throw new UnsupportedSchemaError(stored.schemaVersion);
  }
  if (typeof stored.entries !== "object" || stored.entries === null) {
    return defaultStorage();
  }
  const entries: Record<string, ReminderEntry> = {};
  for (const [id, value] of Object.entries(stored.entries)) {
    if (isValidEntry(id, value)) entries[id] = value;
  }
  return { schemaVersion: 1, entries };
}

async function saveStorage(storage: ReminderStorage): Promise<void> {
  await chrome.storage.local.set({ [STORAGE_KEY]: storage });
}

export async function listEntries(): Promise<ReminderEntry[]> {
  const storage = await loadStorage();
  return Object.values(storage.entries);
}

export async function getBytesInUse(): Promise<number> {
  return chrome.storage.local.getBytesInUse(null);
}

// 直列化キュー：popup（フォアグラウンド）からの変更依頼、alarmポーリング、
// badge更新をすべてこのキューへ通す（Stage2設計査読でのmajor指摘に対応。
// popupは直接storageへ書き込まず、メッセージ経由でのみ変更を依頼する）。
// badge更新もこのキューに乗せることで、複数のポーリング・メッセージ処理が
// 並行しても最終的なbadge表示が更新順どおりになる（Stage5実装レビューでの
// major指摘に対応）。
let writeQueue: Promise<unknown> = Promise.resolve();
function enqueueWrite<T>(task: () => Promise<T>): Promise<T> {
  const result = writeQueue.then(task, task);
  writeQueue = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
}

// background.ts側からbadge更新等、storageの書き込みと順序を揃えたい
// 処理を同じキューに乗せるための公開関数。
export function enqueueTask<T>(task: () => Promise<T>): Promise<T> {
  return enqueueWrite(task);
}

export type RegisterResult =
  | { status: "registered"; entry: ReminderEntry }
  | { status: "invalid"; reason: "invalid-url" | "invalid-date" | "past-date" | "quota-exceeded" };

export function registerReminder(params: {
  title: string;
  url: string;
  dueAt: number;
  now: number;
}): Promise<RegisterResult> {
  return enqueueWrite(async () => {
    if (!isHttpUrl(params.url)) return { status: "invalid", reason: "invalid-url" };
    if (!Number.isFinite(params.dueAt)) return { status: "invalid", reason: "invalid-date" };
    if (params.dueAt <= params.now) return { status: "invalid", reason: "past-date" };

    const bytesInUse = await getBytesInUse();
    if (bytesInUse >= SOFT_LIMIT_BYTES) return { status: "invalid", reason: "quota-exceeded" };

    const entry: ReminderEntry = {
      id: crypto.randomUUID(),
      title: params.title,
      url: params.url,
      dueAt: params.dueAt,
      createdAt: params.now,
      notifiedAt: null,
      acknowledgedAt: null,
    };
    const storage = await loadStorage();
    storage.entries[entry.id] = entry;
    await saveStorage(storage);
    return { status: "registered", entry };
  });
}

// alarmポーリング・onStartup・トップレベル起動が並行して呼ばれても、
// 「読み取り（未通知の期限切れを探す）」と「書き込み（notifiedAtを立てる）」
// を単一のキュー操作として原子的に行う（Stage5実装レビューでのblocker指摘に
// 対応：読み取りと書き込みを別のenqueueWrite呼び出しに分けていると、
// 複数の呼び出しが同じ「未通知」状態を読んでしまい二重通知が起こり得た）。
// 呼び出し側は、この関数が返した（＝実際にclaimできた）エントリだけを
// 通知対象とする。
//
// 「notifications.create()の成否に関わらず先にnotifiedAtを永続化してから
// 通知を試みる」という順序は維持する（Stage2査読でのblocker指摘に対応：
// create()は同一notificationIdでもエラーにならず再表示され得るため、
// 「create成功後に永続化」の順序だと書き込み前の中断で二重通知が起こる。
// 逆にこの順序では、永続化後にcreate()が失敗しても二重通知にはならず、
// 代わりに通知を1回取りこぼす可能性があるのみで、popupの期限切れ一覧・
// badgeというフォールバック導線で利用者は気づける）。
export function claimDueEntries(now: number): Promise<ReminderEntry[]> {
  return enqueueWrite(async () => {
    const storage = await loadStorage();
    const due = Object.values(storage.entries).filter(
      (entry) => entry.dueAt <= now && entry.notifiedAt === null,
    );
    if (due.length === 0) return [];

    const claimed: ReminderEntry[] = [];
    for (const entry of due) {
      const updated: ReminderEntry = { ...entry, notifiedAt: now };
      storage.entries[entry.id] = updated;
      claimed.push(updated);
    }
    await saveStorage(storage);
    return claimed;
  });
}

export function acknowledgeReminder(id: string, acknowledgedAt: number): Promise<{ ok: boolean }> {
  return enqueueWrite(async () => {
    const storage = await loadStorage();
    const entry = storage.entries[id];
    if (!entry) return { ok: false };
    storage.entries[id] = { ...entry, acknowledgedAt };
    await saveStorage(storage);
    return { ok: true };
  });
}

export function deleteReminder(id: string): Promise<{ ok: boolean }> {
  return enqueueWrite(async () => {
    const storage = await loadStorage();
    if (!(id in storage.entries)) return { ok: false };
    delete storage.entries[id];
    await saveStorage(storage);
    return { ok: true };
  });
}

export function deleteAcknowledgedHistory(): Promise<void> {
  return enqueueWrite(async () => {
    const storage = await loadStorage();
    for (const [id, entry] of Object.entries(storage.entries)) {
      if (entry.acknowledgedAt !== null) delete storage.entries[id];
    }
    await saveStorage(storage);
  });
}

export async function countUnacknowledgedOverdue(now: number): Promise<number> {
  const storage = await loadStorage();
  return Object.values(storage.entries).filter(
    (entry) => entry.dueAt <= now && entry.acknowledgedAt === null,
  ).length;
}
