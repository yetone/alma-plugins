#!/usr/bin/env bash
set -euo pipefail
SRC="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DEST="${1:-$HOME/.config/alma/plugins/alma-bridge-manager}"
echo "Installing Alma Bridge Manager from $SRC to $DEST"
mkdir -p "$DEST"
for item in manifest.json main.mjs icon.svg README.md LICENSE package.json lib bridges scripts; do
  if [ -e "$SRC/$item" ]; then
    cp -R "$SRC/$item" "$DEST/"
  fi
done
echo "Files copied to $DEST"
echo "Restart Alma or open Settings -> Plugins -> Refresh to activate."
