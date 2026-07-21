import { beforeEach, describe, expect, it, vi } from "vitest";
import chrome from "sinon-chrome";
import { registerReminder } from "../../src/shared/storage";

// 固定の過去日時をハードコードすると、実行時の現在時刻がその値を追い越した
// 時点でテストが壊れる（実際に本セッション中に発生した：popup.ts側は
// Date.now()で判定するため、NOWが過去になると「予定」のはずのエントリが
// 「期限超過」に分類されてしまう）。実行時点のDate.now()を使うことで、
// このテストファイルが未来永劫壊れないようにする。
const NOW = Date.now();

function mountPopupDom(): void {
  document.body.innerHTML = `
    <ul id="overdue-list"></ul>
    <p id="overdue-empty" hidden></p>
    <p id="tab-blocked-message" hidden></p>
    <form id="register-form">
      <p id="tab-title"></p>
      <p id="tab-url"></p>
      <input type="datetime-local" id="due-input" />
      <button type="submit" id="register-button">register</button>
      <p id="form-error" hidden></p>
      <p id="form-success" hidden></p>
    </form>
    <ul id="scheduled-list"></ul>
    <p id="scheduled-empty" hidden></p>
    <ul id="history-list"></ul>
    <p id="history-empty" hidden></p>
    <button id="delete-history-button">delete history</button>
  `;
}

async function loadPopupFresh(): Promise<void> {
  vi.resetModules();
  mountPopupDom();
  await import("../../src/popup/popup");
  await flushMicrotasks();
}

