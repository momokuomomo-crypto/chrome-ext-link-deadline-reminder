import {
  acknowledgeReminder,
  claimDueEntries,
  countUnacknowledgedOverdue,
  deleteAcknowledgedHistory,
  deleteReminder,
  enqueueTask,
  loadStorage,
  registerReminder,
} from "./shared/storage";
import { formatBadgeCount, fromNotificationId, isHttpUrl, toNotificationId } from "./shared/reminder";
import type { Request, Response } from "./shared/messages";

const POLL_ALARM_NAME = "deadline-reminder-poll";

async function ensurePollAlarm(): Promise<void> {
  const alarm = await chrome.alarms.get(POLL_ALARM_NAME);
  if (!alarm) {
    // periodInMinutes: 1は本拡張機能が選んだポーリング間隔であり、
    // 「指定時刻ちょうど」の即時性は保証されない。通知は期限から
    // 最大で約1分弱のタイムラグを許容する設計とする
    // （Chrome 120以降は0.5分まで短縮できるが、旧バージョンとの
    // 互換性を優先し1分を採用する）。
    await chrome.alarms.create(POLL_ALARM_NAME, { periodInMinutes: 1 });
  }
}

// badge更新もstorageの直列化キューに乗せる。複数のポーリング・メッセージ
// 処理が並行しても、badgeへの反映順序が書き込み順序と一致するようにする
// （Stage5実装レビューでのmajor指摘に対応：voidで投げっぱなしにすると
// 古い計算結果が後から上書きして最終表示が古いままになり得た）。
function updateBadge(): Promise<void> {
  return enqueueTask(async () => {
    const count = await countUnacknowledgedOverdue(Date.now());
    await chrome.action.setBadgeText({ text: formatBadgeCount(count) });
  });
}

// alarmポーリング・onStartupの両方から呼ばれる共通処理。
// claimDueEntries()が「読み取り→notifiedAt永続化」を単一のキュー操作として
// 原子的に行うため、並行呼び出しがあっても同じエントリを二重にclaimしない
// （Stage5実装レビューでのblocker指摘に対応）。
async function pollDueReminders(): Promise<void> {
  const now = Date.now();
  let claimedEntries;
  try {
    claimedEntries = await claimDueEntries(now);
  } catch (error) {
    // schemaVersion不整合等でloadStorage()が例外を投げた場合、ここで
    // 静かに諦める（badge・通知は今回スキップされるが、popupの一覧・
    // countUnacknowledgedOverdue()も同じ理由で失敗するため、データを
    // 誤って上書きするより安全側に倒す）。
    console.error("pollDueReminders failed", error);
    return;
  }
  for (const entry of claimedEntries) {
    try {
      await chrome.notifications.create(toNotificationId(entry.id), {
        type: "basic",
        iconUrl: chrome.runtime.getURL("icons/icon-128.png"),
        title: "期限になりました",
        message: entry.title || entry.url,
      });
    } catch (error) {
      console.error("notifications.create failed", error);
    }
  }
  await updateBadge();
}

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === POLL_ALARM_NAME) {
    void pollDueReminders();
  }
});

chrome.runtime.onInstalled.addListener(() => {
  void ensurePollAlarm();
});

chrome.runtime.onStartup.addListener(() => {
  void ensurePollAlarm();
  void pollDueReminders();
});

// タブを開くのに成功してから確認済みにする（先に確認済みにすると、
// tabs.create()が失敗した場合でも履歴へ移動してしまい、利用者が
// 再度開き直す導線を失う。Stage5実装レビューでのmajor指摘に対応）。
// 自分の発行した通知（reminder:プレフィックス）以外はclearしない。
async function handleNotificationClick(notificationId: string): Promise<void> {
  const id = fromNotificationId(notificationId);
  if (id === undefined) return;

  let storage;
  try {
    storage = await loadStorage();
  } catch (error) {
    console.error("loadStorage failed (unsupported schema?)", error);
    return;
  }
  const entry = storage.entries[id];
  if (!entry) {
    chrome.notifications.clear(notificationId);
    return;
  }

  try {
    if (isHttpUrl(entry.url)) {
      await chrome.tabs.create({ url: entry.url });
    }
    await acknowledgeReminder(id, Date.now());
    chrome.notifications.clear(notificationId);
  } catch (error) {
    console.error("failed to open reminder link", error);
  }
  await updateBadge();
}

chrome.notifications.onClicked.addListener((notificationId) => {
  void handleNotificationClick(notificationId);
});

async function handleRequest(request: Request): Promise<Response> {
  switch (request.type) {
    case "REGISTER": {
      const result = await registerReminder({
        title: request.title,
        url: request.url,
        dueAt: request.dueAt,
        now: Date.now(),
      });
      await updateBadge();
      return { type: "REGISTER_RESULT", ...result };
    }
    case "ACKNOWLEDGE": {
      const result = await acknowledgeReminder(request.id, Date.now());
      await updateBadge();
      return result.ok
        ? { type: "MUTATION_RESULT", ok: true }
        : { type: "MUTATION_RESULT", ok: false, error: "not-found" };
    }
    case "DELETE": {
      const result = await deleteReminder(request.id);
      await updateBadge();
      return result.ok
        ? { type: "MUTATION_RESULT", ok: true }
        : { type: "MUTATION_RESULT", ok: false, error: "not-found" };
    }
    case "DELETE_ACKNOWLEDGED_HISTORY": {
      await deleteAcknowledgedHistory();
      await updateBadge();
      return { type: "MUTATION_RESULT", ok: true };
    }
    default:
      return { type: "MUTATION_RESULT", ok: false, error: "unknown-request" };
  }
}

chrome.runtime.onMessage.addListener((request: Request, _sender, sendResponse) => {
  handleRequest(request)
    .then(sendResponse)
    .catch((error: unknown) => {
      console.error("handleRequest failed", error);
      sendResponse({ type: "MUTATION_RESULT", ok: false, error: "unknown" } satisfies Response);
    });
  return true;
});

// Service Workerが起動するたびに実行する（コールドスタート／再起動の両方を
// カバーするため、onStartup/onInstalledだけでなくトップレベルでも呼ぶ）。
void ensurePollAlarm();
void pollDueReminders();
