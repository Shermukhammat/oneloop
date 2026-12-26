#!/bin/sh
# Tells the office what this chat does. When the office is off, the chat goes
# on without it.
url=@SEND_URL@
cd "$CLAUDE_PROJECT_DIR/.claude/office" || exit 0
# Windows is slow to say that nothing listens on localhost's IPv6 address, so
# curl waits only 20 ms before it tries the other one.
curl -sf -m 4 --happy-eyeballs-timeout-ms 20 -H @headers.txt \
  -H 'Content-Type: application/json' --data-binary @- "$url" 2>/dev/null
exit 0
