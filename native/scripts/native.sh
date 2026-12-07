#!/bin/sh
# Run the Native SDK CLI from node_modules.
#
# Two fixes for running it from a project's node_modules (both found on
# @native-sdk/cli 0.11.1 with Node 24):
#   1. Node refuses to strip types from .ts files under node_modules, and the
#      SDK's build scripts are .ts. So keep a copy of the SDK in .sdk/ and
#      point the CLI at it (NATIVE_SDK_PATH). build.zig.zon uses .sdk too.
#   2. The terminal build runs `zig env` from PATH. Put the Zig the CLI
#      downloads (~/.native/toolchains) on PATH.
set -e
here="$(cd "$(dirname "$0")/.." && pwd)"
cli="$here/node_modules/@native-sdk/cli"
if [ ! -d "$cli" ]; then
  echo "native.sh: the Native SDK is not installed. Run: (cd native && npm ci)" >&2
  exit 1
fi
version="$(node -p "require('$cli/package.json').version")"
if [ "$(cat "$here/.sdk/.version" 2>/dev/null)" != "$version" ]; then
  rm -rf "$here/.sdk"
  mkdir -p "$here/.sdk"
  (cd "$cli" && tar cf - --exclude node_modules .) | (cd "$here/.sdk" && tar xf -)
  echo "$version" > "$here/.sdk/.version"
fi
bin="$(ls -d "$here"/node_modules/@native-sdk/cli-*/bin/native 2>/dev/null | head -1)"
if [ -z "$bin" ]; then
  echo "native.sh: no Native SDK binary for this platform in node_modules/@native-sdk" >&2
  exit 1
fi
PATH="$HOME/.native/toolchains/zig-0.16.0:$PATH" NATIVE_SDK_PATH="$here/.sdk" exec "$bin" "$@"
