#!/usr/bin/env bash
# launchagent.sh — keep the Giao ban board running on this Mac (macOS LaunchAgent).
#
#   scripts/giao-ban/launchagent.sh install     start the board now and at every login
#   scripts/giao-ban/launchagent.sh phone-on    show it to the machines of your own tailnet too (Tailscale)
#   scripts/giao-ban/launchagent.sh phone-off   show it to this Mac only again
#   scripts/giao-ban/launchagent.sh runs-on <address>
#                                               show the runs of a tool on another machine, read at that address
#   scripts/giao-ban/launchagent.sh runs-off    stop reading them, and forget the last ones
#   scripts/giao-ban/launchagent.sh projects-on <file>
#                                               take the projects of the view by project from the table in that file
#   scripts/giao-ban/launchagent.sh projects-off
#                                               use no table any more; the file is left as it is
#   scripts/giao-ban/launchagent.sh off         stop it, and keep it off after a restart
#   scripts/giao-ban/launchagent.sh remove      stop it, delete the LaunchAgent and its log
#
# `install` also switches a board that is `off` on again, and picks up a new
# build or a new port. A phone that was switched on stays on, and so do the
# address of `runs-on` and the file of `projects-on`.
# It needs the built board: run `pnpm build` first.
#
# The LaunchAgent runs `node dist/giao-ban/main.js` from this checkout, starts
# it again when it stops, and writes its log to ~/Library/Logs/<label>.log.
# Nothing outside the user's own Library is touched; no sudo.
#
# The phone. `phone-on` asks Tailscale for the two names of this Mac in your
# tailnet, writes them into the LaunchAgent (the board then answers to these
# names too), and runs
#     tailscale serve --bg --http=80 http://127.0.0.1:<port>
# so that http://<name of this Mac>/ opens the board on a machine of your own
# tailnet, and nowhere else. The board itself keeps listening on 127.0.0.1.
# `phone-off`, `off` and `remove` take that entry of `tailscale serve` away
# again: left behind, it would open whatever program uses the port next.
# Only the board's own entry is ever taken away or written: when port 80 of
# `tailscale serve` is used for something else, the script stops and says so.
# It never runs `tailscale funnel` and never `tailscale serve reset`.
#
# A Mac that was renamed in the tailnet. Tailscale (1.106) keeps an entry under
# the full name the Mac had when the entry was made, answers for it under that
# name only, and writes and takes away under the present name only. So the
# board's entry counts under the present name only, and `install` or `phone-on`
# after a rename add one for the new name. To switch off when only an entry
# under an old name is there, the script writes the board's entry under the
# present name and takes that away: with the last entry of the present name
# Tailscale closes the port. The old entry stays in Tailscale's config, not in
# use, and the script says so.
#
# The runs of a tool on another machine. `runs-on <address>` writes the
# address into the LaunchAgent as GIAO_BAN_RUNS_URL: the board then asks that
# address every 30 seconds (one GET, nothing else) and shows the runs on the
# cards that link to them. The address stands in the LaunchAgent only. The
# board keeps the last numbers it read in
#     ~/Library/Application Support/giao-ban/runs-<port>.json
# for the user alone; `runs-off` and `remove` delete that file.
#
# The table of projects. `projects-on <file>` writes the whole path of the
# file into the LaunchAgent as GIAO_BAN_PROJECTS_FILE: the view by project
# then takes the names of its sections and their order from that file (its
# shape is in the README). The board reads the file again by itself when it
# changes. The file is the owner's: no command of this script writes to it or
# deletes it.
#
# Env (optional):
#   GIAO_BAN_PORT      port on 127.0.0.1 (default 4780)
#   GIAO_BAN_LABEL     label of the LaunchAgent (default com.agentic-kanban.giao-ban)
#   GIAO_BAN_ORCA_BIN  the orca command, if not the one inside /Applications/Orca.app
#   NODE               the node to run (default: the first `node` on PATH)
set -euo pipefail

LABEL="${GIAO_BAN_LABEL:-com.agentic-kanban.giao-ban}"
PORT="${GIAO_BAN_PORT:-4780}"
SERVE_PORT=80 # of `tailscale serve`: plain http on its own port, so the address is a name and nothing more
TAILSCALE_WAIT=10 # seconds one tailscale command gets, and up to one more
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
LOG="$HOME/Library/Logs/$LABEL.log"
DOMAIN="gui/$(id -u)"
RUNS_KEPT="$HOME/Library/Application Support/giao-ban" # where a board keeps the last numbers of runs (runs.ts) and the reports that were seen (seen.ts) and the answers (answers.ts)
NODE_BIN="${NODE:-$(command -v node || true)}"

