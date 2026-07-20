# ai-build-council 実行記録：リンク期限リマインダー

- run-id: `20260721-0310-link-deadline-reminder`
- 対象リポジトリ: https://github.com/momokuomomo-crypto/chrome-ext-link-deadline-reminder
- commit: `47e527a`（初期実装、master push済み）
- 稟議書出典: [ai-council-output 稟議書_Chrome拡張機能アイデア.md](https://github.com/momokuomomo-crypto/ai-council-output/blob/master/chrome-extension-ideas/稟議書_Chrome拡張機能アイデア.md) A-2

## 概要

ページを登録し指定日時にローカル通知するChrome拡張機能（Manifest V3）。
個別alarmではなく1分間隔の単一定期alarmで`chrome.storage.local`全体を
ポーリングする方式。ブラウザ終了中に過ぎた期限はonStartupで再評価。
期限切れエントリは自動削除せず確認済みフラグで履歴管理。popupのみのUI
（別ページなし、activeTabのみで完結、tabs権限不使用）。

## 実施ステージ

Stage0（Intake）→ Stage1（Codex CLI独立設計）→ Stage2（Claude査読・凍結、
条件付き承認・3件のblocker/major修正）→ Stage3（議長Fable本体による実装）→
Stage4（Test Gate A：49テスト・typecheck・lint・build 全通過）→
Stage5（固定diffの独立実装レビュー：Codex CLI＋Claude Agentサブエージェント、
両者独立に並行ポーリングの二重通知blockerを発見）→ Stage6（指摘対応・
Test Gate B：58テスト・typecheck・lint・build 全通過）→ Stage7（commit・push）。

## Stage2で発見・修正した主な指摘

- **[blocker]** 通知生成→notifiedAt永続化の順序で二重通知が起こり得る
  （`notifications.create()`は同一IDでもエラーにならず再表示され得るため）。
  → 「notifiedAtを先に永続化してからcreate()を試みる」順序に変更。
- **[major]** popup（フォアグラウンド）とSW（alarm/onStartup）間の
  storage競合。→ popupは直接storageへ書き込まず、変更操作はすべて
  chrome.runtime.sendMessage()でbackgroundへ依頼し、background側の
  直列化キュー経由でのみ書き込む設計に変更。
- **[major]** 確認済み履歴の無制限蓄積とpopup表示サイズの制約。
  → 履歴表示を直近50件に制限し、全件削除ボタンを追加。

## Stage5で発見・修正した主な指摘

- **[blocker]** 並行するポーリング呼び出し（トップレベル起動・onStartup・
  onAlarmが同時に走るケース）間で、同じリマインダーが二重通知される。
  読み取りと書き込みが別のキュー操作に分かれていたのが原因。
  両レビュワー（Codex CLI・Claude Agent）が独立に発見。
  → `claimDueEntries()`として「読み取り→notifiedAt永続化」を単一の
  キュー操作に統合。
- **[major]** 通知クリック時、確認済み化がtabs.create()より先に行われ、
  タブを開けなくても導線を失う。→ 「開くのに成功してから確認済みにする」
  順序に統一（background・popup双方）。
- **[major]** badge更新が直列化されず古い値が最後に残り得る。
  → badge更新もstorageの直列化キューに乗せた。
- **[major]** popupの一覧表示がbackground側の書き込みに追従せず陳腐化する。
  → `chrome.storage.onChanged`を購読し自動再描画するよう変更。
- **[major]** 個別削除に確認ダイアログが無い（履歴全削除とだけ非対称）。
  → 個別削除にも確認ダイアログを追加。
- **[major]** popup.tsに対するテストが一切ない。
  → tests/integration/popup.test.ts（9テスト）を新設。

詳細な指摘一覧・対応内容は
[.ai-build-council/runs/20260721-0310-link-deadline-reminder/decisions/](../../.ai-build-council/runs/20260721-0310-link-deadline-reminder/decisions/)
（ローカルのみ、.gitignore対象のためリポジトリには含まれない）を参照。

## 未解決・今後の検討事項

- 本物のService Worker強制終了・実プロセスのrespawnはユニットテストで
  再現できない。並行呼び出しの競合はPromise.allでの論理的再現に留まる。
- Chrome Web Store公開に向けたストア掲載文言・プライバシーポリシー・
  スクリーンショット等は未着手。
