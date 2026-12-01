#!/usr/bin/env bash
# Read-mode line numbers, wrap on/off and horizontal scrolling, plus a save
# that does not report a bogus failure. Drives a real TUI in tmux.
#
#   ./test/e2e-read.sh
#   KEEP=1 ./test/e2e-read.sh     # leave the tmux session alive
set -uo pipefail

ROOT=$(cd "$(dirname "$0")/.." && pwd)
BASE=/tmp/opencode/ofb-e2e-read
FIX="$BASE/proj"
XDG="$BASE/config"
SESSION=ofb-e2e-read
OPENCODE_BIN=${OPENCODE_BIN:-opencode}
pass=0
fail=0

say() { printf '%s\n' "$*"; }
cap() { tmux capture-pane -p -t "$SESSION" 2>/dev/null; }
send() { tmux send-keys -t "$SESSION" "$@"; }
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
refute() {
  local name="$1" pattern="$2"
  if cap | grep -q -- "$pattern"; then
    say "FAIL  $name  (unexpected: $pattern)"
    fail=$((fail + 1))
  else
    say "PASS  $name"
    pass=$((pass + 1))
  fi
}
wait_for() {
  local pattern="$1" tries="${2:-40}"
  for _ in $(seq 1 "$tries"); do cap | grep -q -- "$pattern" && return 0; sleep 0.25; done
  return 1
}
click() {
  local col=$1 row=$2 hex
  hex=$(python3 - "$col" "$row" <<'PY'
import sys
col, row = int(sys.argv[1]), int(sys.argv[2])
for button in (0, 3):
    print(*(f"{byte:02x}" for byte in [0x1b, ord("["), ord("M"), 32 + button, 32 + col, 32 + row]))
PY
)
  # shellcheck disable=SC2086
  send -H $hex
}
at() {
  # Prints "row col" (1-based) of the first match of $1 in the captured screen.
  cap > "$BASE/screen.txt"
  python3 - "$BASE/screen.txt" "$1" "${2:-1}" <<'PY'
import sys
path, needle, nth = sys.argv[1], sys.argv[2], int(sys.argv[3])
seen = 0
for row, line in enumerate(open(path, encoding="utf-8"), 1):
    at = line.find(needle)
    if at >= 0:
        seen += 1
        if seen == nth:
            print(row, at + 1)
            break
PY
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
mkdir -p "$FIX" "$XDG/opencode"
python3 - "$FIX" <<'PY'
import sys
long = "START " + "".join(f"{i:03d}" for i in range(1, 80)) + " END"
open(sys.argv[1] + "/long.ts", "w").write(long + "\nshort\n")
PY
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

say "== open the long file"
send C-x f
wait_for "Explorer" || true
send Enter
sleep 1.5
expect "file opens in the editor" "editing"

say "== switch to read mode through the footer"
read -r row col < <(at "typescript" 1)
if [ -z "${row:-}" ]; then say "FAIL  footer not found"; exit 1; fi
click $((col - 5)) "$row"
sleep 1
expect "footer says read" "read  typescript"
expect "read mode shows line numbers" " 1 START"

say "== wrap on keeps line numbers aligned"
send w
sleep 1
expect "footer says wrap" "wrap"
expect "the heading line keeps its number" " 1 START"

say "== wrap off and scroll to the end"
send w
wait_for "nowrap" 20 || true
sleep 0.6
cap > "$BASE/screen.txt"
read -r row col < <(python3 - "$BASE/screen.txt" <<'PY'
import sys
for row, line in enumerate(open(sys.argv[1], encoding="utf-8"), 1):
    if "±0 changes" not in line:
        continue
    runs, start = [], None
    for index, char in enumerate(line):
        if char in "█░":
            if start is None:
                start = index
        elif start is not None:
            runs.append((start, index - 1))
            start = None
    if start is not None:
        runs.append((start, len(line) - 1))
    if runs:
        first, last = max(runs, key=lambda run: run[1] - run[0])
        print(row, last + 1)
        break
PY
)
if [ -z "${row:-}" ]; then say "FAIL  horizontal scrollbar row not found"; exit 1; fi
# The editor's hbar shares this row; click two cells before its end.
click $((col - 2)) "$row"
sleep 1
expect "horizontal scroll reaches END" "079 END"
expect "line numbers stay pinned while scrolling" " 1 "

say "== save does not report a bogus failure"
read -r row col < <(at "typescript" 1)
click $((col - 5)) "$row"
sleep 0.8
click 60 4
sleep 0.4
send Z
sleep 0.4
send C-s
sleep 1
expect "save reports success" "Saved long.ts"
refute "save does not report Maximum call stack" "Maximum call stack"

say ""
say "$pass passed, $fail failed"
[ "$fail" -eq 0 ]