[ "$(uname)" = "Darwin" ] || { echo "This script is for macOS (launchd)." >&2; exit 1; }

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

# Text as the content of a <string> in the plist.
xml() { printf '%s' "$1" | sed -e 's/&/\&amp;/g' -e 's/</\&lt;/g' -e 's/>/\&gt;/g'; }

# What this script wrote into the plist for the variable $1; nothing without a plist or without that variable.
plist_value() {
  [ -f "$PLIST" ] || return 0
  sed -n "s|.*<key>$1</key><string>\(.*\)</string>.*|\1|p" "$PLIST"
}

# Put the file $1 in the place of the plist: whole, or not at all. It is copied to a file
# beside the plist (on the same disk, and with the mode of the plist when there is one) and
# moved over it only when it is all there. Whatever goes wrong before that, a full disk too,
# leaves the old plist as it is; then this says so and fails.
replace_plist() {
  local new="$PLIST.new"
  if { [ ! -f "$PLIST" ] || cp -p "$PLIST" "$new"; } 2>/dev/null &&
    cat "$1" 2>/dev/null > "$new" &&
    grep -q '^</plist>$' "$new" 2>/dev/null &&
    mv "$new" "$PLIST" 2>/dev/null; then
    return 0
  fi
  rm -f "$new" 2>/dev/null || true
  if [ -f "$PLIST" ]; then
    echo "The LaunchAgent could not be written. It is as it was: $PLIST" >&2
  else
    echo "The LaunchAgent could not be written: $PLIST" >&2
  fi
  return 1
}

# Put the value $2 into the plist as the variable $1; with no value, take the variable out.
# The new plist is made in a file of its own first: the plist is not touched before it is whole.
set_value() {
  local made=""
  if [ -n "$2" ]; then
    grep -v "<key>$1</key>" "$PLIST" 2>/dev/null |
      awk -v line="    <key>$1</key><string>$2</string>" \
        '{ print } /<key>GIAO_BAN_PORT<\/key>/ { print line }' > "$TMP/plist" 2>/dev/null && made=1
  else
    grep -v "<key>$1</key>" "$PLIST" > "$TMP/plist" 2>/dev/null && made=1
  fi
  if [ -z "$made" ]; then
    echo "The LaunchAgent could not be written. It is as it was: $PLIST" >&2
    exit 1
  fi
  replace_plist "$TMP/plist" || exit 1
}

# Put the names $1 into the plist as GIAO_BAN_EXTRA_HOSTS; with no names, take them out.
set_hosts() { set_value GIAO_BAN_EXTRA_HOSTS "$1"; }

# The address $1 as the board takes it for GIAO_BAN_RUNS_URL (runs-source.ts):
# a plain http or https address. Fails for anything else. The `--` is needed: without it
# node takes a word that starts with a dash (`--help`, `-v`) as an option of its own.
runs_address() {
  "$NODE_BIN" -e '
    let url
    try { url = new URL(process.argv[1].trim()) } catch { process.exit(1) }
    if (!/^https?:$/.test(url.protocol) || url.username || url.password || url.search || url.hash) process.exit(1)
    console.log(url.href)
  ' -- "$1"
}

# The file $1 as the board takes it for GIAO_BAN_PROJECTS_FILE (projects.ts): its whole path.
# Fails when there is no such file, and for a path with a backslash or a line break in it,
# which a line of the plist would not carry as it is.
projects_path() {
  "$NODE_BIN" -e '
    const file = require("path").resolve(process.argv[1])
    if (process.argv[1] === "" || /[\\\x00-\x1f]/.test(file)) process.exit(1)
    try { if (!require("fs").statSync(file).isFile()) process.exit(1) } catch { process.exit(1) }
    console.log(file)
  ' -- "$1"
}

# Delete the last numbers of runs that the board on port $1 kept, and their folder when nothing else is in it.
forget_runs() {
  rm -f "$RUNS_KEPT/runs-$1.json"
  rmdir "$RUNS_KEPT" 2>/dev/null || true
}

