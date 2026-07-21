# リンク期限リマインダー

ページを登録し、指定日時にローカル通知でお知らせするChrome拡張機能
（Manifest V3）。

[ai-council v2](https://github.com/momokuomomo-crypto/ai-council_v2)の
会合で検討・承認された
[稟議書](https://github.com/momokuomomo-crypto/ai-council-output/blob/master/chrome-extension-ideas/稟議書_Chrome拡張機能アイデア.md)
をもとに、
[ai-build-council](https://github.com/momokuomomo-crypto/ai-build-council)
のワークフローで設計・実装した。

## 主な機能

- 現在開いているページをタイトル・URL付きで登録し、任意の日時をリマインド
  期限として設定する
- 期限になると`chrome.alarms`＋`chrome.notifications`でローカル通知を表示
- 登録済みリマインダーの一覧・削除をポップアップから操作
- `chrome.storage`にリマインダーを永続化し、Service Worker再起動後も
  スケジュールを復元する

## セットアップ

```bash
npm install
npm run build
```

`chrome://extensions` でデベロッパーモードを有効にし、
「パッケージ化されていない拡張機能を読み込む」で`dist/`を選択する。

## 開発

```bash
npm run dev         # 開発用ビルド（watch）
npm run typecheck
npm run lint
npm run test         # 単体・統合テスト（Vitest, sinon-chrome）
npm run build        # 本番ビルド
```

## ディレクトリ構成

```
src/
  background.ts       # Service Worker（alarms管理・通知発火・メッセージ処理）
  popup/               # ツールバーpopup UI
  shared/
    reminder.ts        # リマインダーの状態遷移・期限判定ロジック
    storage.ts          # chrome.storage永続化
    types.ts            # 型定義
tests/
  unit/                 # 純粋関数の単体テスト（Vitest）
  integration/           # background.tsの統合テスト（sinon-chrome）
```

## 収益化方法

無料10件まで。Pro版で無制限・繰り返し通知を提供する。

## 将来の拡張案

- Googleカレンダー連携
- タグ機能

出典：[稟議書_Chrome拡張機能アイデア.md（項目2）](https://github.com/momokuomomo-crypto/ai-council-output/blob/master/chrome-extension-ideas/稟議書_Chrome拡張機能アイデア.md)

## 開発の経緯

[ai-build-council](https://github.com/momokuomomo-crypto/ai-build-council)
のゲート付きワークフロー（独立設計→設計査読→実装→テスト→固定diffの
独立実装レビュー→修正→記録）で設計・実装した。
