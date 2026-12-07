#!/usr/bin/env bash
# install.sh — install tx for the current user.
#
#   ./install.sh               install, then reload the tmux servers that use it
#   ./install.sh --tmux-conf   also add tx to ~/.tmux.conf (plain tmux servers)
#   ./install.sh --no-reload   install without reloading running tmux servers
#   ./install.sh --tui         also install txui, the Slack-style app (needs Node 24+)
#   ./install.sh --uninstall   remove everything install.sh added
#
# What it changes:
#   ~/.local/bin/tx                          symlink to bin/tx in this repo
#   ~/.local/bin/txui                        symlink to bin/txui (--tui only; also runs npm in tui/)
#   ~/.config/hexokit/tmux.d/20-tx.conf      symlink to tmux/tx.conf (only if HexoKit is installed)
#   ~/.tmux.conf                             one source-file line (no HexoKit, or --tmux-conf)
#
# Env: TX_BIN_DIR (default ~/.local/bin), TMUX_CONF (default ~/.tmux.conf)

set -euo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BIN_DIR="${TX_BIN_DIR:-$HOME/.local/bin}"
HK_CONF="$HOME/.config/hexokit/tmux.conf"
HK_DROPIN_DIR="$HOME/.config/hexokit/tmux.d"
HK_DROPIN="$HK_DROPIN_DIR/20-tx.conf"
TMUX_CONF="${TMUX_CONF:-$HOME/.tmux.conf}"
MARK="# tmux-tx: key bindings and hooks (added by tmux-tx/install.sh)"
SOCKDIR="${TMUX_TMPDIR:-/tmp}/tmux-$(id -u)"

ok()   { printf '  ✓ %s\n' "$*"; }
warn() { printf '  ! %s\n' "$*"; }
die()  { printf 'error: %s\n' "$*" >&2; exit 1; }

check_deps() {
  command -v tmux >/dev/null || die "tmux not found. Install it: brew install tmux"
  command -v fzf >/dev/null || die "fzf not found. Install it: brew install fzf"
  local major minor
  read -r major minor < <(tmux -V | sed -E 's/^[^0-9]*([0-9]+)\.([0-9]+).*/\1 \2/')
  if [ "$major" -lt 3 ] || { [ "$major" -eq 3 ] && [ "$minor" -lt 3 ]; }; then
    die "$(tmux -V) is too old. tx needs tmux 3.3 or newer."
  fi
  # Probe the fzf features tx uses instead of guessing version numbers.
  if ! echo x | fzf --filter x --id-nth=1 --bind 'every(1):ignore' \
      --bind 'ctrl-a:transform-footer(true)+change-preview-window(right|down)' >/dev/null 2>&1; then
    die "fzf $(fzf --version | cut -d' ' -f1) is too old. tx needs --id-nth and every(). Run: brew upgrade fzf"
  fi
  ok "tmux $(tmux -V | cut -d' ' -f2), fzf $(fzf --version | cut -d' ' -f1)"
}

# Live tmux servers: one name per line (skips dead sockets and HexoKit's daemon).
servers() {
  local sock srv
  for sock in "$SOCKDIR"/*; do
    [ -S "$sock" ] || continue
    srv="${sock##*/}"
    [ "$srv" = rk-daemon ] && continue
    tmux -L "$srv" list-sessions >/dev/null 2>&1 && printf '%s\n' "$srv"
  done
}

# Re-source each live server's own config files, if that config loads tx.conf.
reload() {
  local srv files f uses
  for srv in $(servers); do
    files="$(tmux -L "$srv" display-message -p '#{config_files}' 2>/dev/null || true)"
    uses=0
    case ",$files," in *",$HK_CONF,"*) [ -L "$HK_DROPIN" ] && uses=1 ;; esac
    case ",$files," in *",$TMUX_CONF,"*) grep -qF "$MARK" "$TMUX_CONF" 2>/dev/null && uses=1 ;; esac
    if [ "$uses" = 0 ]; then
      warn "server '$srv' does not load tx.conf (config: ${files:-none}); skipped"
      continue
    fi
    IFS=, read -ra list <<<"$files"
    for f in "${list[@]}"; do [ -f "$f" ] && tmux -L "$srv" source-file "$f"; done
    ok "reloaded tmux server '$srv'"
  done
}

# txui: the TypeScript app in tui/. Installs only its runtime package (vercel-labs/tui).
install_tui() {
  command -v node >/dev/null || die "--tui needs Node 24 or newer: node not found"
  node -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 24 ? 0 : 1)' \
    || die "--tui needs Node 24 or newer: found $(node --version)"
  command -v npm >/dev/null || die "--tui needs npm: npm not found"
  (cd "$REPO/tui" && npm ci --omit=dev --no-audit --no-fund --no-update-notifier --loglevel=error) || die "npm ci failed in $REPO/tui"
  ln -sfn "$REPO/bin/txui" "$BIN_DIR/txui"
  ok "linked $BIN_DIR/txui (node $(node --version))"
}

