#!/bin/sh
# Tells the office what this chat does. When the office is off, the chat goes
# on without it.
url=@SEND_URL@
cd "$(dirname "$0")" || exit 0
curl -sf -m 4 -H @headers.txt -H 'Content-Type: application/json' \
  --data-binary @- "$url" 2>/dev/null
exit 0
