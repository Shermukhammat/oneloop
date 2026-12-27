#!/bin/sh
# Waits for an order from the office while this chat has nothing to do. It
# costs no tokens. Claude Code runs it after each turn, and wakes the chat with
# the order when it exits with 2.
url=@WAIT_URL@
cd "$CLAUDE_PROJECT_DIR/.claude/office" || exit 0
session=$(grep -o '"session_id" *: *"[^"]*"' | head -n 1 | cut -d '"' -f 4)
[ -n "$session" ] || exit 0
body="{\"session\":\"$session\",\"waiter\":\"$(date +%s).$$\"}"
line='
'
pause=5
# It ends with the Claude Code that reads what it prints. On Windows it can't
# see which program started it.
while printf ' ' 2>/dev/null; do
  reply=$(curl -s -m 75 -H @headers.txt -H 'Content-Type: application/json' \
    -d "$body" -w '\n%{http_code}' "$url" 2>/dev/null)
  case ${reply##*"$line"} in
    200)
      printf '%s\n' "${reply%"$line"*}" >&2
      exit 2
      ;;
    204) pause=5 ;;
    000 | 408 | 429 | 5*)
      # The office is down: ask again, less and less often.
      sleep "$pause"
      [ "$pause" -ge 60 ] || pause=$((pause * 2))
      ;;
    # This chat gets no orders any more.
    *) exit 0 ;;
  esac
done
exit 0