install() {
  local want_tmux_conf="$1" no_reload="$2" want_tui="$3"
  check_deps

  mkdir -p "$BIN_DIR"
  ln -sfn "$REPO/bin/tx" "$BIN_DIR/tx"
  ok "linked $BIN_DIR/tx"
  case ":$PATH:" in *":$BIN_DIR:"*) ;; *) warn "$BIN_DIR is not on PATH. Add it to run 'tx' from a shell." ;; esac
  [ "$want_tui" = 1 ] && install_tui

  if [ -d "$HK_DROPIN_DIR" ]; then
    ln -sfn "$REPO/tmux/tx.conf" "$HK_DROPIN"
    ok "linked HexoKit drop-in $HK_DROPIN"
  else
    want_tmux_conf=1
  fi

  if [ "$want_tmux_conf" = 1 ]; then
    if grep -qF "$MARK" "$TMUX_CONF" 2>/dev/null; then
      ok "$TMUX_CONF already loads tx.conf"
    else
      printf '\n%s\nsource-file -q "%s"\n' "$MARK" "$REPO/tmux/tx.conf" >>"$TMUX_CONF"
      ok "added a source-file line to $TMUX_CONF"
    fi
  fi

  if [ "$no_reload" = 1 ]; then
    warn "skipped reload. Reload a server with: tmux -L <server> source-file <its config file>"
  else
    reload
  fi

  printf '\nDone. Try it: run "tx", or press prefix then j inside tmux.\n'
  [ "$want_tui" = 1 ] && printf 'txui: run "txui", or press prefix then u inside tmux.\n'
  return 0
}

uninstall() {
  local srv f
  [ -L "$BIN_DIR/tx" ] && rm -f "$BIN_DIR/tx" && ok "removed $BIN_DIR/tx"
  [ -L "$BIN_DIR/txui" ] && rm -f "$BIN_DIR/txui" && ok "removed $BIN_DIR/txui"
  [ -L "$HK_DROPIN" ] && rm -f "$HK_DROPIN" && ok "removed $HK_DROPIN"
  if grep -qF "$MARK" "$TMUX_CONF" 2>/dev/null; then
    # Drop the marker line and the source-file line after it.
    awk -v mark="$MARK" '$0 == mark { skip = 2 } skip > 0 { skip--; next } { print }' "$TMUX_CONF" >"$TMUX_CONF.tx-tmp"
    mv "$TMUX_CONF.tx-tmp" "$TMUX_CONF"
    ok "removed the tx lines from $TMUX_CONF"
  fi

  # Reloading a config does not remove hooks, keys or options it once set, so
  # undo them on every live server, then re-source the server's own config.
  for srv in $(servers); do
    for sb in $(tmux -L "$srv" list-panes -a -F '#{@tx_sidebar} #{pane_id}' | awk '$1 == 1 { print $2 }'); do
      tmux -L "$srv" kill-pane -t "$sb" 2>/dev/null || true
    done
    for h in session-window-changed client-session-changed client-attached client-detached; do
      tmux -L "$srv" set-hook -gu "$h[42]" 2>/dev/null || true
    done
    tmux -L "$srv" unbind j \; unbind J \; unbind b \; unbind B \; unbind P \; unbind S \; unbind N \; unbind u \; unbind '\' \
      \; bind c new-window \; bind s choose-tree -Zs \; bind w choose-tree -Zw \; bind - delete-buffer \
      \; set -gu @tx_agent \; set -gu window-status-format \; set -gu window-status-current-format \
      \; set -gu status-left \; set -gu status-left-length \; set -gu @tx_sidebar_pos \; set -gu @tx_input 2>/dev/null || true
    IFS=, read -ra list <<<"$(tmux -L "$srv" display-message -p '#{config_files}' 2>/dev/null || true)"
    for f in "${list[@]}"; do [ -f "$f" ] && tmux -L "$srv" source-file "$f" 2>/dev/null; done
    ok "removed tx keys and hooks from tmux server '$srv'"
  done
  rm -rf "${XDG_STATE_HOME:-$HOME/.local/state}/tx"
  printf '\nUninstalled. This repo folder is untouched.\n'
}

want_tmux_conf=0 no_reload=0 want_tui=0 mode=install
for arg in "$@"; do
  case "$arg" in
    --tmux-conf) want_tmux_conf=1 ;;
    --no-reload) no_reload=1 ;;
    --tui) want_tui=1 ;;
    --uninstall) mode=uninstall ;;
    -h|--help) awk 'NR > 1 && /^#/ { sub(/^# ?/, ""); print; next } NR > 1 { exit }' "$0"; exit 0 ;;
    *) die "unknown option: $arg (see --help)" ;;
  esac
done

if [ "$mode" = uninstall ]; then uninstall; else install "$want_tmux_conf" "$no_reload" "$want_tui"; fi
