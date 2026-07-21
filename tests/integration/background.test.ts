import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import chrome from "sinon-chrome";
import { chromeExtra } from "../setup";
import type { Request, Response } from "../../src/shared/messages";
import { listEntries, registerReminder } from "../../src/shared/storage";
import { toNotificationId } from "../../src/shared/reminder";

async function loadBackgroundFresh(): Promise<void> {
  vi.resetModules();
  chrome.runtime.id = "test-extension-id";
  await import("../../src/background");
}

async function dispatch(request: Request): Promise<Response> {
  const listener = chrome.runtime.onMessage.addListener.lastCall.args[0] as (
    request: Request,
    sender: unknown,
    sendResponse: (response: Response) => void,
  ) => boolean;

  return new Promise<Response>((resolve) => {
    listener(request, {}, resolve);
  });
}

function triggerAlarm(name: string): Promise<void> {
  const listener = chrome.alarms.onAlarm.addListener.lastCall.args[0] as (alarm: {
    name: string;
  }) => void;
  listener({ name });
  return flushMicrotasks();
}

// vi.useFakeTimers()はsetTimeoutもフェイク化するため、実時間に依存する
// setTimeoutベースのマイクロタスクフラッシュは解決しない。フェイクタイマーを
// 明示的に進めてpending中のPromiseチェーンを解決させる。
async function flushMicrotasks(): Promise<void> {
  await vi.advanceTimersByTimeAsync(0);
}

const NOW = new Date("2026-07-21T00:00:00.000Z").getTime();