loaded() { launchctl print "$DOMAIN/$LABEL" >/dev/null 2>&1; }

stop() {
  if loaded; then
    launchctl bootout "$DOMAIN/$LABEL"
    # bootout returns before the process is gone; wait so the port is free again.
    for _ in $(seq 1 50); do
      loaded || break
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

# Load the LaunchAgent and wait until the board answers.
start() {
  enable
  launchctl bootstrap "$DOMAIN" "$PLIST"
  for _ in $(seq 1 50); do
    if curl -fsS -o /dev/null "http://127.0.0.1:$PORT/healthz" 2>/dev/null; then return; fi
    sleep 0.2
  done
  echo "The LaunchAgent is loaded but the board does not answer on port $PORT. See $LOG" >&2
  exit 1
}

need_node() {
  [ -n "$NODE_BIN" ] && [ -x "$NODE_BIN" ] || { echo "node was not found; put it on PATH or set NODE=/path/to/node." >&2; exit 1; }
}

# ---- Tailscale ----

have_tailscale() { command -v tailscale >/dev/null 2>&1; }

# Run one tailscale command; what it prints goes to $TMP/out and $TMP/err.
# It gets no terminal and TAILSCALE_WAIT seconds. A question it asks (to
# switch a feature on in your account, for one) is therefore never answered:
# the command is stopped, and the caller shows what it said.
ts() {
  tailscale "$@" > "$TMP/out" 2> "$TMP/err" < /dev/null &
  local pid=$! start=$SECONDS
  while kill -0 "$pid" 2>/dev/null; do
    if [ $((SECONDS - start)) -gt "$TAILSCALE_WAIT" ]; then
      # `tailscale` can be a small script around the real program. The script goes
      # first: one that outlives its program reports the end of it ("Terminated")
      # into what the caller shows as Tailscale's words.
      local program
      program="$(pgrep -P "$pid" 2>/dev/null || true)"
      kill "$pid" 2>/dev/null || true
      # shellcheck disable=SC2086 # one pid a word
      [ -z "$program" ] || kill $program 2>/dev/null || true
      wait "$pid" 2>/dev/null || true
      return 124
    fi
    sleep 0.01
  done
  wait "$pid"
}

# Read what Tailscale prints as JSON (on stdin), with node: the board needs node anyway.
#   names                      from `tailscale status --json`: "short,full", the two names of this
#                              Mac in its tailnet; fails with the reason when there are none to use
#   self                       from the same: the full name alone, also while Tailscale is not connected
#   serve <port> <full> <board>...
#                              from `tailscale serve status --json`, about that port of serve on a
#                              Mac with that full name now; then the board's ports. One word:
#                              "board:<n>"  it is open, and under the present name its / goes to the
#                                           board, on the one of the board's ports given
#                              "old"        it is open, and all it has is the / to the board under
#                                           names the Mac had before
#                              "stuck"      it is open, with such a / under an old name, and with
#                                           something else that is not the board's
#                              "other"      it is used for something else
#                              "free"       it is not open, and has nothing that is not the board's
#                              and after a space the old names that have a / to the board
tailscale_json() {
  "$NODE_BIN" -e '
    const [what, port, self, ...ports] = process.argv.slice(1)
    const fail = (why) => { console.error(why); process.exit(1) }
    let data
    try { data = JSON.parse(require("fs").readFileSync(0, "utf8")) } catch { fail("Tailscale gave an answer that cannot be read") }
    const full = String((data.Self || {}).DNSName || "").replace(/\.$/, "").toLowerCase()
    if (what === "self") {
      console.log(full)
    } else if (what === "names") {
      if (data.BackendState !== "Running") fail(`Tailscale is not connected (its state is ${data.BackendState})`)
      if ((data.CurrentTailnet || {}).MagicDNSEnabled === false) fail("MagicDNS is off in your tailnet, and the address of the board is a MagicDNS name")
      if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(full)) fail("Tailscale gave no name for this Mac")
      console.log(full.split(".")[0] + "," + full)
    } else {
      const tcp = (config) => (config.TCP || {})[port]
      const webs = (config) => Object.entries(config.Web || {}).filter(([name]) => name.endsWith(":" + port))
      const uses = (config) => Boolean(tcp(config)) || webs(config).length > 0
      // The port of the board that the / of an entry goes to.
      const board = (web) => {
        const target = ((web.Handlers || {})["/"] || {}).Proxy
        return ports.find((p) => target === "http://127.0.0.1:" + p || target === "http://localhost:" + p)
      }
      const now = webs(data).filter(([name]) => name === self + ":" + port)
      const before = webs(data).filter(([name]) => name !== self + ":" + port)
      const old = before.filter(([, web]) => board(web)).map(([name]) => name.slice(0, -port.length - 1))
      const foreground = Object.values(data.Foreground || {})
      // Tailscale answers on a port only while it has a TCP entry; an entry of Web alone is not in use.
      const serves = (config) => Boolean(tcp(config) && (tcp(config).HTTP || tcp(config).HTTPS))
      const open = serves(data) || foreground.some(serves)
      const other =
        now.some(([, web]) => !board(web)) ||
        before.some(([, web]) => !board(web) || Object.keys(web.Handlers).length > 1) ||
        Boolean(tcp(data) && !serves(data)) ||
        foreground.some(uses)
      const mine = serves(data) && now.map(([, web]) => board(web))[0]
      const is = mine ? "board:" + mine
        : other ? (open && old.length ? "stuck" : "other")
        : open ? (old.length ? "old" : "other")
        : "free"
      console.log(is + " " + old.join(","))
    }
  ' -- "$@"
}

