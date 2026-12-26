#!/usr/bin/env bash
set -euo pipefail

PROJECT_DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$PROJECT_DIR"

PORT="${PORT:-4848}"
HOST="${HOST:-127.0.0.1}"
AI_USAGE_TOKEN="${AI_USAGE_TOKEN:-}"
NODE_BIN="${NODE_BIN:-$(command -v node || true)}"

if [ -z "$NODE_BIN" ] || [ ! -x "$NODE_BIN" ]; then
  echo "[TokenPulse] ERROR: node executable not found. Set NODE_BIN or install Node.js." >&2
  exit 1
fi

mkdir -p data

stop_pid_file() {
  local pid_file="$1"
  local expected="$2"
  if [ ! -f "$pid_file" ]; then
    return 0
  fi

  local pid
  pid="$(tr -d '[:space:]' < "$pid_file" 2>/dev/null || true)"
  case "$pid" in
    ''|*[!0-9]*)
      rm -f "$pid_file"
      return 0
      ;;
  esac

  if ! kill -0 "$pid" 2>/dev/null; then
    rm -f "$pid_file"
    return 0
  fi

  local cmd
  cmd="$(ps -p "$pid" -o command= 2>/dev/null || true)"
  case "$cmd" in
    *"$expected"*)
      kill -TERM "$pid" 2>/dev/null || true
      local i
      for i in $(seq 1 20); do
        if ! kill -0 "$pid" 2>/dev/null; then
          break
        fi
        sleep 0.1
      done
      if kill -0 "$pid" 2>/dev/null; then
        kill -KILL "$pid" 2>/dev/null || true
      fi
      ;;
    *)
      echo "[TokenPulse] Skipping PID ${pid} from ${pid_file}: unexpected command '${cmd}'." >&2
      ;;
  esac
  rm -f "$pid_file"
}

# Build pure-C daemon & worker if missing or source updated
if [ ! -x "./bin/tokenpulse-server" ] || [ ! -x "./bin/tokenpulse-worker" ] || [ "native/tokenpulse_daemon.c" -nt "./bin/tokenpulse-server" ] || [ "native/tokenpulse_server.c" -nt "./bin/tokenpulse-worker" ]; then
  echo "[TokenPulse] Building ultra-low-memory C daemon & worker..."
  npm run server:build
fi

# Build Objective-C menu bar (macOS only) if missing or source updated
if [ "$(uname -s)" = "Darwin" ] && { [ ! -x "./menubar/TokenPulseMenuBar" ] || [ "menubar/TokenPulseMenuBar.m" -nt "./menubar/TokenPulseMenuBar" ]; }; then
  echo "[TokenPulse] Building Objective-C menu bar app..."
  npm run menubar:build
fi

# Stop previous instances tracked by PID files
stop_pid_file "data/server.pid" "tokenpulse-server"
stop_pid_file "data/menubar.pid" "TokenPulseMenuBar"

echo "[TokenPulse] Starting C-native server on ${HOST}:${PORT}..."
MallocSpaceEfficient=1 MallocNanoZone=0 PORT="${PORT}" HOST="${HOST}" AI_USAGE_TOKEN="${AI_USAGE_TOKEN}" NODE_BIN="${NODE_BIN}" nohup ./bin/tokenpulse-server > data/server.log 2>&1 &
echo "$!" > data/server.pid

HEALTH_HOST="127.0.0.1"
if [ "$HOST" != "0.0.0.0" ] && [ "$HOST" != "127.0.0.1" ]; then
  HEALTH_HOST="$HOST"
fi

healthy=0
for _ in $(seq 1 75); do
  if [ -n "$AI_USAGE_TOKEN" ]; then
    if curl -sf -H "Authorization: Bearer ${AI_USAGE_TOKEN}" "http://${HEALTH_HOST}:${PORT}/api/health" >/dev/null 2>&1; then
      healthy=1
      break
    fi
  else
    if curl -sf "http://${HEALTH_HOST}:${PORT}/api/health" >/dev/null 2>&1; then
      healthy=1
      break
    fi
  fi
  sleep 0.2
done

if [ "$healthy" -ne 1 ]; then
  echo "[TokenPulse] WARNING: Health check timed out after 15s on http://${HEALTH_HOST}:${PORT}/api/health." >&2
fi

if [ "$(uname -s)" = "Darwin" ] && [ "${NO_MENUBAR:-0}" != "1" ]; then
  echo "[TokenPulse] Launching menu bar app..."
  MallocSpaceEfficient=1 MallocNanoZone=0 PORT="${PORT}" AI_USAGE_TOKEN="${AI_USAGE_TOKEN}" nohup ./menubar/TokenPulseMenuBar >/dev/null 2>&1 &
  echo "$!" > data/menubar.pid
fi

tail -n 10 data/server.log || true
