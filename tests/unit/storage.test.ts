import { describe, expect, it } from "vitest";
import {
  acknowledgeReminder,
  claimDueEntries,
  countUnacknowledgedOverdue,
  deleteAcknowledgedHistory,
  deleteReminder,
  listEntries,
  loadStorage,
  registerReminder,
  SOFT_LIMIT_BYTES,
  UnsupportedSchemaError,
} from "../../src/shared/storage";

const NOW = new Date("2026-07-21T00:00:00.000Z").getTime();
const FUTURE = NOW + 60 * 60 * 1000;
const PAST = NOW - 60 * 60 * 1000;

describe("registerReminder", () => {
  it("有効な入力なら登録できる", async () => {
    const result = await registerReminder({
      title: "t",
      url: "https://example.com/",
      dueAt: FUTURE,
      now: NOW,
    });
    expect(result.status).toBe("registered");
    expect(await listEntries()).toHaveLength(1);
  });

  it("http/https以外のURLは拒否する", async () => {
    const result = await registerReminder({
      title: "t",
      url: "chrome://extensions",
      dueAt: FUTURE,
      now: NOW,
    });
    expect(result).toEqual({ status: "invalid", reason: "invalid-url" });
    expect(await listEntries()).toHaveLength(0);
  });

  it("過去日時は拒否する", async () => {
    const result = await registerReminder({
      title: "t",
      url: "https://example.com/",
      dueAt: PAST,
      now: NOW,
    });
    expect(result).toEqual({ status: "invalid", reason: "past-date" });
  });

  it("現在時刻ちょうどは過去日時として拒否する", async () => {
    const result = await registerReminder({
      title: "t",
      url: "https://example.com/",
      dueAt: NOW,
      now: NOW,
    });
    expect(result).toEqual({ status: "invalid", reason: "past-date" });
  });

  it("同一URLを複数回登録できる（自動統合しない）", async () => {
    await registerReminder({ title: "t1", url: "https://example.com/", dueAt: FUTURE, now: NOW });
    await registerReminder({
      title: "t2",
      url: "https://example.com/",
      dueAt: FUTURE + 1000,
      now: NOW,
    });
    expect(await listEntries()).toHaveLength(2);
  });

  it("storage使用量が上限を超える場合は登録を拒否する", async () => {
    await chrome.storage.local.set({
      reminders: {
        schemaVersion: 1,
        entries: { padding: { id: "padding", title: "x".repeat(SOFT_LIMIT_BYTES), url: "", dueAt: 0, createdAt: 0, notifiedAt: null, acknowledgedAt: null } },
      },
    });
    const result = await registerReminder({
      title: "t",
      url: "https://example.com/",
      dueAt: FUTURE,
      now: NOW,
    });
    expect(result).toEqual({ status: "invalid", reason: "quota-exceeded" });
  });
});

describe("claimDueEntries", () => {
  it("notifiedAtを設定し、claimしたエントリを返す", async () => {
    const result = await registerReminder({
      title: "t",
      url: "https://example.com/",
      dueAt: NOW + 1000,
      now: NOW,
    });
    if (result.status !== "registered") throw new Error("setup failed");

    const claimed = await claimDueEntries(NOW + 2000);

    expect(claimed.map((e) => e.id)).toEqual([result.entry.id]);
    const [entry] = await listEntries();
    expect(entry?.notifiedAt).toBe(NOW + 2000);
  });

  it("何も無ければ空配列を返す", async () => {
    await expect(claimDueEntries(NOW)).resolves.toEqual([]);
  });

  it("並行して2回呼び出しても、どちらか一方だけがclaimする（二重通知防止）", async () => {
    const result = await registerReminder({
      title: "t",
      url: "https://example.com/",
      dueAt: NOW + 1000,
      now: NOW,
    });
    if (result.status !== "registered") throw new Error("setup failed");

    // claimDueEntriesは内部で直列化キューを経由するため、Promise.allで
    // ほぼ同時に呼び出しても「読み取り→notifiedAt永続化」が原子的に行われ、
    // 2回目の呼び出しは既にnotifiedAt済みのエントリを対象外とする。
    const [first, second] = await Promise.all([
      claimDueEntries(NOW + 2000),
      claimDueEntries(NOW + 2000),
    ]);

    const totalClaimed = first.length + second.length;
    expect(totalClaimed).toBe(1);
  });
});