# NAMES: the two names of this Mac in its tailnet, and SELF, the full one. Without them, WHY says what is in the way.
read_names() {
  NAMES=""
  if ! have_tailscale; then WHY="there is no \`tailscale\` command on PATH"; return 1; fi
  if ! ts status --json; then WHY="Tailscale does not answer$(sed -n '1s/^/: /p' "$TMP/err")"; return 1; fi
  if ! NAMES="$(tailscale_json names < "$TMP/out" 2> "$TMP/why")"; then WHY="$(cat "$TMP/why")"; return 1; fi
  SELF="${NAMES#*,}"
}

# SERVE: what port 80 of `tailscale serve` does now, on a Mac called SELF, and OLD: the names
# the Mac had before under which it has an entry of the board (see tailscale_json); $@ are the board's ports.
read_serve() {
  SERVE="" OLD=""
  ts serve status --json || return 1
  local is
  is="$(tailscale_json serve "$SERVE_PORT" "$SELF" "$@" < "$TMP/out" 2>/dev/null)" || return 1
  SERVE="${is%% *}"
  OLD="${is#* }"
}

# Before anything is changed for the phone: NAMES and SERVE, or WHY it cannot be on.
phone_ready() {
  BUSY=""
  read_names || return 1
  if ! read_serve "$@"; then WHY="Tailscale does not answer$(sed -n '1s/^/: /p' "$TMP/err")"; return 1; fi
  if [ "$SERVE" = other ] || [ "$SERVE" = stuck ]; then
    BUSY=1
    WHY="port $SERVE_PORT of \`tailscale serve\` on this Mac is used for something else, and that is left as it is (see \`tailscale serve status\`)"
    return 1
  fi
}

# Open the board to the tailnet, once it runs with NAMES: the serve entry, then the address.
phone_open() {
  if [ "$SERVE" != "board:$PORT" ]; then
    local ok=""
    ts serve --bg "--http=$SERVE_PORT" "http://127.0.0.1:$PORT" && ok=1
    cat "$TMP/out" "$TMP/err" > "$TMP/said"
    if [ -z "$ok" ] || ! read_serve "$PORT" || [ "$SERVE" != "board:$PORT" ]; then
      {
        echo "The phone is NOT on: Tailscale did not open the board to your tailnet. It said:"
        sed 's/^/    /' "$TMP/said"
        echo "The script answered nothing and opened no link for you. Try again with \`$0 phone-on\`, or give it up with \`$0 phone-off\`."
      } >&2
      exit 1
    fi
  fi
  echo "The machines of your own tailnet can open it while Tailscale is on, your phone too:"
  echo "    http://${NAMES%%,*}/"
  echo "    http://${NAMES#*,}/"
  echo "Nobody else can. Switch that off with: $0 phone-off"
}

