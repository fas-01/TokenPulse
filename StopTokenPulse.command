#!/usr/bin/env bash
set -euo pipefail

PROJECT_DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$PROJECT_DIR"

stop_pid_file() {
  local pid_file="$1"
  local expected="$2"
  local label="$3"

  if [ ! -f "$pid_file" ]; then
    echo "[TokenPulse] ${label}: 起動していません。"
    return 0
  fi

  local pid
  pid="$(tr -d '[:space:]' < "$pid_file" 2>/dev/null || true)"
  case "$pid" in
    ''|*[!0-9]*)
      rm -f "$pid_file"
      echo "[TokenPulse] ${label}: PIDファイルをクリーンアップしました。"
      return 0
      ;;
  esac

  if ! kill -0 "$pid" 2>/dev/null; then
    rm -f "$pid_file"
    echo "[TokenPulse] ${label}: すでに停止しています。"
    return 0
  fi

  local cmd
  cmd="$(ps -p "$pid" -o command= 2>/dev/null || true)"
  case "$cmd" in
    *"$expected"*)
      kill -TERM "$pid" 2>/dev/null || true
      for _ in $(seq 1 20); do
        if ! kill -0 "$pid" 2>/dev/null; then
          break
        fi
        sleep 0.1
      done
      if kill -0 "$pid" 2>/dev/null; then
        kill -KILL "$pid" 2>/dev/null || true
      fi
      rm -f "$pid_file"
      echo "[TokenPulse] ${label}: 停止しました (PID ${pid})。"
      ;;
    *)
      echo "[TokenPulse] ${label}: 別プロセスのためスキップしました (PID ${pid})。"
      rm -f "$pid_file"
      ;;
  esac
}

echo "========================================"
echo "  Stopping TokenPulse..."
echo "========================================"

stop_pid_file "data/server.pid" "tokenpulse-server" "サーバー"
stop_pid_file "data/menubar.pid" "TokenPulseMenuBar" "メニューバー"

echo ""
echo "[TokenPulse] 停止処理が完了しました。このウィンドウは閉じて大丈夫です。"
