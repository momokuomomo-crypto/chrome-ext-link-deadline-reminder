import { listEntries } from "../shared/storage";
import {
  datetimeLocalToEpoch,
  epochToDatetimeLocal,
  getStatus,
  HISTORY_DISPLAY_LIMIT,
  isHttpUrl,
  sortByDueAtAscending,
  sortHistoryByAcknowledgedAtDescending,
} from "../shared/reminder";
import type { Request, Response } from "../shared/messages";
import type { ReminderEntry } from "../shared/types";

const overdueListEl = document.getElementById("overdue-list") as HTMLUListElement;
const overdueEmptyEl = document.getElementById("overdue-empty") as HTMLElement;
const scheduledListEl = document.getElementById("scheduled-list") as HTMLUListElement;
const scheduledEmptyEl = document.getElementById("scheduled-empty") as HTMLElement;
const historyListEl = document.getElementById("history-list") as HTMLUListElement;
const historyEmptyEl = document.getElementById("history-empty") as HTMLElement;
const deleteHistoryButton = document.getElementById("delete-history-button") as HTMLButtonElement;

const registerForm = document.getElementById("register-form") as HTMLFormElement;
const tabBlockedMessageEl = document.getElementById("tab-blocked-message") as HTMLElement;
const tabTitleEl = document.getElementById("tab-title") as HTMLElement;
const tabUrlEl = document.getElementById("tab-url") as HTMLElement;
const dueInput = document.getElementById("due-input") as HTMLInputElement;
const registerButton = document.getElementById("register-button") as HTMLButtonElement;
const formErrorEl = document.getElementById("form-error") as HTMLElement;
const formSuccessEl = document.getElementById("form-success") as HTMLElement;

let currentTab: { title: string; url: string } | undefined;

async function sendRequestSafely(request: Request): Promise<Response> {
  try {
    return (await chrome.runtime.sendMessage(request)) as Response;
  } catch {
    return { type: "MUTATION_RESULT", ok: false, error: "message-failed" };
  }
}

function showFormError(message: string): void {
  formErrorEl.textContent = message;
  formErrorEl.hidden = false;
  formSuccessEl.hidden = true;
}

function showFormSuccess(message: string): void {
  formSuccessEl.textContent = message;
  formSuccessEl.hidden = false;
  formErrorEl.hidden = true;
}

function clearFormMessages(): void {
  formErrorEl.hidden = true;
  formSuccessEl.hidden = true;
}

async function initCurrentTab(): Promise<void> {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab || tab.url === undefined || !isHttpUrl(tab.url)) {
    registerForm.hidden = true;
    tabBlockedMessageEl.hidden = false;
    return;
  }
  currentTab = { title: tab.title ?? "", url: tab.url };
  tabTitleEl.textContent = currentTab.title || "(タイトルなし)";
  tabUrlEl.textContent = currentTab.url;
  dueInput.value = epochToDatetimeLocal(Date.now() + 24 * 60 * 60 * 1000);
}

function formatDueAt(dueAt: number): string {
  return new Date(dueAt).toLocaleString();
}

function renderEntryRow(
  entry: ReminderEntry,
  status: "overdue" | "scheduled" | "acknowledged",
): HTMLLIElement {
  const li = document.createElement("li");

  const titleEl = document.createElement("div");
  titleEl.className = "entry-title";
  titleEl.textContent = entry.title || entry.url;
  li.appendChild(titleEl);

  const dueEl = document.createElement("div");
  dueEl.className = "entry-due";
  dueEl.textContent = `期限: ${formatDueAt(entry.dueAt)}`;
  li.appendChild(dueEl);

  const actionsEl = document.createElement("div");
  actionsEl.className = "entry-actions";

  if (status === "overdue") {
    const openButton = document.createElement("button");
    openButton.textContent = "開く";
    openButton.addEventListener("click", () => {
      void handleOpenAndAcknowledge(entry);
    });
    actionsEl.appendChild(openButton);

    const ackButton = document.createElement("button");
    ackButton.textContent = "確認済みにする";
    ackButton.addEventListener("click", () => {
      void handleAcknowledge(entry.id);
    });
    actionsEl.appendChild(ackButton);
  }

  const deleteButton = document.createElement("button");
  deleteButton.textContent = "削除";
  deleteButton.addEventListener("click", () => {
    void handleDelete(entry.id);
  });
  actionsEl.appendChild(deleteButton);

  li.appendChild(actionsEl);
  return li;
}

function renderList(
  listEl: HTMLUListElement,
  emptyEl: HTMLElement,
  entries: ReminderEntry[],
  status: "overdue" | "scheduled" | "acknowledged",
): void {
  listEl.innerHTML = "";
  emptyEl.hidden = entries.length > 0;
  for (const entry of entries) {
    listEl.appendChild(renderEntryRow(entry, status));
  }
}

