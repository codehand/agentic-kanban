#!/usr/bin/env bash
# launchagent.sh — keep the Giao ban board running on this Mac (macOS LaunchAgent).
#
#   scripts/giao-ban/launchagent.sh install   start the board now and at every login
#   scripts/giao-ban/launchagent.sh off       stop it, and keep it off after a restart
#   scripts/giao-ban/launchagent.sh remove    stop it, delete the LaunchAgent and its log
#
# `install` also switches a board that is `off` on again, and picks up a new
# build or a new port. It needs the built board: run `pnpm build` first.
#
# The LaunchAgent runs `node dist/giao-ban/main.js` from this checkout, starts
# it again when it stops, and writes its log to ~/Library/Logs/<label>.log.
# Nothing outside the user's own Library is touched; no sudo.
#
# Env (optional):
#   GIAO_BAN_PORT      port on 127.0.0.1 (default 4780)
#   GIAO_BAN_LABEL     label of the LaunchAgent (default com.agentic-kanban.giao-ban)
#   GIAO_BAN_ORCA_BIN  the orca command, if not the one inside /Applications/Orca.app
#   NODE               the node to run (default: the first `node` on PATH)
set -euo pipefail

LABEL="${GIAO_BAN_LABEL:-com.agentic-kanban.giao-ban}"
PORT="${GIAO_BAN_PORT:-4780}"
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
LOG="$HOME/Library/Logs/$LABEL.log"
DOMAIN="gui/$(id -u)"

[ "$(uname)" = "Darwin" ] || { echo "This script is for macOS (launchd)." >&2; exit 1; }

# Text as the content of a <string> in the plist.
xml() { printf '%s' "$1" | sed -e 's/&/\&amp;/g' -e 's/</\&lt;/g' -e 's/>/\&gt;/g'; }

stop() {
  if launchctl print "$DOMAIN/$LABEL" >/dev/null 2>&1; then
    launchctl bootout "$DOMAIN/$LABEL"
    # bootout returns before the process is gone; wait so the port is free again.
    for _ in $(seq 1 50); do
      launchctl print "$DOMAIN/$LABEL" >/dev/null 2>&1 || break
      sleep 0.2
    done
  fi
}

# Undo an earlier `off`. Only then: launchd keeps a mark for every label that
# was ever enabled or disabled, and a label that was never switched off needs none.
enable() {
  if launchctl print-disabled "$DOMAIN" | grep -Eq "\"$LABEL\" => (disabled|true)"; then
    launchctl enable "$DOMAIN/$LABEL"
  fi
}

install() {
  local node="${NODE:-$(command -v node || true)}"
  [ -n "$node" ] && [ -x "$node" ] || { echo "node was not found; put it on PATH or set NODE=/path/to/node." >&2; exit 1; }
  [ -f "$REPO/dist/giao-ban/main.js" ] || { echo "The board is not built yet: run \`pnpm build\` in $REPO first." >&2; exit 1; }
  [[ "$PORT" =~ ^[0-9]+$ ]] || { echo "GIAO_BAN_PORT must be a number." >&2; exit 1; }

  stop
  mkdir -p "$HOME/Library/LaunchAgents" "$HOME/Library/Logs"
  {
    cat <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$(xml "$LABEL")</string>
  <key>ProgramArguments</key>
  <array>
    <string>$(xml "$node")</string>
    <string>$(xml "$REPO/dist/giao-ban/main.js")</string>
  </array>
  <key>WorkingDirectory</key><string>$(xml "$REPO")</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>GIAO_BAN_PORT</key><string>$PORT</string>
PLIST
    if [ -n "${GIAO_BAN_ORCA_BIN:-}" ]; then
      echo "    <key>GIAO_BAN_ORCA_BIN</key><string>$(xml "$GIAO_BAN_ORCA_BIN")</string>"
    fi
    cat <<PLIST
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>$(xml "$LOG")</string>
  <key>StandardErrorPath</key><string>$(xml "$LOG")</string>
</dict>
</plist>
PLIST
  } > "$PLIST"

  enable
  launchctl bootstrap "$DOMAIN" "$PLIST"

  for _ in $(seq 1 50); do
    if curl -fsS -o /dev/null "http://127.0.0.1:$PORT/healthz" 2>/dev/null; then
      echo "The Giao ban board is running: http://127.0.0.1:$PORT"
      echo "It starts again at login. Log: $LOG"
      return
    fi
    sleep 0.2
  done
  echo "The LaunchAgent is loaded but the board does not answer on port $PORT. See $LOG" >&2
  exit 1
}

off() {
  stop
  launchctl disable "$DOMAIN/$LABEL"
  echo "The Giao ban board is off and stays off after a restart. Switch it on again with: $0 install"
}

remove() {
  stop
  enable # a label that is removed must not stay marked as switched off
  rm -f "$PLIST" "$LOG"
  echo "The Giao ban board is removed: no LaunchAgent, no log. The checkout itself is untouched."
}

case "${1:-}" in
  install) install ;;
  off) off ;;
  remove) remove ;;
  *) sed -n '2,9p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; exit 2 ;;
esac
