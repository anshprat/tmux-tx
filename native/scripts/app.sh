#!/bin/sh
# Build txdeck.app (txn as a Mac app) and put it in ~/Applications (or
# $TXN_APP_DIR), so Spotlight, Launchpad and the Dock can start it without a
# terminal. Spotlight shows a stock (Texas Instruments) for "txn", so the app
# is named txdeck; the executable inside stays txn.
#
# Always a normal build: an automation build writes its files relative to
# the working directory, and an app starts in /, so it would stop at once.
set -e
here="$(cd "$(dirname "$0")/.." && pwd)"
dest="${TXN_APP_DIR:-$HOME/Applications}"
cd "$here"
sh scripts/native.sh build --yes -Dautomation=false
# Package in a temp folder: Spotlight indexes the repo, and a second app
# there would show up next to the installed one.
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
sh scripts/native.sh package --target macos --signing adhoc --output "$tmp/txdeck.app"
mkdir -p "$dest"
rm -rf "$dest/txdeck.app.new"
ditto "$tmp/txdeck.app" "$dest/txdeck.app.new"
rm -rf "$dest/txdeck.app"
mv "$dest/txdeck.app.new" "$dest/txdeck.app"
# Tell LaunchServices and Spotlight now, not at the next scan.
lsregister=/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister
[ -x "$lsregister" ] && "$lsregister" -f "$dest/txdeck.app" || true
mdimport "$dest/txdeck.app" 2>/dev/null || true
# The app used to be txn.app: remove that copy, so Spotlight shows one app.
if [ -d "$dest/txn.app" ]; then
  [ -x "$lsregister" ] && "$lsregister" -u "$dest/txn.app" || true
  rm -rf "$dest/txn.app"
fi
echo "txdeck.app is in $dest. Start it with Cmd+Space, txdeck."
echo "A txn that is running now keeps the old app until you quit it."
