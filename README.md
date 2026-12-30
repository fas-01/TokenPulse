# TokenPulse

**複数の AI コーディングツールのトークン消費量・コスト・利用上限（クォータ）を、ひとつの画面でまとめて可視化するローカル完結型ダッシュボード & macOS メニューバーアプリです。**

- **完全ローカル・無期限保存**: 各ツールのログを差分収集し、ローカルの SQLite（`data/usage.sqlite`）に重複排除して永続アーカイブ。ツール側のログ保持期限が切れても長期集計が残ります。
- **`npm install` 不要のゼロ依存構成**: Node.js 標準モジュール（`node:sqlite`）＋ Pure C HTTP サーバー ＋ Objective-C メニューバーだけで動作する超軽量設計です。
- **セキュアなデフォルト**: 初期状態では `127.0.0.1:4848`（この PC のみ）で待ち受けます。必要なときだけ Tailscale / LAN 公開に切り替えられます。

---

## 目次

- [主な機能](#主な機能)
- [対応ツール・プロバイダー](#対応ツールプロバイダー)
- [動作環境](#動作環境)
- [クイックスタート](#クイックスタート)
- [スマホ・Tailscale からアクセスする](#スマホtailscale-からアクセスする)
- [よく使うコマンド](#よく使うコマンド)
- [環境変数](#環境変数)
- [仕組み（アーキテクチャ）](#仕組みアーキテクチャ)
- [プライバシーとデータ保存](#プライバシーとデータ保存)
- [ライセンス](#ライセンス)

---

## 主な機能

### Web ダッシュボード（4タブ構成）
- **Token**: 時系列の消費トークン推移（Overlay / Stacked / Bars 切替）、入力・キャッシュ・出力の内訳、ツール別・モデル別ランキング
- **Cost**: USD / JPY 切替対応のコスト推移、キャッシュ節約額、日次ペース予測、期間（24H / 7D / 30D / 90D / 1Y / ALL / カスタム）および粒度（時間 / 日 / 週 / 月）フィルター
- **Limit**: 5時間窓・日次・週次・月次の利用枠＆予算プログレスバー、各プロバイダーのリアルタイム残量・API 残高モニター
- **Analytics**: アクティビティヒートマップ、詳細内訳テーブル、CSV エクスポート
- ダーク / ライトテーマ、日本語 / 英語 UI、PWA（スマホのホーム画面追加）に対応

### macOS メニューバーアプリ
- 本日のコストと 5時間窓 / 日次 / 週次 / 月次の消化率をメニューバーから常時確認
- ダッシュボードを開く / URL コピー / 今すぐスキャンをワンクリックで実行

---

## 対応ツール・プロバイダー

ローカルのログファイルを自動検出して集計します（設定画面から任意のカスタムパスを追加することも可能です）。

| カテゴリ | 主な対応ツール |
|---|---|
| **AI コーディング CLI / エージェント** | Claude Code, OpenAI Codex CLI, Gemini CLI, OpenCode, Antigravity, T3 Code, Hermes Agent, DeepSeek Harness (`dsh`), Pi Agent, Grok CLI, Block Goose, Aider, Sourcegraph Amp, AWS Kiro, Amazon Q CLI, Qwen Code CLI, Kimi CLI, Mistral Vibe, OpenHands, SWE-agent, GitHub Copilot CLI など |
| **エディタ拡張 / IDE** | Cline, Roo Code, Kilo Code, Continue.dev, GitHub Copilot Chat, Sourcegraph Cody, Augment Code, Blackbox AI など（Cursor / Windsurf / Zed / Warp / JetBrains AI 等の検出にも対応） |
| **ライブ残量・API クレジット監視** | Claude Code, Codex, Antigravity, GitHub Copilot, Gemini CLI, DeepSeek Harness, Kimi Code, Grok CLI / API 残高: OpenRouter, DeepSeek API, Moonshot (Kimi), SiliconFlow, OpenAI Org (Admin) |

---

## 動作環境

> **外部 npm パッケージは一切不要です（`npm install` は不要）。**

| OS | 対応状況 | 必要なもの |
|---|---|---|
| **macOS**（Apple Silicon / Intel） | **フル対応**（C サーバー + メニューバー + 全スキャナ） | Node.js `>= 22.5.0`、Xcode Command Line Tools（`xcode-select --install`）、Python 3（任意：CLI の対話ログイン / Claude `/usage` 取得用） |
| **Linux / WSL2** | **Node.js サーバーで動作**（`npm run start:node`） | Node.js `>= 22.5.0`（CLI 系ツールの集計に対応。メニューバーは macOS 専用） |
| **Windows（ネイティブ）** | 非対応 | WSL2 上での利用を推奨 |

- `.jsonl.zst` 圧縮ログを読み込む場合は `zlib.zstdDecompressSync` 対応の Node.js（22.15+ / 23.8+）を推奨します（未対応バージョンでもスキップするだけで動作に支障はありません）。

---

## クイックスタート

### 1. リポジトリを取得
```bash
git clone <このリポジトリのURL>
cd TokenPulse
```

### 2. 起動（初回は自動でネイティブバイナリをビルドします）
macOS では **`TokenPulse.command`** をダブルクリックするだけで起動＋ブラウザ表示できます（停止は **`StopTokenPulse.command`** をダブルクリック）。

ターミナルから起動する場合：
```bash
./start.sh
```
macOS の場合は C サーバーとメニューバーアプリがバックグラウンドで起動します。
メニューバーを使わずにサーバーだけ起動したい場合は `NO_MENUBAR=1 ./start.sh` を実行してください。

### 3. ブラウザで開く
```text
http://127.0.0.1:4848
```

### 停止するとき
```bash
# 起動中のサーバーとメニューバーを停止
[ -f data/server.pid ] && kill "$(cat data/server.pid)" && rm -f data/server.pid
[ -f data/menubar.pid ] && kill "$(cat data/menubar.pid)" && rm -f data/menubar.pid
```

---

## スマホ・Tailscale からアクセスする

安全のため、デフォルトでは **`127.0.0.1`（この PC のみ）** で待ち受けます。
同じ Wi-Fi や Tailscale 経由でスマホ・別端末から見たい場合は、`HOST=0.0.0.0` と簡易認証トークン（`AI_USAGE_TOKEN`）を指定して起動してください。

```bash
HOST=0.0.0.0 AI_USAGE_TOKEN=your-secret-token ./start.sh
```

起動ログ（`data/server.log`）に Tailscale MagicDNS / Tailscale IP / LAN URL が自動で表示されます。

---

## よく使うコマンド

```bash
# 一発起動（ビルド + C サーバー + macOS メニューバー）
./start.sh

# メニューバーなしで起動
NO_MENUBAR=1 ./start.sh

# ネイティブバイナリのみビルド（C サーバー & macOS メニューバー）
npm run build

# C サーバーをフォアグラウンド起動（デフォルト: 127.0.0.1）
npm start

# C サーバーを LAN / Tailscale 向けに公開起動
./bin/tokenpulse-server --lan

# Node.js フォールバックサーバーを起動（Linux / WSL2 やデバッグ向け）
npm run start:node

# ログの差分スキャンのみ手動実行
npm run scan

# macOS メニューバーアプリ単体起動
npm run menubar
```

---

## 環境変数

| 変数名 | デフォルト | 説明 |
|---|---|---|
| `PORT` | `4848` | 待ち受けポート番号 |
| `HOST` | `127.0.0.1` | バインドアドレス（LAN / Tailscale 公開時は `0.0.0.0` を指定） |
| `AI_USAGE_TOKEN` | *(空)* | 設定すると API アクセスに `Authorization: Bearer <token>` 認証を必須化 |
| `AI_USAGE_DB` | `./data/usage.sqlite` | SQLite データベースファイルの保存先 |
| `NODE_BIN` | `PATH` 上の `node` | スキャナー実行に使う Node.js バイナリのパス |
| `NO_MENUBAR` | `0` | `1` にすると `./start.sh` で macOS メニューバーを起動しない |
| `CODEX_HOME` | `~/.codex` | OpenAI Codex のログディレクトリ上書き |
| `PI_HOME` | `~/.pi` | Pi Agent のログディレクトリ上書き |
| `DSH_HOME` | `~/.dsh` | DeepSeek Harness のログディレクトリ上書き |
| `HERMES_HOME` | `~/.hermes` | Hermes Agent のログディレクトリ上書き |
| `ANTIGRAVITY_HOME` | `~/.gemini/antigravity` | Antigravity のログディレクトリ上書き |

---

## 仕組み（アーキテクチャ）

```text
ローカル各AIツールのログ ──▶ src/scanner.js（差分スキャン & 重複排除）
                                   │
                                   ▼
                           data/usage.sqlite
                                   │
          ┌────────────────────────┴────────────────────────┐
          ▼                                                 ▼
 bin/tokenpulse-server（Pure C 常駐デーモン）      menubar/TokenPulseMenuBar
   └─ リクエスト毎に bin/tokenpulse-worker を起動     （Objective-C ネイティブ常駐）
          │
          ▼
 Web ダッシュボード（public/index.html + app.js）
```

- **Pure C デーモン (`native/tokenpulse_daemon.c`)**: ソケット待受と定期スキャン管理のみを担当し、常駐メモリを極限まで低く抑えます。
- **エフェメラルワーカー (`native/tokenpulse_server.c`)**: HTTP リクエスト単位で起動して SQLite を読み書きし、処理後に即終了します。
- **差分スキャナー & 料金計算 (`src/scanner.js`, `src/pricing.js`)**: ファイルサイズ・更新時刻で変更分のみを取り込み、主要モデルの料金テーブル（またはローカルの `model-rates.json`）でコストを算出します。

---

## プライバシーとデータ保存

- 集計データ・設定・API キーはすべてローカルの `data/` 配下に保存されます（`.gitignore` で Git 追跡対象から除外済み）。
- 外部への通信は、ユーザーが明示的に設定した API クレジット残高照会や、インストール済み CLI の利用上限チェックのみを行います。

---

## ライセンス

MIT License — 詳細は [LICENSE](./LICENSE) を参照してください。
