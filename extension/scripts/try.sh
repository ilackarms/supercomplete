#!/bin/bash
# Prepares the example, with its own VS Code profile in a temporary folder. A chat then opens it.
# Your normal profile, settings and extensions are not used or changed.
set -euo pipefail

HERE="$(cd "$(dirname "$0")/.." && pwd -P)"
ROOT="$(cd "$HERE/.." && pwd -P)"
TMP_ROOT="$(cd "${TMPDIR:-/tmp}" && pwd -P)"
# Keep these names short. macOS limits the length of the path of a socket.
BASE="$TMP_ROOT/${SUPERCOMPLETE_TRY:-sc-try}"
PORTABLE="$BASE/p"
PROFILE="$PORTABLE/user-data"
SESSIONS="$BASE/sessions"
SESSION="$SESSIONS/rate-limit"
PAIR_HOME="$BASE/h"

usage() {
  echo "Usage: scripts/try.sh open    prepare the example, and print the command for your chat"
  echo "       scripts/try.sh reset   start the example again, without your code and the conversation"
  echo "       scripts/try.sh clean   delete the temporary profile and the example"
  exit 2
}

find_code() {
  if [ -n "${CODE_BIN:-}" ]; then echo "$CODE_BIN"; return; fi
  local app="/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code"
  if [ -x "$app" ]; then echo "$app"; return; fi
  command -v code || { echo "VS Code not found. Set CODE_BIN." >&2; exit 1; }
}

# The profile folder appears in the command line of every process of the window.
is_open() {
  pgrep -f -- "--user-data-dir[= ]$PROFILE" >/dev/null
}

# The program that makes the package needs "styleText" of node:util. Node.js has it since 20.12.
check_node() {
  command -v node >/dev/null || { echo "Node.js not found. Install version 20.12 or newer." >&2; exit 1; }
  node -e 'process.exit(require("util").styleText ? 0 : 1)' ||
    { echo "This needs Node.js 20.12 or newer. $(command -v node) is $(node -v)." >&2; exit 1; }
}

build() {
  cd "$HERE"
  [ -d node_modules ] || npm ci --no-fund --no-audit
  npm run --silent package -- --out "$BASE/supercomplete.vsix" >/dev/null
}

prepare() {
  mkdir -p "$PROFILE/User" "$SESSIONS"
  mkdir -p -m 700 "$PAIR_HOME" "$PAIR_HOME/bin"
  touch "$BASE/.sc-try"
  if [ ! -d "$SESSION" ]; then
    cp -R "$ROOT/examples/rate-limit" "$SESSION"
    for repo in gateway agent; do
      git -C "$SESSION/$repo" init -q
      git -C "$SESSION/$repo" add -A
      git -C "$SESSION/$repo" -c user.name=Example -c user.email=example@localhost -c commit.gpgsign=false \
        -c core.hooksPath=/dev/null commit -q -m "Start of the example"
    done
  fi
  if [ ! -f "$PROFILE/User/settings.json" ]; then
    cat > "$PROFILE/User/settings.json" <<JSON
{
  "security.workspace.trust.enabled": false,
  "telemetry.telemetryLevel": "off",
  "update.mode": "none",
  "extensions.autoUpdate": false,
  "workbench.startupEditor": "none",
  "supercomplete.sessionsFolder": "$SESSIONS"
}
JSON
  fi
  # A separate --user-data-dir is not enough. VS Code also writes to ~/.vscode, ~/.vscode-shared
  # and ~/.copilot. Portable mode and COPILOT_HOME move those into the temporary folder.
  cat > "$BASE/code" <<SH
#!/bin/sh
unset VSCODE_IPC_HOOK_CLI ELECTRON_RUN_AS_NODE NODE_OPTIONS
export VSCODE_PORTABLE="$PORTABLE" COPILOT_HOME="$BASE/copilot"
export SUPERCOMPLETE_HOME="$PAIR_HOME" SUPERCOMPLETE_CODE="$BASE/code"
exec "$(find_code)" --user-data-dir "$PROFILE" --extensions-dir "$PORTABLE/extensions" --sync off --skip-welcome --skip-release-notes "\$@"
SH
  # The extension writes this command again when the window opens. This one is for the first time.
  cat > "$PAIR_HOME/bin/pair" <<SH
#!/bin/sh
export SUPERCOMPLETE_HOME="$PAIR_HOME" SUPERCOMPLETE_CODE="$BASE/code"
exec node "$PAIR_HOME/bin/pair.js" "\$@"
SH
  cp "$HERE/out/pair.js" "$PAIR_HOME/bin/pair.js"
  chmod 700 "$BASE/code" "$PAIR_HOME/bin/pair"
  "$BASE/code" --install-extension "$BASE/supercomplete.vsix" --force >/dev/null 2>&1
}

remove() {
  if is_open; then
    echo "The example window is still open. Quit that VS Code (Cmd+Q in that window), then run this again." >&2
    exit 1
  fi
  [ -f "$BASE/.sc-try" ] || { echo "There is nothing to delete."; exit 0; }
  rm -rf "$1"
}

case "${1:-}" in
  open)
    if ! is_open; then
      check_node
      mkdir -p "$BASE"
      build
      prepare
    fi
    echo "The example is ready. This command opens it:"
    echo
    echo "$PAIR_HOME/bin/pair start $SESSION"
    echo
    echo "To let a chat lead, start Claude Code in $SESSION and paste this:"
    echo
    echo "I am ready to code. Read $ROOT/skills/pair/SKILL.md and follow it. The session folder $SESSION exists. Use the command $PAIR_HOME/bin/pair, and not the one in ~/.supercomplete."
    ;;
  reset)
    remove "$SESSION"
    echo "The next \"open\" starts from the beginning."
    ;;
  clean)
    remove "$BASE"
    echo "Deleted the temporary folder."
    ;;
  *) usage ;;
esac