# Take the board's entry out of `tailscale serve`, and only that: the / of
# port 80, when it goes to the board's port ($1). `--set-path=/` is
# needed: without it Tailscale takes away everything on the port.
# CLOSED is set when an entry was taken away. Fails, with WHY, when Tailscale
# cannot be asked or does not do it, and with SERVE "stuck" when an entry
# under an old name stays open because the port has something else too.
serve_off() {
  CLOSED=""
  if ! have_tailscale; then WHY="there is no \`tailscale\` command on PATH"; return 1; fi
  need_node
  WHY="Tailscale does not answer"
  ts status --json || return 1
  SELF="$(tailscale_json self < "$TMP/out" 2>/dev/null)" || return 1
  read_serve "$1" || return 1
  WHY="Tailscale did not take it away"
  case "$SERVE" in
    board:*) ;;
    old)
      # Only under a name the Mac had before, where Tailscale takes nothing away. With the
      # last entry of the present name it closes the port: so write that one first.
      ts serve --bg "--http=$SERVE_PORT" "http://127.0.0.1:$1" || return 1
      ;;
    stuck) return 1 ;;
    *) return 0 ;;
  esac
  ts serve "--http=$SERVE_PORT" --set-path=/ off || return 1
  read_serve "$1" || return 1
  case "$SERVE" in board:* | old | stuck) return 1 ;; esac
  CLOSED=1
}

