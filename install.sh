#!/bin/bash
# Installs the VS Code extension and the "pair" skill for Claude Code.
#   ./install.sh                 the extension of the latest release
#   ./install.sh <file.vsix>     an extension that you built
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd -P)"
RELEASE="https://github.com/ilackarms/supercomplete/releases/latest/download/supercomplete.vsix"
SKILL="${CLAUDE_CONFIG_DIR:-$HOME/.claude}/skills/pair"

fail() { echo "$1" >&2; exit 1; }

find_code() {
  if [ -n "${CODE_BIN:-}" ]; then echo "$CODE_BIN"; return; fi
  local place
  for place in "/Applications/Visual Studio Code.app" "$HOME/Applications/Visual Studio Code.app"; do
    if [ -x "$place/Contents/Resources/app/bin/code" ]; then echo "$place/Contents/Resources/app/bin/code"; return; fi
  done
  command -v code || fail "VS Code not found. Install it, or name its command: CODE_BIN=<path> ./install.sh"
}

CODE="$(find_code)"
if [ -f "$SKILL/SKILL.md" ] && ! grep -q "supercomplete" "$SKILL/SKILL.md"; then
  fail "You already have another skill in $SKILL. Move it, and run this again."
fi

if [ $# -gt 0 ]; then
  VSIX="$1"
  [ -f "$VSIX" ] || fail "There is no file $VSIX."
else
  TEMP="$(mktemp -d)"
  trap 'rm -rf "$TEMP"' EXIT
  VSIX="$TEMP/supercomplete.vsix"
  echo "Downloading the extension..."
  curl -fsSL -o "$VSIX" "$RELEASE" || fail "The download failed: $RELEASE"
fi

"$CODE" --install-extension "$VSIX" --force
mkdir -p "$SKILL"
cp "$HERE/skills/pair/SKILL.md" "$SKILL/SKILL.md"

echo
echo "Installed the extension, and the skill in $SKILL."
echo "Now quit VS Code and open it again one time. Then start a new Claude Code session."
