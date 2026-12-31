#!/bin/bash
# SPDX-License-Identifier: Apache-2.0
# Uninstall Magis from this Mac. Double-click it in the Finder (or run it in Terminal).
# Everything is moved to the Trash, so it can be put back. Your projects, and Magis's settings and
# Enterprise accounts in ~/.magis, are kept unless you choose to remove them.
set -u
app="/Applications/Magis Desktop.app"
[[ -d "$app" ]] || app="$HOME/Applications/Magis Desktop.app"
engine="$HOME/Library/Application Support/com.magis.desktop"
caches="$HOME/Library/Caches/com.magis.desktop"
webdata="$HOME/Library/WebKit/com.magis.desktop"

trash() { [[ -e "$1" ]] && osascript -e "tell application \"Finder\" to delete POSIX file \"$1\"" >/dev/null && echo "  Moved to the Trash: $1"; }

echo "Uninstall Magis"
echo
if [[ ! -d "$app" ]] && [[ ! -e "$engine" ]]; then echo "Magis isn't installed in Applications."; read -r -p "Press Return to close." _; exit 0; fi
osascript -e 'quit app "Magis Desktop"' >/dev/null 2>&1
read -r -p "Move Magis and its engine (Python and GDAL, in Application Support) to the Trash? [y/N] " a
[[ "$a" =~ ^[Yy] ]] || { echo "Nothing was changed."; exit 0; }
trash "$app"; trash "$engine"; trash "$caches"; trash "$webdata"
echo
if [[ -d "$HOME/.magis" ]]; then
  read -r -p "Also move your Magis settings, recent projects and local Enterprise accounts (~/.magis) to the Trash? [y/N] " b
  [[ "$b" =~ ^[Yy] ]] && trash "$HOME/.magis" || echo "  Kept ~/.magis"
fi
# model API keys Magis and Magis Enterprise saved in the login Keychain
n=0
for s in "Magis" "Magis Enterprise AI"; do
  while security delete-generic-password -s "$s" >/dev/null 2>&1; do n=$((n+1)); done
done
[[ $n -gt 0 ]] && echo "  Removed $n saved API key(s) from the Keychain"
echo
echo "Magis is uninstalled. Your projects were not touched. Empty the Trash to free the space."
read -r -p "Press Return to close." _
