#!/bin/sh
# Connects this folder's Claude Code to an office. It writes only into this
# folder: .mcp.json, .claude/settings.local.json, .claude/office and
# .claude/skills/office. To undo it, run: sh .claude/office/remove.sh

stop() {
  printf 'Not connected. %s\n' "$*" >&2
  exit 1
}

# Everything stands in a function, so a download that breaks off runs nothing.
main() {
  base=@BASE@
  code=@CODE@
  project=@PROJECT@

  here=$(pwd -P)
  home=$(cd "${HOME:-/}" 2>/dev/null && pwd -P)
  if [ "$here" = / ] || [ "$here" = "$home" ]; then
    stop 'Go to the folder of your project first, then run the command again.'
  fi
  [ -w . ] || stop 'You may not write into this folder.'

  join=
  if [ -s .mcp.json ] || [ -s .claude/settings.local.json ]; then
    if python3 -I -c '' 2>/dev/null; then
      join='python3 -I .claude/office/join.py'
    elif node -e '' 2>/dev/null; then
      join='node .claude/office/join.js'
    else
      stop 'This folder has settings for Claude Code already. Adding to them needs python3 or node.'
    fi
  fi

  # A folder that this office connected before gives its old key back.
  old=
  if [ -s .claude/office/headers.txt ] &&
    grep -qF "'$base/api/office/hooks'" .claude/office/send.sh 2>/dev/null; then
    old='-H @.claude/office/headers.txt'
  fi

  umask 077
  mkdir -p .claude/office .claude/skills/office || stop 'Could not make .claude/office.'
  printf '*\n' > .claude/office/.gitignore
  printf '*\n' > .claude/skills/office/.gitignore

  cat > .claude/office/send.sh <<'OFFICE_FILE'
@SEND@
OFFICE_FILE
  cat > .claude/office/wait.sh <<'OFFICE_FILE'
@WAIT@
OFFICE_FILE
  cat > .claude/office/remove.sh <<'OFFICE_FILE'
@REMOVE@
OFFICE_FILE
  cat > .claude/office/join.py <<'OFFICE_FILE'
@JOIN_PY@
OFFICE_FILE
  cat > .claude/office/join.js <<'OFFICE_FILE'
@JOIN_JS@
OFFICE_FILE
  cat > .claude/skills/office/SKILL.md <<'OFFICE_FILE'
@SKILL@
OFFICE_FILE
  cat > .claude/office/mcp.json <<'OFFICE_FILE'
@MCP@
OFFICE_FILE
  cat > .claude/office/settings.json <<'OFFICE_FILE'
@SETTINGS@
OFFICE_FILE

  if [ -n "$join" ]; then
    { $join check .claude/settings.local.json .claude/office/settings.json &&
      $join check .mcp.json .claude/office/mcp.json; } ||
      stop 'Then run the command again.'
  fi

  # The command's code becomes the folder's key. It works once.
  key=$(curl -fsS $old -X POST "$base/api/office/setup/$code") ||
    stop 'Copy a new command from the office page.'
  printf 'Authorization: Bearer %s\n' "$key" > .claude/office/headers.txt
  printf '{"Authorization":"Bearer %s"}\n' "$key" > .claude/office/headers.json

  if [ -n "$join" ]; then
    $join add .claude/settings.local.json .claude/office/settings.json ||
      stop 'Then run a new command.'
    $join add .mcp.json .claude/office/mcp.json ||
      stop 'Then run a new command.'
  else
    cp .claude/office/settings.json .claude/settings.local.json
    cp .claude/office/mcp.json .mcp.json
  fi

  # Keeps these files out of the project's commits, unless it has them already.
  exclude=$(git rev-parse --git-path info/exclude 2>/dev/null)
  if [ -n "$exclude" ]; then
    prefix=$(git rev-parse --show-prefix 2>/dev/null)
    mkdir -p "$(dirname "$exclude")"
    for file in .mcp.json .claude/settings.local.json; do
      if ! git ls-files --error-unmatch "$file" >/dev/null 2>&1 &&
        ! git check-ignore -q "$file" 2>/dev/null; then
        printf '/%s%s\n' "$prefix" "$file" >> "$exclude"
      fi
    done
  fi

  printf '%s on %s' "$(basename "$here")" "$(uname -n)" |
    curl -fsS -o /dev/null -H @.claude/office/headers.txt -H 'Content-Type: text/plain' \
      --data-binary @- "$base/api/office/connected" ||
    stop 'The office did not answer. Run a new command.'

  printf 'Connected to the office of %s.\n\n' "$project"
  printf '1. Open a new Claude Code chat in this folder.\n'
  printf '2. Type /office and what you want done.\n'
}

main
