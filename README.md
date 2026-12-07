# tmux-tx

`tx` jumps between every tmux window on every tmux server, from the terminal.

- An fzf picker with a live preview of each window.
- A bar that stays open and follows you to every window and server. It is a
  left column or a top row; `prefix B` swaps the two.
- Agent-state glyphs: `!` waiting on you, `●` working, `○` idle.
- `txui` (preview): the same list as a Slack-style app with mouse support,
  right-click menus, rename, and new window, session and server. See
  [txui](#txui-the-slack-style-app-preview).

It started as a terminal-only replacement for the [HexoKit](https://hexokit.com)
web dashboard. It also works with plain tmux.

## Install

```sh
git clone https://github.com/anshprat/tmux-tx.git
tmux-tx/install.sh
```

Requirements: macOS or Linux, bash, tmux 3.3 or newer, and a recent fzf
(`brew install tmux fzf`). Linux distro fzf packages can be too old; Homebrew
on Linux has a current one. `install.sh` checks both versions.

`install.sh` does these steps:

1. Links `~/.local/bin/tx` to `bin/tx` in this repo.
2. HexoKit installed: links `~/.config/hexokit/tmux.d/20-tx.conf` to `tmux/tx.conf`.
3. No HexoKit: adds one `source-file` line to `~/.tmux.conf`.
4. Reloads each running tmux server whose config loads `tx.conf`.

| Option | Effect |
|---|---|
| `--tmux-conf` | Also add tx to `~/.tmux.conf`, for plain tmux servers next to HexoKit |
| `--no-reload` | Do not reload running tmux servers |
| `--tui` | Also install `txui` (needs Node 24 or newer): runs `npm ci` in `tui/` and links `~/.local/bin/txui` |
| `--uninstall` | Remove the links, the `~/.tmux.conf` line, and the keys and hooks on running servers |

Updates: run `git pull` in this repo. The links point here, so there is nothing to copy.

## Keyboard shortcuts

Every tmux key starts with the **prefix**: press the prefix, release it, then press the key.
The prefix is `Ctrl-s` on HexoKit servers and `Ctrl-b` in plain tmux.

### tmux keys added by tx

| Keys | Action |
|---|---|
| `prefix j` | Open the picker: every window on every server, with a live preview |
| `prefix J` | Go to the agent that has waited longest for you, on any server |
| `prefix u` | Open `txui`, the Slack-style app, in a popup (install it with `install.sh --tui`) |
| `prefix b` | Open or close the left bar. It follows you to every window and server |
| `prefix B` | Swap the bar between a left column and a top row (right column ↔ bottom row) |
| `prefix P` | Show or hide the bar's preview, from any pane. The cursor stays where it is |
| `prefix s` | Tree of sessions on this server, with agent glyphs |
| `prefix w` | Tree of windows on this server, with agent glyphs |
| `prefix c` | New window in the current folder |
| `prefix S` | New session on this server, in the current folder. Asks a name (empty = tmux picks one), then takes you there |
| `prefix N` | New tmux server, in the current folder. Asks a name, then takes you there. With HexoKit it runs `rk mux new`, so the server gets HexoKit's config and snapshots |
| `prefix \` | Split side by side, in the current folder |
| `prefix -` | Split stacked, in the current folder |

### In the picker (`prefix j`, or `tx` in a shell)

| Key | Action |
|---|---|
| Type | Filter by server, session, window name or folder |
| `Enter` | Go to the selected window |
| `ctrl-n` | Create a new window in the selected window's session and folder, then go to it |
| `ctrl-v` | Move the selected window's panes into your window, side by side (Vim's "vertical split") |
| `ctrl-x` | Move the selected window's panes into your window, stacked (Vim's "horizontal split") |
| `ctrl-t` | Move the selected window into your session, next to your window, then go to it (Vim's "tab": a tmux window is a tab) |
| `ctrl-/` | Move the preview: side, bottom, hidden |
| `ctrl-r` | Reload the list |
| `Esc` | Close the picker |

About `ctrl-v` and `ctrl-x` (tmux `join-pane -h` and `-v`; the same keys as fzf.vim and Telescope):

- It moves every pane of the selected window (not a tx bar). The programs keep
  running. tmux cannot show one pane in two places, so the panes leave their
  old window, and that window closes. A session with no windows left ends.
- The window's panes stay together: with `ctrl-v` they go to the right of
  your pane, with `ctrl-x` under it.
- Your pane stays active, so the next `ctrl-v` or `ctrl-x` also splits your pane.
- It works only for a window on the server you are on: tmux cannot move a
  pane to another server.
- It splits your pane, not the tx bar.
- To move a pane back to its own window: click it, then press `prefix !`.

About `ctrl-t` (tmux `move-window`):

- It moves the whole window, with all its panes. The programs keep running.
- The window leaves its old session. A session with no windows left ends.
- It works only for a window on the server you are on.
- To move a window back: go to a window in the old session, press `prefix j`,
  select the window, then press `ctrl-t`.
- To send the window you are in to another session without the picker, press
  `prefix .` and type the session name and a colon, for example `SRE:`.

### In the left bar (`prefix b`, or `tx -s` in a terminal split)

| Key | Action |
|---|---|
| `Enter` or double-click | Move your terminal to the selected window. The bar stays open |
| `ctrl-n` | Create a new window in the selected session and go to it |
| `ctrl-/` | Show or hide a preview |
| `Esc` | Clear the filter |
| `ctrl-c` | Close the bar on all servers |

These keys work only when the cursor is in the bar: click it, or press
`prefix` and an arrow key. `prefix b` puts the cursor in the bar; `prefix B`
does not. To show or hide the preview without moving the cursor, press
`prefix P`.

The bar refreshes every 3 seconds.

### Bar position and size

`prefix B` changes the position on every server until the server restarts.
To set the start position, add these tmux options to your own config: on
HexoKit, a file in `~/.config/hexokit/tmux.d/`; in plain tmux, `~/.tmux.conf`.

```tmux
set -g @tx_sidebar_pos top      # left (default), right, top or bottom
set -g @tx_sidebar_width 46     # columns, for left or right
set -g @tx_sidebar_height 12    # lines, for top or bottom
set -g @tx_sidebar_preview auto # on, off, or auto: shown in a row, hidden in a column
```

A row is full width, so it shows the same columns as the picker, with the
preview on the right. `ctrl-/` in the bar still shows or hides the preview.
For a terminal split outside tmux, run `TX_BAR_POS=top tx -s` to get the row
layout; `TX_PREVIEW=on|off` sets its preview.

### Mouse

- Drag a tmux pane border, or the left bar's border, to resize it.
- Drag the line between the picker list and its preview to resize the preview.
- Click a pane to select it. Click a window name in the status bar to go to it.

### Built-in tmux keys worth learning first

| Keys | Action |
|---|---|
| `prefix d` | Detach. Everything keeps running |
| `prefix ,` | Rename the window |
| `prefix 1` … `9`, `n`, `p` | Go to window by number, next, previous |
| `prefix z` | Zoom the pane to the full window; press again to restore |
| `prefix [` | Scroll mode (`q` to exit). The mouse wheel also works |
| `prefix :` | tmux command prompt (Tab completes) |
| `prefix ?` | List every key binding |

### Command line

```sh
tx            # picker (inside or outside tmux)
tx -w         # go to the agent that has waited longest for you
tx -s         # left bar for a terminal split next to tmux (Ghostty: Cmd+D)
tx -l         # print the list and exit
tx --help
txui          # the Slack-style app (install.sh --tui)
```

## txui: the Slack-style app (preview)

`txui` shows every server, session and window in one screen, laid out like
Slack. It is built on [vercel-labs/tui](https://github.com/vercel-labs/tui)
and needs Node 24 or newer. The fzf picker and the bar stay as they are.

1. Install: `tmux-tx/install.sh --tui`
2. Open it: press `prefix u`, or run `txui` in a shell.

Layout:

- **Rail** (far left): one tile per server. `!` marks a server where an agent
  waits on you. `+` makes a new server. Click `»` at the top, or press `e`, to
  show the full server names; `«` hides them. The rail shows them by default
  in a terminal 120 columns or wider. txui keeps your choice in
  `~/.local/state/tx/txui.json`.
- **Sidebar**: "Waiting on you" across all servers, then each session with its
  windows. `▸` marks the window your terminal is in.
- **Main pane**: a live preview of the selected window, and a message box
  that types into it. A split window shows every pane in its place, scaled
  to fit, with tmux's borders. A green border marks the active pane. A zoomed
  window shows only its zoomed pane. tx bars are left out.
- **Colors**: Slack's "Raspberry Beret" theme in dark mode, read from Slack's
  Preferences → Appearance. An agent waiting on you gets Slack's mention pink;
  a working agent gets Slack's active-presence purple. Change the colors in
  `tui/src/theme.ts`.

| Mouse | Action |
|---|---|
| Click | Select a window, session or server |
| Double-click | Go to the window (moves your terminal) |
| Right-click a window | Go, send a message, rename, new window next to it, join into your window, move into your session, close |
| Right-click a session header | New window, rename, fold, new session, close |
| Right-click a server tile, or click `⌄` | New session, new server, show or hide server names |
| Click `+` | New window in that session, new session, or new server |
| Click `⋯` | The window menu |

| Keys | Action |
|---|---|
| `↑` `↓` or `j` `k` | Select a window |
| `Enter` | Go to the window. In the popup, txui then closes |
| `ctrl-k` or `/` | Jump to any window, on any server |
| `[` `]` | Previous / next server |
| `i` | Type a message into the window. `Enter` sends it |
| `F2` or `r` | Rename the window or session |
| `ctrl-n` | New window next to the selected one |
| `ctrl-v` / `ctrl-x` | Join the window into yours: side by side / stacked |
| `ctrl-t` | Move the window into your session |
| `ctrl-w` | Close the window or session. txui asks first |
| `S` / `N` | New session / new server |
| `e` | Show or hide the server names in the rail |
| `m`, `?`, `q` | Menu, help, quit |

Faster start (optional): run `npm install && npm run build` in `tui/`. This
builds `tui/dist/txui` with [scriptc](https://www.npmjs.com/package/scriptc),
and `bin/txui` uses it when it is newer than the sources in `tui/src`. The build tools take about 550 MB.

Development: in `tui/`, run `npm install`, then `npm test` and `npm run typecheck`.

## Agent glyphs

The glyphs read the tmux pane option `@rk_pane_agent_state`. HexoKit's agent
hooks write it (`rk agent setup`), and they do not need the dashboard. Any hook
that writes `waiting:<epoch>`, `active:<epoch>` or `idle:<epoch>` to that
option works.

## How it works

- **Servers.** Each tmux socket (`tmux -L <name>`) is one server. `tx` lists all
  sockets in `${TMUX_TMPDIR:-/tmp}/tmux-$UID`. It hides HexoKit's `rk-daemon`
  server and `_rk-*` sessions. Set `TX_SKIP_SERVERS` to hide others.
- **Moving your terminal.** On the same server, tx runs `switch-client`. On
  another server, it runs `detach-client -E "tmux -L <server> attach …"`, which
  re-attaches the same terminal. tx always names your client: HexoKit keeps a
  hidden control-mode client on each server, and a bare command can hit it.
- **Left bar.** One pane per server, marked with `@tx_sidebar=1`. tmux hooks run
  `tx --bar-follow` when you change window or session or attach, and
  `tx --bar-cleanup` when you detach. A lock stops the 3 hooks of one attach
  from creating 3 bars. The pane option `@tx_bar_shape` records the position
  and preview setting the bar was made with. When it differs from
  `@tx_sidebar_pos` and `@tx_sidebar_preview` (after `prefix B` or a config change),
  `--bar-follow` replaces the bar with one of the new shape.

## Restore after a crash or reboot

tx does not save sessions. With HexoKit, the daemon (`rk serve`) saves a
snapshot of each server's sessions, windows and pane folders on every change.

```sh
rk mux snapshot list               # servers with a snapshot
rk mux snapshot show <server>      # session → window → pane, folder, command
rk mux snapshot restore <server>   # recreate it: fresh shells in the saved folders
```

- Restore gives fresh shells. Restart agents yourself, for example `claude --resume`.
- Snapshots exist only while the daemon runs. Start it at login: `rk daemon autostart on`.
- Details: `rk skill restore`.

More HexoKit notes: [docs/hexokit.md](docs/hexokit.md).

## License

MIT. See [LICENSE](LICENSE).