# The serve entry could not be taken away: say so, name the command ($1) that finishes the job, and fail.
left_behind() {
  local again=""
  [ "$LABEL" = com.agentic-kanban.giao-ban ] || again="GIAO_BAN_LABEL=$LABEL "
  [ "$PORT" = 4780 ] || again="${again}GIAO_BAN_PORT=$PORT "
  if [ "${SERVE:-}" = stuck ]; then
    cat >&2 <<NOTE

NOT DONE: \`tailscale serve\` still has an entry of the board under a name this
Mac had before ($OLD). A machine of your tailnet that asks
for that name on port $SERVE_PORT still gets to 127.0.0.1:$PORT, and to whatever
program listens there. Tailscale takes an entry away under the present name
only, and port $SERVE_PORT of \`tailscale serve\` is used for something else too, which
this script leaves as it is (see \`tailscale serve status --json\`). When
nothing else uses that port, finish with:
    $again$0 $1
NOTE
    exit 1
  fi
  cat >&2 <<NOTE

NOT DONE: the board's entry in \`tailscale serve\` could not be taken away:
$WHY$(sed -n '1s/^/: /p' "$TMP/err" 2>/dev/null).
If the entry is there, port $SERVE_PORT of this Mac in your tailnet still goes to
127.0.0.1:$PORT, and whatever program listens there can be reached from the
machines of your tailnet. Once Tailscale answers, finish with:
    $again$0 $1
NOTE
  exit 1
}

# After the entry is closed: what Tailscale keeps of the board under a name the Mac had before.
old_note() {
  [ -n "${OLD:-}" ] || return 0
  cat <<NOTE
Tailscale keeps an entry of the board under a name this Mac had before
($OLD), which this script cannot take away. It is not in use
now. When port $SERVE_PORT of \`tailscale serve\` is used again, that name goes to
127.0.0.1:$PORT again. \`tailscale serve reset\` removes it, with everything else
in \`tailscale serve\`.
NOTE
}

# ---- the commands ----

install() {
  need_node
  [ -f "$REPO/dist/giao-ban/main.js" ] || { echo "The board is not built yet: run \`pnpm build\` in $REPO first." >&2; exit 1; }
  [[ "$PORT" =~ ^[0-9]+$ ]] || { echo "GIAO_BAN_PORT must be a number." >&2; exit 1; }

  # The phone stays as it was: on when the plist holds the names. So do the address of the runs
  # and the file of the projects.
  local hosts old_port phone="" runs projects
  hosts="$(plist_value GIAO_BAN_EXTRA_HOSTS)"
  old_port="$(plist_value GIAO_BAN_PORT)"
  runs="$(plist_value GIAO_BAN_RUNS_URL)"
  projects="$(plist_value GIAO_BAN_PROJECTS_FILE)"
  if [ -n "$hosts" ]; then
    if phone_ready "$PORT" "${old_port:-$PORT}"; then
      phone=1
      hosts="$NAMES"
      # The board is about to leave its port: an entry that goes there, away with it first. Tailscale
      # is asked also when the port is closed (after `off`): it may keep such an entry under an old name.
      if [ "${old_port:-$PORT}" != "$PORT" ] && [ "$SERVE" != "board:$PORT" ]; then
        serve_off "$old_port" || left_behind install
        SERVE=free
        if [ -n "$OLD" ]; then
          # Under a name the Mac had before it cannot go away, and the entry for the new port would put it in use again.
          phone="" BUSY=1
          WHY="Tailscale keeps an entry of the board under a name this Mac had before ($OLD), which this script cannot take away. It goes to port $old_port, which the board has left, and would be in use again with the phone on. \`tailscale serve reset\` removes it, with everything else in \`tailscale serve\`"
        fi
      fi
    fi
  fi

  # The new plist is made whole in a file of its own and put in the place of the old one
  # before the board is stopped: when it cannot be written, the board runs on as it was.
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
    <string>$(xml "$NODE_BIN")</string>
    <string>$(xml "$REPO/dist/giao-ban/main.js")</string>
  </array>
  <key>WorkingDirectory</key><string>$(xml "$REPO")</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>GIAO_BAN_PORT</key><string>$PORT</string>
PLIST
    # As the script wrote them into the plist before: the names for the phone, the address of the
    # runs, the file of the projects.
    [ -z "$hosts" ] || echo "    <key>GIAO_BAN_EXTRA_HOSTS</key><string>$hosts</string>"
    [ -z "$runs" ] || echo "    <key>GIAO_BAN_RUNS_URL</key><string>$runs</string>"
    [ -z "$projects" ] || echo "    <key>GIAO_BAN_PROJECTS_FILE</key><string>$projects</string>"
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
  } > "$TMP/plist"
  replace_plist "$TMP/plist" || exit 1
  stop
  # A board that leaves its port leaves the numbers it kept under that port.
  [ "${old_port:-$PORT}" = "$PORT" ] || forget_runs "$old_port"

  start
  echo "The Giao ban board is running: http://127.0.0.1:$PORT"
  echo "It starts again at login. Log: $LOG"
  if [ -n "$phone" ]; then
    phone_open
  elif [ -n "$hosts" ]; then
    echo "The phone part is not on: $WHY" >&2
    echo "The board runs for this Mac as usual. For the phone, later: $0 phone-on" >&2
    [ -z "$BUSY" ] || exit 1
  fi
}

phone_on() {
  [ -f "$PLIST" ] || { echo "The board is not installed yet: run \`$0 install\` first." >&2; exit 1; }
  need_node
  PORT="$(plist_value GIAO_BAN_PORT)"
  phone_ready "$PORT" || { echo "The phone was not switched on, and nothing was changed: $WHY" >&2; exit 1; }
  set_hosts "$NAMES"
  stop
  start
  phone_open
}

phone_off() {
  local hosts port
  hosts="$(plist_value GIAO_BAN_EXTRA_HOSTS)"
  port="$(plist_value GIAO_BAN_PORT)"
  PORT="${port:-$PORT}"
  local left=""
  # Tailscale is asked also when the plist does not say that the phone was on: an
  # entry may be left from an `off` or a `remove` that could not take it away.
  if [ -n "$hosts" ] || have_tailscale; then serve_off "$PORT" || left=1; fi
  if [ -n "$hosts" ]; then
    set_hosts ""
    # A board that runs must forget the names.
    if loaded; then
      stop
      start
    fi
  fi
  [ -z "$left" ] || left_behind phone-off
  if [ -n "$hosts${CLOSED:-}" ]; then
    echo "The phone is off: the board is for this Mac only again."
  else
    echo "The phone was not on. The board is for this Mac only."
  fi
  old_note
}

runs_on() {
  [ -f "$PLIST" ] || { echo "The board is not installed yet: run \`$0 install\` first." >&2; exit 1; }
  need_node
  local address
  if ! address="$(runs_address "${1:-}")"; then
    {
      echo "Nothing was changed: the address must be a plain http or https address,"
      echo "without a name, a password, a \"?\" or a \"#\". For example:"
      echo "    $0 runs-on http://machine/runs.json"
    } >&2
    exit 1
  fi
  PORT="$(plist_value GIAO_BAN_PORT)"
  set_value GIAO_BAN_RUNS_URL "$(xml "$address")"
  # A board that runs must take the address; one that is off takes it with the next install.
  if loaded; then
    stop
    start
  fi
  echo "The board reads the runs at that address every 30 seconds, and shows them on the cards that link to them."
  echo "The address stands in the LaunchAgent only. Stop reading with: $0 runs-off"
}

runs_off() {
  local was port running=""
  was="$(plist_value GIAO_BAN_RUNS_URL)"
  port="$(plist_value GIAO_BAN_PORT)"
  PORT="${port:-$PORT}"
  if [ -n "$was" ]; then
    set_value GIAO_BAN_RUNS_URL ""
    # A board that runs must forget the address, and must not write its last numbers again.
    if loaded; then
      running=1
      stop
    fi
  fi
  forget_runs "$PORT"
  [ -z "$running" ] || start
  if [ -n "$was" ]; then
    echo "The board no longer reads the runs of the other machine, and the last numbers it kept are deleted."
  else
    echo "The board was not reading runs of another machine."
  fi
}

projects_on() {
  [ -f "$PLIST" ] || { echo "The board is not installed yet: run \`$0 install\` first." >&2; exit 1; }
  need_node
  local file
  if ! file="$(projects_path "${1:-}")"; then
    {
      echo "Nothing was changed: give the JSON file with the table of projects. There must be such a"
      echo "file, and no backslash or line break in its path. For example:"
      echo "    $0 projects-on ~/giao-ban-projects.json"
    } >&2
    exit 1
  fi
  PORT="$(plist_value GIAO_BAN_PORT)"
  set_value GIAO_BAN_PROJECTS_FILE "$(xml "$file")"
  # A board that runs must take the file; one that is off takes it with the next install.
  if loaded; then
    stop
    start
  fi
  echo "The view by project takes its projects from that file. Change the file as you like: the board reads it again by itself."
  echo "A table it cannot use is named in the log and on the page. Use no table again with: $0 projects-off"
}

projects_off() {
  local was port
  was="$(plist_value GIAO_BAN_PROJECTS_FILE)"
  port="$(plist_value GIAO_BAN_PORT)"
  PORT="${port:-$PORT}"
  if [ -z "$was" ]; then
    echo "The board was not using a table of projects."
    return
  fi
  set_value GIAO_BAN_PROJECTS_FILE ""
  # A board that runs must forget the table.
  if loaded; then
    stop
    start
  fi
  echo "The board uses no table of projects any more. The file is left as it is."
}

off() {
  local hosts port
  hosts="$(plist_value GIAO_BAN_EXTRA_HOSTS)"
  port="$(plist_value GIAO_BAN_PORT)"
  PORT="${port:-$PORT}"
  local left=""
  # First the way in, then the board. Tailscale is only asked when the phone was on.
  if [ -n "$hosts" ]; then serve_off "$PORT" || left=1; fi
  stop
  launchctl disable "$DOMAIN/$LABEL"
  echo "The Giao ban board is off and stays off after a restart. Switch it on again with: $0 install"
  [ -z "${CLOSED:-}" ] || echo "Its address in your tailnet is closed too; \`install\` opens it again."
  [ -z "$left" ] || left_behind off
  old_note
}

remove() {
  local hosts port
  hosts="$(plist_value GIAO_BAN_EXTRA_HOSTS)"
  port="$(plist_value GIAO_BAN_PORT)"
  PORT="${port:-$PORT}"
  local left=""
  if [ -n "$hosts" ]; then serve_off "$PORT" || left=1; fi
  stop
  enable # a label that is removed must not stay marked as switched off
  rm -f "$PLIST" "$LOG"
  forget_runs "$PORT"
  echo "The Giao ban board is removed: no LaunchAgent, no log. The checkout itself is untouched."
  [ ! -e "$RUNS_KEPT/answers-$PORT.json" ] || echo "The answers you gave on the board stay: $RUNS_KEPT/answers-$PORT.json"
  [ ! -e "$RUNS_KEPT/seen-$PORT.json" ] || echo "The list of the reports you have seen stays: $RUNS_KEPT/seen-$PORT.json"
  [ -z "${CLOSED:-}" ] || echo "Its address in your tailnet is closed too."
  [ -z "$left" ] || left_behind phone-off
  old_note
}

case "${1:-}" in
  install) install ;;
  phone-on) phone_on ;;
  phone-off) phone_off ;;
  runs-on) runs_on "${2:-}" ;;
  runs-off) runs_off ;;
  projects-on) projects_on "${2:-}" ;;
  projects-off) projects_off ;;
  off) off ;;
  remove) remove ;;
  *) sed -n '2,20p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; exit 2 ;;
esac
