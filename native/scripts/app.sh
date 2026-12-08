#!/bin/sh
# Build txn.app and put it in ~/Applications (or $TXN_APP_DIR), so
# Spotlight, Launchpad and the Dock can start txn without a terminal.
#
# Always a normal build: an automation build writes its files relative to
# the working directory, and an app starts in /, so it would stop at once.
set -e
here="$(cd "$(dirname "$0")/.." && pwd)"
dest="${TXN_APP_DIR:-$HOME/Applications}"
cd "$here"
sh scripts/native.sh build --yes -Dautomation=false
# Package in a temp folder: Spotlight indexes the repo, and a second txn.app
# there would show up next to the installed one.
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
sh scripts/native.sh package --target macos --signing adhoc --output "$tmp/txn.app"
mkdir -p "$dest"
rm -rf "$dest/txn.app.new"
ditto "$tmp/txn.app" "$dest/txn.app.new"
rm -rf "$dest/txn.app"
mv "$dest/txn.app.new" "$dest/txn.app"
# Tell LaunchServices and Spotlight now, not at the next scan.
lsregister=/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister
[ -x "$lsregister" ] && "$lsregister" -f "$dest/txn.app" || true
mdimport "$dest/txn.app" 2>/dev/null || true
echo "txn.app is in $dest. Start it with Cmd+Space, txn."
echo "A txn that is running now keeps the old app until you quit it."