// queueMicrotaskは1ティック分しか待たないため、複数のawaitが連なる
// refresh()の完了を待つには実タイマーの0msウェイトを使う。
function flushMicrotasks(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

beforeEach(() => {
  chrome.runtime.sendMessage.resolves({ type: "MUTATION_RESULT", ok: true });
  chrome.tabs.create.resolves(undefined);
});

describe("popup: activeTabのURL種別による表示切り替え", () => {
  it("http/httpsのタブなら登録フォームを表示し、タイトル・URLを反映する", async () => {
    chrome.tabs.query.resolves([
      { id: 1, title: "サンプルページ", url: "https://example.com/article" },
    ]);

    await loadPopupFresh();

    const form = document.getElementById("register-form") as HTMLFormElement;
    const blockedMessage = document.getElementById("tab-blocked-message") as HTMLElement;
    expect(form.hidden).toBe(false);
    expect(blockedMessage.hidden).toBe(true);
    expect(document.getElementById("tab-title")?.textContent).toBe("サンプルページ");
    expect(document.getElementById("tab-url")?.textContent).toBe("https://example.com/article");
  });

  it("chrome://等のタブなら登録フォームを隠しブロックメッセージを表示する", async () => {
    chrome.tabs.query.resolves([{ id: 1, title: "拡張機能", url: "chrome://extensions" }]);

    await loadPopupFresh();

    const form = document.getElementById("register-form") as HTMLFormElement;
    const blockedMessage = document.getElementById("tab-blocked-message") as HTMLElement;
    expect(form.hidden).toBe(true);
    expect(blockedMessage.hidden).toBe(false);
  });
});

describe("popup: 登録フォームの送信", () => {
  it("期限日時が空だとエラーメッセージを表示し送信しない", async () => {
    chrome.tabs.query.resolves([{ id: 1, title: "t", url: "https://example.com/" }]);
    await loadPopupFresh();

    const form = document.getElementById("register-form") as HTMLFormElement;
    (document.getElementById("due-input") as HTMLInputElement).value = "";
    form.dispatchEvent(new Event("submit", { cancelable: true }));
    await flushMicrotasks();

    const errorEl = document.getElementById("form-error") as HTMLElement;
    expect(errorEl.hidden).toBe(false);
    expect(chrome.runtime.sendMessage.called).toBe(false);
  });

  it("登録に成功すると成功メッセージを表示する", async () => {
    chrome.tabs.query.resolves([{ id: 1, title: "t", url: "https://example.com/" }]);
    chrome.runtime.sendMessage.resolves({
      type: "REGISTER_RESULT",
      status: "registered",
      entry: {
        id: "x",
        title: "t",
        url: "https://example.com/",
        dueAt: NOW + 1000,
        createdAt: NOW,
        notifiedAt: null,
        acknowledgedAt: null,
      },
    });
    await loadPopupFresh();

    const form = document.getElementById("register-form") as HTMLFormElement;
    (document.getElementById("due-input") as HTMLInputElement).value = "2099-01-01T00:00";
    form.dispatchEvent(new Event("submit", { cancelable: true }));
    await flushMicrotasks();

    const successEl = document.getElementById("form-success") as HTMLElement;
    expect(successEl.hidden).toBe(false);
  });

  it("登録が invalid を返すと理由に応じたエラーメッセージを表示する", async () => {
    chrome.tabs.query.resolves([{ id: 1, title: "t", url: "https://example.com/" }]);
    chrome.runtime.sendMessage.resolves({
      type: "REGISTER_RESULT",
      status: "invalid",
      reason: "past-date",
    });
    await loadPopupFresh();

    const form = document.getElementById("register-form") as HTMLFormElement;
    (document.getElementById("due-input") as HTMLInputElement).value = "2099-01-01T00:00";
    form.dispatchEvent(new Event("submit", { cancelable: true }));
    await flushMicrotasks();

    const errorEl = document.getElementById("form-error") as HTMLElement;
    expect(errorEl.hidden).toBe(false);
    expect(errorEl.textContent).toContain("現在より後");
  });
});

describe("popup: 個別削除の確認ダイアログ", () => {
  it("確認をキャンセルすると削除リクエストを送らない", async () => {
    chrome.tabs.query.resolves([{ id: 1, title: "t", url: "https://example.com/" }]);
    await registerReminder({
      title: "削除対象",
      url: "https://example.com/target",
      dueAt: NOW + 60_000,
      now: NOW,
    });
    const confirmSpy = vi.spyOn(window, "confirm").mockReturnValue(false);

    await loadPopupFresh();

    const deleteButton = document
      .getElementById("scheduled-list")
      ?.querySelector("button:last-child") as HTMLButtonElement | null;
    expect(deleteButton).not.toBeNull();
    deleteButton?.click();
    await flushMicrotasks();

    expect(confirmSpy).toHaveBeenCalled();
    expect(chrome.runtime.sendMessage.calledWithMatch({ type: "DELETE" })).toBe(false);
    confirmSpy.mockRestore();
  });

  it("確認を承認すると削除リクエストを送る", async () => {
    chrome.tabs.query.resolves([{ id: 1, title: "t", url: "https://example.com/" }]);
    await registerReminder({
      title: "削除対象",
      url: "https://example.com/target",
      dueAt: NOW + 60_000,
      now: NOW,
    });
    const confirmSpy = vi.spyOn(window, "confirm").mockReturnValue(true);

    await loadPopupFresh();

    const deleteButton = document
      .getElementById("scheduled-list")
      ?.querySelector("button:last-child") as HTMLButtonElement | null;
    deleteButton?.click();
    await flushMicrotasks();

    expect(chrome.runtime.sendMessage.calledWithMatch({ type: "DELETE" })).toBe(true);
    confirmSpy.mockRestore();
  });
});

describe("popup: storage.onChangedによる自動再描画", () => {
  it("reminders以外のキー変更では再描画しない（sendMessageの再読込呼び出しが増えない）", async () => {
    chrome.tabs.query.resolves([{ id: 1, title: "t", url: "https://example.com/" }]);
    await loadPopupFresh();

    const listener = chrome.storage.onChanged.addListener.lastCall.args[0] as (
      changes: Record<string, unknown>,
      areaName: string,
    ) => void;

    const scheduledListBefore = document.getElementById("scheduled-list")?.innerHTML;
    listener({ unrelatedKey: {} }, "local");
    await flushMicrotasks();

    expect(document.getElementById("scheduled-list")?.innerHTML).toBe(scheduledListBefore);
  });

  it("remindersキーの変更でrefreshが走り一覧が更新される", async () => {
    chrome.tabs.query.resolves([{ id: 1, title: "t", url: "https://example.com/" }]);
    await loadPopupFresh();

    await registerReminder({
      title: "後から追加",
      url: "https://example.com/late",
      dueAt: NOW + 60_000,
      now: NOW,
    });

    const listener = chrome.storage.onChanged.addListener.lastCall.args[0] as (
      changes: Record<string, unknown>,
      areaName: string,
    ) => void;
    listener({ reminders: {} }, "local");
    await flushMicrotasks();

    expect(document.getElementById("scheduled-list")?.textContent).toContain("後から追加");
  });
});
