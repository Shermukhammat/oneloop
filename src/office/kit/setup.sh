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

  # A folder with settings for Claude Code keeps them, next to the office's.
  join=
  if [ -s .mcp.json ] || [ -s .claude/settings.local.json ]; then
    join='sh .claude/office/join.sh'
  fi

  # A folder that this office connected before gives its old key back.
  old=
  if [ -s .claude/office/headers.txt ] &&
    grep -qF "'$base/api/office/hooks'" .claude/office/send.sh 2>/dev/null; then
    old='-H @.claude/office/headers.txt'
  fi

  umask 077
  mkdir -p .claude/office .claude/skills/office || stop 'You may not write into this folder.'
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
  cat > .claude/office/join.sh <<'OFFICE_FILE'
@JOIN_SH@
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
  cat > .claude/office/settings.json <<'OFFICE_FILE'
@SETTINGS@
OFFICE_FILE

  # Claude Code has a shell print the key, and on Windows cmd.exe. They start in
  # this folder. But cmd.exe can't when Windows reaches the folder over the
  # network, as it does with the folders of WSL. Then it needs the whole path.
  headers='.claude\\office\\headers.json'
  place=$(wslpath -w "$here" 2>/dev/null || cygpath -w "$here" 2>/dev/null)
  case $place in
    '\\'*)
      place=$(printf '%s' "$place" | sed 's/\\/\\\\/g')
      headers="\\\"$place\\\\$headers\\\""
      ;;
  esac
  # The key itself stays out of this file, because people commit it.
  cat > .claude/office/mcp.json <<OFFICE_FILE
{
  "mcpServers": {
    "office": {
      "type": "http",
      "url": "$base/mcp/office",
      "headersHelper": "cat .claude/office/headers.json || type $headers"
    }
  }
}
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

  # An agent file with a list of tools gives its agent no others.
  for agent in .claude/agents/*.md; do
    if grep -q '^tools:' "$agent" 2>/dev/null && ! grep -q mcp__office "$agent"; then
      printf '\nSome agents in .claude/agents have a list of tools. Add mcp__office__create_task\n'
      printf 'to it, so that they can add tasks. An agent that leads a team needs mcp__office.\n'
      break
    fi
  done
}

main
