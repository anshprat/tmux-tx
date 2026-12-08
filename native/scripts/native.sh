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
#
# The copy in .sdk/ also gets our SDK patches (patches/*.patch). A new SDK
# version or a changed patch makes a fresh copy. A patch that no longer
# applies stops the build.
set -e
here="$(cd "$(dirname "$0")/.." && pwd)"
cli="$here/node_modules/@native-sdk/cli"
if [ ! -d "$cli" ]; then
  echo "native.sh: the Native SDK is not installed. Run: (cd native && npm ci)" >&2
  exit 1
fi
version="$(node -p "require('$cli/package.json').version")"
stamp="$version $(cat "$here"/patches/*.patch 2>/dev/null | shasum | cut -c1-12)"
if [ "$(cat "$here/.sdk/.version" 2>/dev/null)" != "$stamp" ]; then
  rm -rf "$here/.sdk"
  mkdir -p "$here/.sdk"
  (cd "$cli" && tar cf - --exclude node_modules .) | (cd "$here/.sdk" && tar xf -)
  for p in "$here"/patches/*.patch; do
    [ -f "$p" ] || continue
    if ! patch -d "$here/.sdk" -p1 --forward --quiet < "$p"; then
      echo "native.sh: $p does not apply to Native SDK $version" >&2
      rm -rf "$here/.sdk"
      exit 1
    fi
  done
  echo "$stamp" > "$here/.sdk/.version"
fi
bin="$(ls -d "$here"/node_modules/@native-sdk/cli-*/bin/native 2>/dev/null | head -1)"
if [ -z "$bin" ]; then
  echo "native.sh: no Native SDK binary for this platform in node_modules/@native-sdk" >&2
  exit 1
fi
# The SDK's default trace level ("events") prints a line for every runtime
# event (frames, timers, pointer moves) to stdout. Build txn with traces off
# unless the caller picks a level, e.g. `npm run build -- -Dtrace=events`.
case "${1:-}" in
  build|dev)
    case " $* " in
      *" -Dtrace="*) ;;
      *) set -- "$@" -Dtrace=off ;;
    esac
    ;;
esac
PATH="$HOME/.native/toolchains/zig-0.16.0:$PATH" NATIVE_SDK_PATH="$here/.sdk" exec "$bin" "$@"
