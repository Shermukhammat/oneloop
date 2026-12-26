#!/bin/sh
# Takes the office out of this folder again. Run it from the folder:
#   sh .claude/office/remove.sh
cd "$(dirname "$0")/../.." || exit 1
take_out() {
  if cmp -s "$1" "$2"; then
    rm "$1"
  else
    sh .claude/office/join.sh remove "$1" "$2"
  fi
}
take_out .claude/settings.local.json .claude/office/settings.json || exit 1
take_out .mcp.json .claude/office/mcp.json || exit 1
rm -rf .claude/skills/office .claude/office
rmdir .claude/skills .claude 2>/dev/null
echo 'The office is out of this folder. Disconnect it on the office page too, so its key stops working.'
