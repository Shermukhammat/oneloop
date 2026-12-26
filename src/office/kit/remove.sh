#!/bin/sh
# Takes the office out of this folder again. Run it from the folder:
#   sh .claude/office/remove.sh
cd "$(dirname "$0")/../.." || exit 1
if python3 -I -c '' 2>/dev/null; then
  join() { python3 -I .claude/office/join.py remove "$1" "$2"; }
elif node -e '' 2>/dev/null; then
  join() { node .claude/office/join.js remove "$1" "$2"; }
else
  echo 'This needs python3 or node.' >&2
  exit 1
fi
join .claude/settings.local.json .claude/office/settings.json || exit 1
join .mcp.json .claude/office/mcp.json || exit 1
rm -rf .claude/skills/office .claude/office
rmdir .claude/skills .claude 2>/dev/null
echo 'The office is out of this folder. Disconnect it on the office page too, so its key stops working.'
