#!/usr/bin/env bash
# Hovering a truncated explorer label scrolls it so the whole name can be read.
# Drives a real TUI in tmux; requires tmux, git and an opencode binary.
#
#   ./test/e2e-marquee.sh
#   KEEP=1 ./test/e2e-marquee.sh     # leave the tmux session alive
set -uo pipefail

ROOT=$(cd "$(dirname "$0")/.." && pwd)
BASE=/tmp/opencode/ofb-e2e-marquee
FIX="$BASE/proj"
XDG="$BASE/config"
SESSION=ofb-e2e-marquee
OPENCODE_BIN=${OPENCODE_BIN:-opencode}
LONG=pasta-com-um-nome-enorme-que-nao-cabe-na-coluna
pass=0
fail=0

say() { printf '%s\n' "$*"; }
cap() { tmux capture-pane -p -t "$SESSION" 2>/dev/null; }
send() { tmux send-keys -t "$SESSION" "$@"; }
row_of() { cap | grep -n -- "$1" | head -1 | cut -d: -f1; }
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

# X10 mouse report straight into the pane's input. Button 3 is a release with
# no button held, which OpenTUI reads as a move (hover) event.
mouse() {
  local button=$1 col=$2 row=$3 hex
  hex=$(python3 - "$button" "$col" "$row" <<'PY'
import sys
button, col, row = int(sys.argv[1]), int(sys.argv[2]), int(sys.argv[3])
event = [0x1b, ord("["), ord("M"), 32 + button, 32 + col, 32 + row]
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
mkdir -p "$FIX/$LONG" "$XDG/opencode"
printf 'x\n' > "$FIX/$LONG/file.ts"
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

say "== open the browser"
send C-x f
for _ in $(seq 1 40); do cap | grep -q "Explorer" && break; sleep 0.25; done
expect "browser opens" "Explorer"
expect "long name is truncated when idle" "pasta-com-um-nome-e..."
row=$(row_of "pasta-com-um-nome")
if [ -z "$row" ]; then
  say "FAIL  long row not found"
  exit 1
fi

say "== hover the truncated row"
mouse 3 6 "$row"
sleep 1.5
expect "label scrolls to the hidden middle" "enorme-que-nao-cabe"

say "== leave the row and the label resets"
mouse 3 150 20
sleep 0.8
expect "label goes back to the truncated form" "pasta-com-um-nome-e..."
if cap | sed -n "${row}p" | grep -q -- "· pasta"; then
  say "FAIL  marquee kept running after the pointer left"
  fail=$((fail + 1))
else
  say "PASS  marquee stops after the pointer leaves"
  pass=$((pass + 1))
fi

say ""
say "$pass passed, $fail failed"
[ "$fail" -eq 0 ]
