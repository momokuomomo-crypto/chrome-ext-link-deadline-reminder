import { describe, expect, it } from "vitest";
import {
  datetimeLocalToEpoch,
  epochToDatetimeLocal,
  formatBadgeCount,
  fromNotificationId,
  getStatus,
  HISTORY_DISPLAY_LIMIT,
  isHttpUrl,
  sortByDueAtAscending,
  sortHistoryByAcknowledgedAtDescending,
  toNotificationId,
} from "../../src/shared/reminder";
import type { ReminderEntry } from "../../src/shared/types";

function makeEntry(overrides: Partial<ReminderEntry> = {}): ReminderEntry {
  return {
    id: "id-1",
    title: "タイトル",
    url: "https://example.com/",
    dueAt: 1000,
    createdAt: 500,
    notifiedAt: null,
    acknowledgedAt: null,
    ...overrides,
  };
}

describe("isHttpUrl", () => {
  it("http/httpsを許可する", () => {
    expect(isHttpUrl("https://example.com/")).toBe(true);
    expect(isHttpUrl("http://example.com/")).toBe(true);
  });

  it("chrome://等・不正な文字列を拒否する", () => {
    expect(isHttpUrl("chrome://extensions")).toBe(false);
    expect(isHttpUrl("not a url")).toBe(false);
    expect(isHttpUrl("")).toBe(false);
  });
});

describe("getStatus", () => {
  it("acknowledgedAtがあればacknowledged", () => {
    const entry = makeEntry({ dueAt: 100, acknowledgedAt: 200 });
    expect(getStatus(entry, 9999)).toBe("acknowledged");
  });

  it("期限を過ぎていてacknowledgedAtが無ければoverdue", () => {
    const entry = makeEntry({ dueAt: 100, acknowledgedAt: null });
    expect(getStatus(entry, 200)).toBe("overdue");
  });

  it("期限ちょうどはoverdue扱い", () => {
    const entry = makeEntry({ dueAt: 100, acknowledgedAt: null });
    expect(getStatus(entry, 100)).toBe("overdue");
  });

  it("期限前ならscheduled", () => {
    const entry = makeEntry({ dueAt: 200, acknowledgedAt: null });
    expect(getStatus(entry, 100)).toBe("scheduled");
  });
});

describe("formatBadgeCount", () => {
  it("0以下は空文字", () => {
    expect(formatBadgeCount(0)).toBe("");
    expect(formatBadgeCount(-1)).toBe("");
  });

  it("99以下はそのまま文字列化", () => {
    expect(formatBadgeCount(5)).toBe("5");
    expect(formatBadgeCount(99)).toBe("99");
  });

  it("100以上は99+", () => {
    expect(formatBadgeCount(100)).toBe("99+");
    expect(formatBadgeCount(500)).toBe("99+");
  });
});

describe("datetimeLocalToEpoch / epochToDatetimeLocal", () => {
  it("空文字はnullを返す", () => {
    expect(datetimeLocalToEpoch("")).toBeNull();
  });

  it("不正な日時文字列はnullを返す", () => {
    expect(datetimeLocalToEpoch("not-a-date")).toBeNull();
  });

  it("epochToDatetimeLocalの出力をdatetimeLocalToEpochで往復できる", () => {
    const original = new Date(2026, 6, 21, 9, 30, 0).getTime();
    const roundTrip = datetimeLocalToEpoch(epochToDatetimeLocal(original));
    expect(roundTrip).toBe(original);
  });
});

describe("通知ID変換", () => {
  it("toNotificationId/fromNotificationIdが往復する", () => {
    const id = "abc-123";
    expect(fromNotificationId(toNotificationId(id))).toBe(id);
  });

  it("プレフィックスが無い文字列はundefinedを返す", () => {
    expect(fromNotificationId("unrelated-id")).toBeUndefined();
  });
});

describe("並び替え", () => {
  it("sortByDueAtAscendingはdueAt昇順にする", () => {
    const entries = [makeEntry({ id: "a", dueAt: 300 }), makeEntry({ id: "b", dueAt: 100 })];
    expect(sortByDueAtAscending(entries).map((e) => e.id)).toEqual(["b", "a"]);
  });

  it("sortHistoryByAcknowledgedAtDescendingはacknowledgedAt降順にする", () => {
    const entries = [
      makeEntry({ id: "a", acknowledgedAt: 100 }),
      makeEntry({ id: "b", acknowledgedAt: 300 }),
    ];
    expect(sortHistoryByAcknowledgedAtDescending(entries).map((e) => e.id)).toEqual(["b", "a"]);
  });
});

describe("HISTORY_DISPLAY_LIMIT", () => {
  it("50件に設定されている", () => {
    expect(HISTORY_DISPLAY_LIMIT).toBe(50);
  });
});
