#!/usr/bin/env bash
# Clicking a relative Markdown link must open the target file in the browser
# instead of failing with "Only http and https links can be opened in the
# browser". Drives a real TUI in tmux; requires tmux, git and an opencode binary.
#
#   ./test/e2e-links.sh
#   KEEP=1 ./test/e2e-links.sh     # leave the tmux session alive
set -uo pipefail

ROOT=$(cd "$(dirname "$0")/.." && pwd)
BASE=/tmp/opencode/ofb-e2e-links
FIX="$BASE/proj"
XDG="$BASE/config"
SESSION=ofb-e2e-links
OPENCODE_BIN=${OPENCODE_BIN:-opencode}
pass=0
fail=0

say() { printf '%s\n' "$*"; }
cap() { tmux capture-pane -p -t "$SESSION" 2>/dev/null; }
send() { tmux send-keys -t "$SESSION" "$@"; }
wait_for() {
  for _ in $(seq 1 40); do cap | grep -q -- "$1" && return 0; sleep 0.25; done
  return 1
}
expect() {
  local name="$1" pattern="$2"
  if cap | grep -q -- "$pattern"; then
    say "PASS  $name"
    pass=$((pass + 1))
  else
    say "FAIL  $name  (missing: $pattern)"
    cap | tail -25 >&2
    fail=$((fail + 1))
  fi
}

# A plain left click as X10 mouse bytes. tmux's own mouse parser is bypassed:
# send-keys -H writes the report straight into the pane's input. Coordinates are
# 1-based cells; both are capped at 223 by the protocol.
click() {
  local col=$1 row=$2 hex
  hex=$(python3 - "$col" "$row" <<'PY'
import sys
col, row = int(sys.argv[1]), int(sys.argv[2])
press = [0x1b, ord("["), ord("M"), 32 + 0, 32 + col, 32 + row]
release = [0x1b, ord("["), ord("M"), 32 + 3, 32 + col, 32 + row]
for event in (press, release):
    print(*(f"{byte:02x}" for byte in event))
PY
)
  # shellcheck disable=SC2086
  send -H $hex
}

cleanup() {
  if [ "${KEEP:-0}" != "1" ]; then tmux kill-session -t "$SESSION" 2>/dev/null; fi
}
trap cleanup EXIT

command -v tmux >/dev/null || { say "tmux is required"; exit 2; }
command -v git >/dev/null || { say "git is required"; exit 2; }
command -v python3 >/dev/null || { say "python3 is required"; exit 2; }

say "== build"
(cd "$ROOT" && npm run bundle >/dev/null) || { say "build failed"; exit 2; }

say "== fixture"
rm -rf "$BASE"
mkdir -p "$FIX/notes" "$XDG/opencode"
printf '# Hub\n\nOpen the [target file](notes/target.md) please.\n' > "$FIX/README.md"
printf '# Target\n\nthis is the linked file\n' > "$FIX/notes/target.md"
git -C "$FIX" init -q
git -C "$FIX" config user.email e2e@example.com
git -C "$FIX" config user.name e2e
git -C "$FIX" add -A
git -C "$FIX" commit -qm "fixture"
printf '{"$schema":"https://opencode.ai/v2/cli.json","plugins":["%s"]}\n' "$ROOT" > "$XDG/opencode/cli.json"

say "== boot"
tmux kill-session -t "$SESSION" 2>/dev/null
tmux new-session -d -s "$SESSION" -x 200 -y 45 "cd '$FIX' && XDG_CONFIG_HOME='$XDG' '$OPENCODE_BIN' 2>$BASE/log"
sleep 8

say "== open the browser, README.md and its Markdown preview"
send C-x f
wait_for "Explorer" || true
expect "browser opens" "Explorer"
# .git, notes/, README.md: three rows down from the top.
send Down Down Down
sleep 0.5
send Enter
sleep 1.5
expect "README preview rendered" "Open the target file"

say "== click the link"
cap > "$BASE/screen.txt"
read -r row col < <(python3 - "$BASE/screen.txt" <<'PY'
import sys
for row, line in enumerate(open(sys.argv[1], encoding="utf-8"), 1):
    at = line.find("target file")
    if at >= 0:
        print(row, at + 1)
        break
PY
)
if [ -z "${row:-}" ]; then
  say "FAIL  link text not on screen"
  cap | tail -25 >&2
  exit 1
fi
click "$col" "$row"
sleep 1.5
expect "link opened the target file in a tab" "target.md ×"
expect "link target content is shown" "this is the linked file"
if cap | grep -q "Only http and https links"; then
  say "FAIL  host reported the non-http link error"
  fail=$((fail + 1))
else
  say "PASS  no non-http link error"
  pass=$((pass + 1))
fi

say ""
say "$pass passed, $fail failed"
[ "$fail" -eq 0 ]
