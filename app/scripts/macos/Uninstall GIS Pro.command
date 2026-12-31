#!/bin/bash
# SPDX-License-Identifier: Apache-2.0
# Uninstall GIS Pro from this Mac. Double-click it in the Finder (or run it in Terminal).
# Everything is moved to the Trash, so it can be put back. Your projects, and GIS Pro's settings and
# Enterprise accounts in ~/.gispro, are kept unless you choose to remove them.
set -u
app="/Applications/GIS Pro.app"
[[ -d "$app" ]] || app="$HOME/Applications/GIS Pro.app"
engine="$HOME/Library/Application Support/com.gispro.desktop"
caches="$HOME/Library/Caches/com.gispro.desktop"
webdata="$HOME/Library/WebKit/com.gispro.desktop"

trash() { [[ -e "$1" ]] && osascript -e "tell application \"Finder\" to delete POSIX file \"$1\"" >/dev/null && echo "  Moved to the Trash: $1"; }

echo "Uninstall GIS Pro"
echo
if [[ ! -d "$app" ]] && [[ ! -e "$engine" ]]; then echo "GIS Pro isn't installed in Applications."; read -r -p "Press Return to close." _; exit 0; fi
osascript -e 'quit app "GIS Pro"' >/dev/null 2>&1
read -r -p "Move GIS Pro and its engine (Python and GDAL, in Application Support) to the Trash? [y/N] " a
[[ "$a" =~ ^[Yy] ]] || { echo "Nothing was changed."; exit 0; }
trash "$app"; trash "$engine"; trash "$caches"; trash "$webdata"
echo
if [[ -d "$HOME/.gispro" ]]; then
  read -r -p "Also move your GIS Pro settings, recent projects and local Enterprise accounts (~/.gispro) to the Trash? [y/N] " b
  [[ "$b" =~ ^[Yy] ]] && trash "$HOME/.gispro" || echo "  Kept ~/.gispro"
fi
# model API keys GIS Pro and GIS Pro Enterprise saved in the login Keychain
n=0
for s in "GIS Pro" "GIS Pro Enterprise AI"; do
  while security delete-generic-password -s "$s" >/dev/null 2>&1; do n=$((n+1)); done
done
[[ $n -gt 0 ]] && echo "  Removed $n saved API key(s) from the Keychain"
echo
echo "GIS Pro is uninstalled. Your projects were not touched. Empty the Trash to free the space."
read -r -p "Press Return to close." _
