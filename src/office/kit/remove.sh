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
# Windows may keep a folder that a program stands in or has a file of, and a
# shell keeps its script open. So a shell without a script deletes this one. A
# chat that waits for orders stands there, until it asks again and has no key.
exec sh -c '
  rm -f .claude/office/headers.*
  tries=0
  until rm -rf .claude/skills/office .claude/office 2>/dev/null; do
    tries=$((tries + 1))
    case $tries in
      1) echo "A Claude Code chat still uses the files here. This takes a minute at most." ;;
      20)
        echo "Close the Claude Code chats of this folder, then delete .claude/office." >&2
        exit 1
        ;;
    esac
    sleep 4
  done
  rmdir .claude/skills .claude 2>/dev/null
  echo "The office is out of this folder. Disconnect it on the office page too, so its key stops working."
'