async function refresh(): Promise<void> {
  const now = Date.now();
  let entries: ReminderEntry[];
  try {
    entries = await listEntries();
  } catch (error) {
    // schemaVersion不整合等でlistEntries()が例外を投げた場合、無言で
    // 一覧が空表示のまま固まらないよう、ユーザーに見える形でエラーを
    // 表示する（監査で発見：この種のtry/catch欠如がある姉妹拡張機能
    // chrome-ext-bookmark-inboxで指摘されたのと同種の問題）。
    console.error("listEntries failed", error);
    showFormError("一覧の取得に失敗しました。拡張機能を再読み込みしてください。");
    return;
  }

  const overdue = sortByDueAtAscending(
    entries.filter((entry) => getStatus(entry, now) === "overdue"),
  );
  const scheduled = sortByDueAtAscending(
    entries.filter((entry) => getStatus(entry, now) === "scheduled"),
  );
  const history = sortHistoryByAcknowledgedAtDescending(
    entries.filter((entry) => getStatus(entry, now) === "acknowledged"),
  ).slice(0, HISTORY_DISPLAY_LIMIT);

  renderList(overdueListEl, overdueEmptyEl, overdue, "overdue");
  renderList(scheduledListEl, scheduledEmptyEl, scheduled, "scheduled");
  renderList(historyListEl, historyEmptyEl, history, "acknowledged");
}

async function handleAcknowledge(id: string): Promise<void> {
  const response = await sendRequestSafely({ type: "ACKNOWLEDGE", id });
  if (response.type !== "MUTATION_RESULT" || !response.ok) {
    showFormError("確認済み処理に失敗しました。");
    return;
  }
  await refresh();
}

// タブを開くのに成功してから確認済みにする（先に確認済みにすると、
// tabs.create()が失敗した場合でも履歴へ移動してしまい、利用者が
// 再度開き直す導線を失う。Stage5実装レビューでのmajor指摘に対応）。
async function handleOpenAndAcknowledge(entry: ReminderEntry): Promise<void> {
  try {
    await chrome.tabs.create({ url: entry.url });
  } catch {
    showFormError("ページを開けませんでした。");
    return;
  }
  await handleAcknowledge(entry.id);
}

// 履歴の全件削除と同様、個別削除も確認ダイアログを経てから実行する
// （取り消し不能な削除操作であり、履歴全削除だけ確認がある非対称さは
// 誤操作リスクを高める。Stage5実装レビューでのmajor指摘に対応）。
async function handleDelete(id: string): Promise<void> {
  const confirmed = window.confirm("このリマインダーを削除します。よろしいですか？");
  if (!confirmed) return;

  const response = await sendRequestSafely({ type: "DELETE", id });
  if (response.type !== "MUTATION_RESULT" || !response.ok) {
    showFormError("削除に失敗しました。");
    return;
  }
  await refresh();
}

deleteHistoryButton.addEventListener("click", () => {
  void (async () => {
    const confirmed = window.confirm("確認済み履歴をすべて削除します。よろしいですか？");
    if (!confirmed) return;
    const response = await sendRequestSafely({ type: "DELETE_ACKNOWLEDGED_HISTORY" });
    if (response.type !== "MUTATION_RESULT" || !response.ok) {
      showFormError("履歴の削除に失敗しました。");
      return;
    }
    await refresh();
  })();
});

registerForm.addEventListener("submit", (event) => {
  event.preventDefault();
  void (async () => {
    clearFormMessages();
    if (!currentTab) return;

    const dueAt = datetimeLocalToEpoch(dueInput.value);
    if (dueAt === null) {
      showFormError("期限日時を正しく入力してください。");
      return;
    }

    registerButton.disabled = true;
    try {
      const response = await sendRequestSafely({
        type: "REGISTER",
        title: currentTab.title,
        url: currentTab.url,
        dueAt,
      });

      if (response.type !== "REGISTER_RESULT") {
        showFormError("登録に失敗しました。");
        return;
      }
      if (response.status === "invalid") {
        const messages: Record<typeof response.reason, string> = {
          "invalid-url": "このページのURLは登録できません。",
          "invalid-date": "期限日時を正しく入力してください。",
          "past-date": "期限日時は現在より後の日時を指定してください。",
          "quota-exceeded": "保存容量の上限に達しています。履歴を削除してからお試しください。",
        };
        showFormError(messages[response.reason]);
        return;
      }

      showFormSuccess("リマインダーを登録しました。");
      await refresh();
    } finally {
      registerButton.disabled = false;
    }
  })();
});

// popupは一覧の読み取りをbackgroundのキューを介さず直接storageから行うため、
// popup表示中にalarmポーリング等でbackground側の書き込みが進むと、開いた
// 時点のスナップショットのまま更新されないことがある（Stage5実装レビューでの
// major指摘に対応）。storage.onChangedを購読し、変更を検知したら再描画する。
chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName === "local" && "reminders" in changes) {
    void refresh();
  }
});

void (async () => {
  await initCurrentTab();
  await refresh();
})();
