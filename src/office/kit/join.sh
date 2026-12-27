#!/bin/sh
# Runs join.py or join.js, whichever this computer can. Windows has a "python3"
# that only offers to install one, so each is tried first.
here=$(dirname "$0")
for python in python3 python; do
  if "$python" -I -c '' 2>/dev/null; then
    exec "$python" -I "$here/join.py" "$@"
  fi
done
if node -e '' 2>/dev/null; then
  exec node "$here/join.js" "$@"
fi
echo 'Changing the settings of Claude Code in this folder needs Python 3 or Node. Install one first.' >&2
exit 1
