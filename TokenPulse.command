#!/usr/bin/env bash
set -euo pipefail

PROJECT_DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$PROJECT_DIR"

# Ensure common macOS Node.js install locations are in PATH when double-clicked from Finder
export PATH="/opt/homebrew/bin:/usr/local/bin:$HOME/.volta/bin:$HOME/.local/share/mise/shims:$HOME/.asdf/shims:$PATH"
if ! command -v node >/dev/null 2>&1 && [ -d "$HOME/.nvm/versions/node" ]; then
  latest_nvm="$(ls -1d "$HOME/.nvm/versions/node"/v* 2>/dev/null | sort -V | tail -n 1 || true)"
  if [ -n "$latest_nvm" ] && [ -x "$latest_nvm/bin/node" ]; then
    export PATH="$latest_nvm/bin:$PATH"
  fi
fi

PORT="${PORT:-4848}"

echo "========================================"
echo "  Starting TokenPulse..."
echo "========================================"

if ! ./start.sh; then
  echo ""
  echo "[TokenPulse] 起動に失敗しました。上記のエラーを確認してください。"
  read -r -p "Enterキーで閉じます..." _
  exit 1
fi

URL="http://127.0.0.1:${PORT}"
echo ""
echo "[TokenPulse] 起動しました: ${URL}"
if command -v open >/dev/null 2>&1; then
  open "$URL"
fi

echo "このウィンドウは閉じて大丈夫です（バックグラウンドで動作し続けます）。"