beforeEach(() => {
  chrome.alarms.get.resolves(undefined);
  chrome.alarms.create.resolves(undefined);
  chrome.notifications.create.resolves("");
  chrome.notifications.clear.resolves(true);
  chrome.tabs.create.resolves(undefined);
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("background: リスナー登録・alarm初期化", () => {
  it("インポート時点で同期的にリスナーを登録する", async () => {
    await loadBackgroundFresh();
    await flushMicrotasks();
    expect(chrome.alarms.onAlarm.addListener.called).toBe(true);
    expect(chrome.runtime.onInstalled.addListener.called).toBe(true);
    expect(chrome.runtime.onStartup.addListener.called).toBe(true);
    expect(chrome.notifications.onClicked.addListener.called).toBe(true);
    expect(chrome.runtime.onMessage.addListener.called).toBe(true);
  });

  it("モジュール読み込み時にpollアラームが無ければ作成する", async () => {
    chrome.alarms.get.resolves(undefined);
    await loadBackgroundFresh();
    await flushMicrotasks();
    expect(chrome.alarms.create.calledWith("deadline-reminder-poll", { periodInMinutes: 1 })).toBe(
      true,
    );
  });

  it("既にpollアラームがあれば再作成しない", async () => {
    chrome.alarms.get.resolves({ name: "deadline-reminder-poll" });
    await loadBackgroundFresh();
    await flushMicrotasks();
    expect(chrome.alarms.create.called).toBe(false);
  });
});

describe("background: pollDueReminders（alarm発火）", () => {
  it("期限到達・未通知のエントリを通知し、notifiedAtを記録する", async () => {
    await loadBackgroundFresh();
    await flushMicrotasks();
    await registerReminder({
      title: "テスト",
      url: "https://example.com/",
      dueAt: NOW + 1000,
      now: NOW,
    });
    vi.setSystemTime(NOW + 2000);

    await triggerAlarm("deadline-reminder-poll");

    expect(chrome.notifications.create.called).toBe(true);
    const [entry] = await listEntries();
    expect(entry?.notifiedAt).toBe(NOW + 2000);
  });

  it("notifiedAtは通知create()の成否に関わらず先に永続化される（二重通知防止）", async () => {
    chrome.notifications.create.rejects(new Error("notifications disabled"));
    await loadBackgroundFresh();
    await flushMicrotasks();
    await registerReminder({
      title: "テスト",
      url: "https://example.com/",
      dueAt: NOW + 1000,
      now: NOW,
    });
    vi.setSystemTime(NOW + 2000);

    await triggerAlarm("deadline-reminder-poll");

    const [entry] = await listEntries();
    expect(entry?.notifiedAt).toBe(NOW + 2000);
  });

  it("同じalarm処理を複数回実行しても再通知しない", async () => {
    await loadBackgroundFresh();
    await flushMicrotasks();
    await registerReminder({
      title: "テスト",
      url: "https://example.com/",
      dueAt: NOW + 1000,
      now: NOW,
    });
    vi.setSystemTime(NOW + 2000);

    await triggerAlarm("deadline-reminder-poll");
    await triggerAlarm("deadline-reminder-poll");

    expect(chrome.notifications.create.callCount).toBe(1);
  });

  it("無関係な名前のalarmでは何もしない", async () => {
    await loadBackgroundFresh();
    await flushMicrotasks();
    await triggerAlarm("some-other-alarm");
    expect(chrome.notifications.create.called).toBe(false);
  });

  it("未知のschemaVersionでclaimDueEntriesが例外を投げても、未処理rejectionにならず静かに諦める（監査で発見）", async () => {
    await chrome.storage.local.set({ reminders: { schemaVersion: 2, entries: {} } });
    await loadBackgroundFresh();
    await flushMicrotasks();

    await triggerAlarm("deadline-reminder-poll");

    expect(chrome.notifications.create.called).toBe(false);
  });

  it("alarm発火後にbadgeを未確認・期限切れ件数へ更新する", async () => {
    await loadBackgroundFresh();
    await flushMicrotasks();
    await registerReminder({
      title: "テスト",
      url: "https://example.com/",
      dueAt: NOW + 1000,
      now: NOW,
    });
    vi.setSystemTime(NOW + 2000);

    await triggerAlarm("deadline-reminder-poll");

    expect(chromeExtra.action.setBadgeText.lastCall.args[0]).toEqual({ text: "1" });
  });
});

describe("background: onStartup", () => {
  it("ブラウザ終了中に過ぎた期限も起動時に通知対象になる", async () => {
    await loadBackgroundFresh();
    await flushMicrotasks();
    await registerReminder({
      title: "テスト",
      url: "https://example.com/",
      dueAt: NOW + 1000,
      now: NOW,
    });
    vi.setSystemTime(NOW + 10 * 60 * 1000);

    const startupListener = chrome.runtime.onStartup.addListener.lastCall.args[0] as () => void;
    startupListener();
    await flushMicrotasks();

    expect(chrome.notifications.create.called).toBe(true);
  });
});

describe("background: 通知クリック", () => {
  it("通知クリックでタブを開き確認済みにする", async () => {
    await loadBackgroundFresh();
    await flushMicrotasks();
    const result = await registerReminder({
      title: "テスト",
      url: "https://example.com/",
      dueAt: NOW + 1000,
      now: NOW,
    });
    if (result.status !== "registered") throw new Error("setup failed");

    const clickListener = chrome.notifications.onClicked.addListener.lastCall.args[0] as (
      notificationId: string,
    ) => void;
    clickListener(toNotificationId(result.entry.id));
    await flushMicrotasks();

    expect(chrome.tabs.create.calledWith({ url: "https://example.com/" })).toBe(true);
    const [entry] = await listEntries();
    expect(entry?.acknowledgedAt).not.toBeNull();
    expect(chrome.notifications.clear.called).toBe(true);
  });

  it("プレフィックスの無い通知IDでは何もしない（clearも呼ばない）", async () => {
    await loadBackgroundFresh();
    await flushMicrotasks();

    const clickListener = chrome.notifications.onClicked.addListener.lastCall.args[0] as (
      notificationId: string,
    ) => void;
    clickListener("unrelated-notification");
    await flushMicrotasks();

    expect(chrome.tabs.create.called).toBe(false);
    expect(chrome.notifications.clear.called).toBe(false);
  });

  it("tabs.create()が失敗した場合は確認済みにせず、通知も残す（開き直せる余地を残す）", async () => {
    chrome.tabs.create.rejects(new Error("failed to open tab"));
    await loadBackgroundFresh();
    await flushMicrotasks();
    const result = await registerReminder({
      title: "テスト",
      url: "https://example.com/",
      dueAt: NOW + 1000,
      now: NOW,
    });
    if (result.status !== "registered") throw new Error("setup failed");

    const clickListener = chrome.notifications.onClicked.addListener.lastCall.args[0] as (
      notificationId: string,
    ) => void;
    clickListener(toNotificationId(result.entry.id));
    await flushMicrotasks();

    const [entry] = await listEntries();
    expect(entry?.acknowledgedAt).toBeNull();
    expect(chrome.notifications.clear.called).toBe(false);
  });
});

describe("background: メッセージ経由の操作", () => {
  it("REGISTERで登録できる", async () => {
    await loadBackgroundFresh();
    await flushMicrotasks();

    const response = await dispatch({
      type: "REGISTER",
      title: "t",
      url: "https://example.com/",
      dueAt: NOW + 1000,
    });

    expect(response).toEqual({
      type: "REGISTER_RESULT",
      status: "registered",
      entry: expect.objectContaining({ title: "t", url: "https://example.com/" }),
    });
  });

  it("ACKNOWLEDGEで確認済みにできる", async () => {
    await loadBackgroundFresh();
    await flushMicrotasks();
    const result = await registerReminder({
      title: "t",
      url: "https://example.com/",
      dueAt: NOW + 1000,
      now: NOW,
    });
    if (result.status !== "registered") throw new Error("setup failed");

    const response = await dispatch({ type: "ACKNOWLEDGE", id: result.entry.id });
    expect(response).toEqual({ type: "MUTATION_RESULT", ok: true });
  });

  it("DELETEで削除できる", async () => {
    await loadBackgroundFresh();
    await flushMicrotasks();
    const result = await registerReminder({
      title: "t",
      url: "https://example.com/",
      dueAt: NOW + 1000,
      now: NOW,
    });
    if (result.status !== "registered") throw new Error("setup failed");

    const response = await dispatch({ type: "DELETE", id: result.entry.id });
    expect(response).toEqual({ type: "MUTATION_RESULT", ok: true });
    expect(await listEntries()).toHaveLength(0);
  });

  it("DELETE_ACKNOWLEDGED_HISTORYで確認済みのみ削除する", async () => {
    await loadBackgroundFresh();
    await flushMicrotasks();
    const scheduled = await registerReminder({
      title: "s",
      url: "https://example.com/1",
      dueAt: NOW + 1000,
      now: NOW,
    });
    const acked = await registerReminder({
      title: "a",
      url: "https://example.com/2",
      dueAt: NOW + 1000,
      now: NOW,
    });
    if (scheduled.status !== "registered" || acked.status !== "registered") {
      throw new Error("setup failed");
    }
    await dispatch({ type: "ACKNOWLEDGE", id: acked.entry.id });

    await dispatch({ type: "DELETE_ACKNOWLEDGED_HISTORY" });

    const remaining = await listEntries();
    expect(remaining.map((e) => e.id)).toEqual([scheduled.entry.id]);
  });
});