describe("acknowledgeReminder / deleteReminder", () => {
  it("確認済みにできる", async () => {
    const result = await registerReminder({
      title: "t",
      url: "https://example.com/",
      dueAt: FUTURE,
      now: NOW,
    });
    if (result.status !== "registered") throw new Error("setup failed");

    const ack = await acknowledgeReminder(result.entry.id, FUTURE + 1000);
    expect(ack.ok).toBe(true);

    const [entry] = await listEntries();
    expect(entry?.acknowledgedAt).toBe(FUTURE + 1000);
  });

  it("存在しないIDの確認済み化はok:falseを返す", async () => {
    const ack = await acknowledgeReminder("nonexistent", NOW);
    expect(ack.ok).toBe(false);
  });

  it("削除できる", async () => {
    const result = await registerReminder({
      title: "t",
      url: "https://example.com/",
      dueAt: FUTURE,
      now: NOW,
    });
    if (result.status !== "registered") throw new Error("setup failed");

    const del = await deleteReminder(result.entry.id);
    expect(del.ok).toBe(true);
    expect(await listEntries()).toHaveLength(0);
  });

  it("存在しないIDの削除はok:falseを返す", async () => {
    const del = await deleteReminder("nonexistent");
    expect(del.ok).toBe(false);
  });
});

describe("deleteAcknowledgedHistory", () => {
  it("確認済みのエントリだけを削除する", async () => {
    const scheduled = await registerReminder({
      title: "scheduled",
      url: "https://example.com/1",
      dueAt: FUTURE,
      now: NOW,
    });
    const toAcknowledge = await registerReminder({
      title: "done",
      url: "https://example.com/2",
      dueAt: FUTURE,
      now: NOW,
    });
    if (scheduled.status !== "registered" || toAcknowledge.status !== "registered") {
      throw new Error("setup failed");
    }
    await acknowledgeReminder(toAcknowledge.entry.id, FUTURE + 1000);

    await deleteAcknowledgedHistory();

    const remaining = await listEntries();
    expect(remaining.map((e) => e.id)).toEqual([scheduled.entry.id]);
  });
});

describe("countUnacknowledgedOverdue", () => {
  it("期限切れかつ未確認の件数を数える", async () => {
    const overdueUnacked = await registerReminder({
      title: "a",
      url: "https://example.com/1",
      dueAt: NOW + 1000,
      now: NOW,
    });
    const overdueAcked = await registerReminder({
      title: "b",
      url: "https://example.com/2",
      dueAt: NOW + 1000,
      now: NOW,
    });
    const notDue = await registerReminder({
      title: "c",
      url: "https://example.com/3",
      dueAt: NOW + 60_000,
      now: NOW,
    });
    if (
      overdueUnacked.status !== "registered" ||
      overdueAcked.status !== "registered" ||
      notDue.status !== "registered"
    ) {
      throw new Error("setup failed");
    }
    await acknowledgeReminder(overdueAcked.entry.id, NOW + 2000);

    const count = await countUnacknowledgedOverdue(NOW + 2000);
    expect(count).toBe(1);
  });
});

describe("loadStorage：破損データの補正", () => {
  it("キーとentry.idが一致しない、または必須フィールドを欠くレコードを破棄する", async () => {
    const valid = await registerReminder({
      title: "valid",
      url: "https://example.com/",
      dueAt: FUTURE,
      now: NOW,
    });
    if (valid.status !== "registered") throw new Error("setup failed");

    const raw = await chrome.storage.local.get("reminders");
    const stored = raw.reminders as { entries: Record<string, unknown> };
    stored.entries["mismatched-key"] = { ...valid.entry, id: "different-id" };
    stored.entries["missing-fields"] = { id: "missing-fields", title: "x" };
    await chrome.storage.local.set({ reminders: stored });

    const storage = await loadStorage();
    expect(Object.keys(storage.entries)).toEqual([valid.entry.id]);
  });

  it("未知のschemaVersionの場合、空として黙って扱わず例外を投げる（監査で発見：将来schemaVersionを上げた際、既存の全データが無警告で消失するのを防ぐ）", async () => {
    await chrome.storage.local.set({
      reminders: { schemaVersion: 2, entries: { x: { id: "x" } } },
    });

    await expect(loadStorage()).rejects.toThrow(UnsupportedSchemaError);
  });
});
