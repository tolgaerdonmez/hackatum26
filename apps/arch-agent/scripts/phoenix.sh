#!/usr/bin/env bash
# Run Arize Phoenix locally as a background process that outlives the calling shell.
#
#   scripts/phoenix.sh start    start Phoenix (no-op when it already runs)
#   scripts/phoenix.sh stop     stop the Phoenix this script started
#   scripts/phoenix.sh status   print whether it runs, its PID and URL
#   scripts/phoenix.sh logs     follow the server log
#
# No global install: Phoenix runs through `uvx` (uv's ephemeral tool runner).
# Environment:
#   PHOENIX_DIR    working directory for Phoenix's SQLite database, PID file and log
#                  (default: ~/.local/share/arch-agent-phoenix)
#   PHOENIX_PORT   UI and OTLP/HTTP port (default 6006); OTLP traces go to http://localhost:$PHOENIX_PORT/v1/traces
#   PHOENIX_GRPC_PORT  OTLP/gRPC port (default 4317)
set -euo pipefail

PHOENIX_DIR="${PHOENIX_DIR:-$HOME/.local/share/arch-agent-phoenix}"
PHOENIX_PORT="${PHOENIX_PORT:-6006}"
PHOENIX_GRPC_PORT="${PHOENIX_GRPC_PORT:-4317}"
PHOENIX_VERSION="${PHOENIX_VERSION:-22.1.0}"
PID_FILE="$PHOENIX_DIR/phoenix.pid"
LOG_FILE="$PHOENIX_DIR/phoenix.log"
URL="http://localhost:$PHOENIX_PORT"

running() {
  [[ -f "$PID_FILE" ]] && kill -0 "$(cat "$PID_FILE")" 2>/dev/null
}

case "${1:-status}" in
  start)
    if running; then
      echo "phoenix already running (pid $(cat "$PID_FILE")) at $URL"
      exit 0
    fi
    command -v uvx >/dev/null || { echo "uvx not found; install uv or run inside 'nix shell nixpkgs#uv'" >&2; exit 1; }
    mkdir -p "$PHOENIX_DIR"
    # nohup + disown: the server keeps running after this shell (and the agent session) exits.
    PHOENIX_WORKING_DIR="$PHOENIX_DIR" PHOENIX_PORT="$PHOENIX_PORT" PHOENIX_GRPC_PORT="$PHOENIX_GRPC_PORT" \
      nohup uvx --python 3.12 --from "arize-phoenix==$PHOENIX_VERSION" phoenix serve >>"$LOG_FILE" 2>&1 </dev/null &
    echo $! >"$PID_FILE"
    disown || true
    for _ in $(seq 1 180); do
      if curl -fsS -o /dev/null "$URL/healthz" 2>/dev/null; then
        echo "phoenix running (pid $(cat "$PID_FILE")) at $URL"
        exit 0
      fi
      running || { echo "phoenix exited during startup; see $LOG_FILE" >&2; exit 1; }
      sleep 1
    done
    echo "phoenix did not answer at $URL within 180 s; see $LOG_FILE" >&2
    exit 1
    ;;
  stop)
    if running; then
      pid="$(cat "$PID_FILE")"
      # uvx execs Python as a child; stop the whole process group of the recorded PID.
      pkill -TERM -P "$pid" 2>/dev/null || true
      kill -TERM "$pid" 2>/dev/null || true
      rm -f "$PID_FILE"
      echo "phoenix stopped"
    else
      rm -f "$PID_FILE"
      echo "phoenix not running"
    fi
    ;;
  status)
    if running; then
      echo "phoenix running (pid $(cat "$PID_FILE")) at $URL"
    else
      echo "phoenix not running"
      exit 1
    fi
    ;;
  logs)
    tail -f "$LOG_FILE"
    ;;
  *)
    echo "usage: $0 start|stop|status|logs" >&2
    exit 2
    ;;
esac
