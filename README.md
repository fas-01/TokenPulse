# TokenPulse — AI Usage Hub

T3 Code・Claude Code・OpenAI Codex・Antigravity・Gemini CLI・OpenCode などのローカルログを横断収集し、**無期限のSQLiteアーカイブ**に蓄積して可視化するローカル完結型のダッシュボード＆macOSメニューバーアプリです。

## アーキテクチャ

- **Pure C デーモン (`bin/tokenpulse-server`)**: 超低メモリ常駐のHTTPサーバー（`native/tokenpulse_daemon.c`）。
- **エフェメラルワーカー (`bin/tokenpulse-worker`)**: リクエスト単位で起動しSQLiteを読み書きする短命プロセス（`native/tokenpulse_server.c`）。
- **差分スキャナー (`src/scanner.js`)**: ローカルログを差分収集し `data/usage.sqlite` に重複排除で保存。
- **ライブクォータ取得 (`src/live_quotas.js`)**: 各プロバイダーの利用上限・残量を取得。
- **Objective-C ネイティブ macOS メニューバー (`menubar/TokenPulseMenuBar`)**: 非同期通信・超軽量動作のメニューバーアプリ。

## 主な機能

- **4タブ構成のダッシュボードUI**: `Token` / `Cost` / `Limit` / `Analytics`
  - **Token / Cost**: 時系列の積み上げ棒グラフ、期間・粒度切替、ツール別・モデル別集計
  - **Limit**: 5時間窓・日次・週次・月次の利用枠＆予算プログレスバー（USD / JPY切替対応）
  - **Analytics**: アクティビティヒートマップや詳細内訳・CSVエクスポート
- **無期限ローカル保存（SQLite）**: `data/usage.sqlite` に永続蓄積し、各ツールのログ保持期間に依存しない長期集計を実現。
- **Tailscale / スマホ対応**: デフォルトは安全なローカル限定（`127.0.0.1:4848`）。`HOST=0.0.0.0`（または `--lan`）指定で Tailscale IP・MagicDNS・LAN URL を自動検出（PWA対応）。
- **macOSメニューバーアプリ**: 本日のコスト、5時間窓・日次・週次・月次残量、ダッシュボード起動、スマホ用URLコピー、手動スキャンを手元から操作。

## 使い方

### 1. 一発起動（ビルド + サーバー + macOSメニューバー）
```bash
./start.sh
```

### 2. 個別コマンド
```bash
# Cサーバー＆macOSメニューバーをビルド
npm run build

# LAN / Tailscale 経由でスマホ等からアクセスできるように起動（Bearerトークン併用推奨）
HOST=0.0.0.0 AI_USAGE_TOKEN=your-secret-token ./start.sh

# Cサーバーのみ起動（デフォルトは 127.0.0.1 限定、--lan で 0.0.0.0 公開）
npm start
./bin/tokenpulse-server --lan

# Node.jsフォールバックサーバーを起動
npm run start:node

# 手動スキャンのみ実行
npm run scan

# macOSメニューバーアプリを起動
npm run menubar
```

## 環境変数

- `PORT`: 待ち受けポート（デフォルト: `4848`）
- `HOST`: バインドアドレス（デフォルト: `127.0.0.1`。LAN / Tailscale 公開時は `0.0.0.0` を指定し、`AI_USAGE_TOKEN` の併用を推奨）
- `AI_USAGE_TOKEN`: BearerトークンによるAPI簡易認証
- `AI_USAGE_DB`: SQLiteデータベースファイルのパス
- `NODE_BIN`: スキャナー実行に使う `node` バイナリのパス
- `CODEX_HOME`: OpenAI Codex ログディレクトリ
- `PI_HOME`: Pi ログディレクトリ
- `DSH_HOME`: DSH ログディレクトリ
- `HERMES_HOME`: Hermes ログディレクトリ
- `ANTIGRAVITY_HOME`: Antigravity ログディレクトリ
- `NO_MENUBAR=1`: `./start.sh` 実行時にmacOSメニューバーアプリを起動しない

## ライセンス

MIT License — 詳細は [LICENSE](./LICENSE) を参照してください。
