#!/usr/bin/env bash
# Kontrol 7 proses Stress-Test Army v4 (cluster A,C,D,E,F,G,H). Cluster B dikecualikan.
# v4 = rasio marker 1:1 (otomatis mematikan v5 bila sedang hidup & mereset lease maha-be ke 1:1).
# Pakai: ./army-v4-ctl.sh {start|stop|restart|status|lease|dry|logs|start-one <R>|stop-one <R>}
set -u
DIR="/root/scripts/stress-test-army-v4"
V5_CTL="/root/scripts/stress-test-army-v5/army-v5-ctl.sh"
SCRIPT="$DIR/stress-test-army-v4.mjs"
ENVF="$DIR/stress-test-army.env"
LOGDIR="$DIR/logs"
ROLES="A C D E F G H"
mkdir -p "$LOGDIR"

_env_val() {
  local key="$1"
  [ -f "$ENVF" ] || return 0
  grep -E "^${key}=" "$ENVF" | tail -n 1 | cut -d= -f2- | sed -E 's/[[:space:]]+#.*$//; s/^["'\'']//; s/["'\'']$//'
}

_lease_call() {
  local body="$1"
  local url="$(_env_val MAHA_BE_URL)"
  local sec="$(_env_val FA_ENGINE_SECRET)"
  [ -n "$url" ] || url="https://api.mahawallet.xyz"
  [ -n "$sec" ] || return 0
  curl -fsS -m 6 -X POST "${url%/}/fa/engine-lease" \
    -H "Content-Type: application/json" \
    -H "X-FA-Engine-Secret: $sec" \
    -d "$body" 2>/dev/null || true
}

_stop_v5_if_running() {
  if [ -x "$V5_CTL" ] && pgrep -f "stress-test-army-v5.mjs" >/dev/null 2>&1; then
    echo "[mutual-exclusion] menghentikan engine v5 sebelum menjalankan v4 (1:1)..."
    "$V5_CTL" stop
  fi
}

_lock_ratio_1_to_1() {
  local reason="${1:-v4}"
  local resp
  resp="$(_lease_call "{\"action\":\"reset\",\"engine\":\"$reason\"}")"
  if [ -n "$resp" ]; then
    echo "[lease] maha-be -> $resp"
  fi
}

_running() { local pf="$1"; [ -f "$pf" ] && kill -0 "$(cat "$pf" 2>/dev/null)" 2>/dev/null; }

start_one() {
  local r="$1" extra="${2:-}"; local pf="$LOGDIR/role-$r.pid"
  if _running "$pf"; then echo "role $r sudah jalan (PID $(cat "$pf"))"; return; fi
  if [ -n "$extra" ]; then
    TELEGRAM_ENABLED=false nohup node "$SCRIPT" --role "$r" --env "$ENVF" $extra >> "$LOGDIR/role-$r.log" 2>&1 < /dev/null &
  else
    nohup node "$SCRIPT" --role "$r" --env "$ENVF" >> "$LOGDIR/role-$r.log" 2>&1 < /dev/null &
  fi
  echo $! > "$pf"
  echo "role $r start (PID $!, ${extra:-LIVE}) -> $LOGDIR/role-$r.log"
}

stop_one() {
  local r="$1"; local pf="$LOGDIR/role-$r.pid"
  if _running "$pf"; then
    local pid
    pid="$(cat "$pf")"
    kill -TERM "$pid" 2>/dev/null
    echo "role $r stop (PID $pid)"
  fi
  rm -f "$pf"
}

case "${1:-}" in
  start)
    _stop_v5_if_running
    _lock_ratio_1_to_1 "v4"
    for r in $ROLES; do start_one "$r"; done
    ;;
  dry)
    _stop_v5_if_running
    _lock_ratio_1_to_1 "v4"
    for r in $ROLES; do start_one "$r" "--dry-run"; done
    ;;
  stop)
    for r in $ROLES; do stop_one "$r"; done
    _lock_ratio_1_to_1 "off"
    ;;
  restart)
    _stop_v5_if_running
    for r in $ROLES; do stop_one "$r"; done
    sleep 2
    _lock_ratio_1_to_1 "v4"
    for r in $ROLES; do start_one "$r"; done
    ;;
  status)
    for r in $ROLES; do
      pf="$LOGDIR/role-$r.pid"
      if _running "$pf"; then echo "role $r: RUNNING (PID $(cat "$pf"))"; else echo "role $r: stopped"; fi
    done
    resp="$(_lease_call '{"action":"status"}')"
    [ -n "$resp" ] && echo "lease maha-be: $resp"
    ;;
  lease)
    resp="$(_lease_call '{"action":"status"}')"
    echo "${resp:-FA_ENGINE_SECRET belum diset atau maha-be tidak merespons}"
    ;;
  logs)      tail -n 20 "$LOGDIR"/role-*.log ;;
  start-one) _stop_v5_if_running; _lock_ratio_1_to_1 "v4"; start_one "${2:?sebutkan role}" ;;
  stop-one)  stop_one "${2:?sebutkan role}" ;;
  *) echo "pakai: $0 {start|stop|restart|status|lease|dry|logs|start-one <R>|stop-one <R>}"; exit 1 ;;
esac
