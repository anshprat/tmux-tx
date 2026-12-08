# txn: tx as a native desktop app

`txn` is a native macOS/Linux app for the tmux servers on this machine. It is
built with the [Native SDK](https://github.com/vercel-labs/native) (0.11.1).
The goal is parity with the **local** part of the HexoKit dashboard. Remote
hosts are out of scope for now.

- The sidebar lists every tmux server, its sessions and its windows.
- The right side is a live terminal (libghostty-vt) on the selected window.
- Agent state comes from HexoKit's hooks (`@rk_pane_agent_state`).

## Build and run

Requirements: Node 24+, and the Native SDK toolchain (`native` installs Zig
0.16 into `~/.native/toolchains` on the first build).

```sh
cd native
npm install
npm run build          # zig-out/bin/txn (ReleaseFast)
./zig-out/bin/txn
npm test               # headless tests: fake effects, no window, no tmux
npm run check          # subset checker + markup + app.zon
```

`scripts/native.sh` wraps the `native` CLI. It copies the SDK out of
`node_modules` (Node will not strip types under `node_modules`) and puts the
Zig toolchain on `PATH`. It also builds with `-Dtrace=off`, so the app does
not print a line for every runtime event. To see them again, build with
`npm run build -- -Dtrace=events`.

## How the terminal attaches

The terminal never moves your other tmux clients. It attaches through a
hidden session grouped with the window's session:

```sh
tmux -L SERVER new-session -t '$SESSION' -s _txn-NONCE-SEQ \; \
  set-option destroy-unattached on \; select-window -t _txn-…:@WINDOW
```

- Another window: the app stops the terminal and attaches again. A fresh
  terminal keeps the scroll history of the window it shows.
- When the app or terminal closes, tmux removes the `_txn-` session.
- Sessions that start with `_` are hidden (HexoKit's `_rk-ctl`, our `_txn-…`).
  `tx` hides `_txn-` sessions too.
- `tx` ignores txn's terminal when it looks for "your terminal": the tx bar
  stays with your real terminal and does not follow the window txn shows.
  You still see the bar in txn when your terminal shows the same window,
  because the bar is a real pane of that window.

## Scrolling and size

- With tmux `mouse on` (the default in tx), the wheel and trackpad go to
  tmux, as in any terminal. tmux scrolls the whole window history in copy
  mode, back to the first line. Scroll down to the end, or press `q`, to
  leave copy mode.
- With tmux `mouse on`, a plain click also goes to tmux and to the program
  in the pane. So clickable text in a TUI works, for example Claude Code's
  "Jump to bottom (click)". A drag, a double or triple click, and
  Shift+click select text in txn as before, and Cmd+C copies it.
- Native SDK 0.11.1 sends neither the wheel nor clicks to the program. The
  patch `patches/sdk-terminal-mouse.patch` adds both. `scripts/native.sh`
  applies it to the SDK copy in `.sdk/`, and stops if it no longer applies.
- The wheel follows the macOS scroll direction setting, as in the sidebar
  and in other terminals. SDK 0.11.1 scrolls a terminal the other way, so
  the patch also turns that around.
- With tmux `mouse off`, the wheel scrolls the terminal's own history:
  - Before it attaches, the terminal prints the last 3000 lines of the
    window's tmux history (`capture-pane`).
  - tmux runs with `TERM=txn-256color`: `xterm-256color` without the
    alternate screen, with true colour. So the lines tmux scrolls later also
    stay in the history.
  - The first attach compiles `txn-256color` into `~/.terminfo` with `tic`.
    If that fails, tmux runs with the normal `xterm-256color` and the
    history shows only the first screen.
  - The SDK keeps about 1 MB of terminal history, so the oldest lines can
    drop out.
  - Typing scrolls back to the bottom.
- The terminal fills its area. The runtime resizes the running terminal when
  the window changes size. A new terminal starts at the last grid size the
  runtime reported.
- SDK 0.11.1 limits a terminal to 320 columns, 96 rows and 7168 cells, and
  cuts rows first. So a large window got about 36 rows and a gap below
  them. The patch `patches/sdk-grid.patch` raises the limit to 512 columns,
  192 rows and 65536 cells, and raises the view budgets that the terminal
  draws into (commands, text bytes, path elements). A full-screen
  3840 x 2160 pt window is about 444 x 119. A 3800 x 2050 pt test window
  got 356 x 108 in tmux, and all 108 rows of dense colour output drew.
- The same patch moves the terminal's fixed object IDs above the last row.
  The SDK gives row r the IDs `r << 16`, and its fixed IDs sat at row 97.
  So a window with more than 96 rows failed every frame with
  `DuplicateObjectId`: the app drew no terminal and did not take clicks.

## Start from Spotlight

```sh
cd native
npm run app            # build, make txdeck.app, put it in ~/Applications
```

Then press Cmd+Space and type `txdeck`. Spotlight, Launchpad and the Dock
can start it without a terminal. Run `npm run app` again after a change.

- The app is named txdeck because Spotlight shows the TXN stock (Texas
  Instruments) for `txn`. The executable, the build output
  (`zig-out/bin/txn`) and the app id (`io.github.anshprat.txn`) keep the
  old name. `npm run app` removes an old `txn.app`.

- `scripts/app.sh` builds a normal binary, then runs `native package
  --target macos --signing adhoc`. Ad-hoc signing is enough on the machine
  that built the app. Another Mac needs a Developer ID and notarization.
- The app never has automation on. An automation build writes its files
  relative to the working directory, and an app starts in `/`, so it stops at
  once (`ReadOnlyFileSystem`).
- An app started from Spotlight gets no `LANG`. txn then uses
  `LANG=en_US.UTF-8` for tmux, or the tmux client draws non-ASCII
  characters as `_`.
- `TXN_APP_DIR=/some/dir npm run app` puts the app somewhere else.

## Keys and actions

| Action | How |
| --- | --- |
| Fold or unfold a server or session | Click its row (a folded row shows counts and a waiting badge) |
| Find a window | Cmd+K, or **Find** |
| Next window waiting on you | Cmd+J |
| New window in the current session | Cmd+T, or **+ Window** |
| Refresh now | Cmd+Shift+R (the list also refreshes every 2 s) |
| Rename / kill a window, new window | Right-click the window |
| Colour a window (a bookmark) | Right-click the window, **Colour…** |
| Flair on a window (an animation) | Right-click the window, **Flair…** |
| Turn flair off or on in txn | Cmd+Shift+F |
| New window, rename / kill a session | Right-click the session |
| New session on a server | Right-click the server |
| New server | **+ Server** |

Kill actions ask first. The dialog names the window or session it will kill.

### Window colours

A window colour tints the window's row in the sidebar, as in HexoKit. Use it
as a quick bookmark.

- The colour is HexoKit's tmux option `@rk_win_color`, so HexoKit and txn
  show the same colours. `rk tab color blue` also works.
- The picker writes a family name: red, orange, amber, olive, green, teal,
  blue, violet, purple, magenta or slate. **No colour** removes the option.
- Type in the picker to filter. Enter picks the first match. Esc closes it.
- txn also reads HexoKit's other values. `blue-light` and `blue-dark` show as
  blue. The older ANSI values (`4`, `1+3`, …) show as their family. `8`
  shows as grey.
- The tint is a see-through image (`assets/tint-*.png`, made by
  `scripts/tints.py`), because SDK markup takes colours only as theme
  tokens.

### Window flair

Flair is a small looping animation behind a window's row, as in HexoKit.

- The flair is HexoKit's tmux option `@rk_win_flair`, so HexoKit and txn use
  the same value. The values are rain, scan, nyan, naruto, onepiece, pacman,
  matrix, aquarium, nemo, roadrunner, invaders, cube, warp, spidey, ironman
  and noon.
- Set it from the window's right-click menu, **Flair…**. Type in the picker
  to filter by name or by description. **No flair** removes the option.
- The global tmux option `@rk_flair off` turns all flair off, as in HexoKit.
  Cmd+Shift+F turns flair off or on in txn only. With the system's Reduce
  Motion on, txn shows no flair.
- txn draws its own simple pictures. The names come from HexoKit, but txn
  uses no characters or art from the films, shows or games. For example,
  nyan is a comet with a rainbow trail, and spidey is a spider over a city.
  The picker shows a short description of each picture. noon is the noon
  wordmark.
- CPU cost: an animation makes the app draw frames, and each frame plans the
  whole window. txn draws flair frames at 15 per second, and at 2 per second
  when txn is in the background. On an M-series Mac, 1 flair row uses about
  11% of one CPU core, and 4 rows use about 17%. With no flair, an idle txn
  uses no CPU.
- The SDK draws at most 8192 path elements in a view (2048 before
  `patches/sdk-grid.patch`). Flair uses at most 1500. A row whose flair does not fit shows no flair. In a 336 pt sidebar,
  15 of the 16 flairs fit together.
- Session flair (`@rk_ses_flair`) is not in txn yet.
- The patch `patches/sdk-flair.patch` holds the SDK changes that flair
  needs. Its header lists them.

## HexoKit local parity

### Done

1. Sidebar: servers, sessions and windows, with agent state (waiting,
   working, idle) and a waiting count per server.
2. Live, interactive terminal on the selected window.
3. Window actions: new, rename, kill.
4. Session actions: new, rename, kill (also removes the hidden `_txn-`
   session, which would otherwise keep the windows alive).
5. New server (`tmux -L NAME new-session -d -s main`).
6. Palette (Cmd+K) over window, session and server names.
7. OS notification when a window starts waiting on you (not for the window
   on screen, and not for windows already waiting at start).
8. Window note (`@rk_win_note`) in the header.
9. Folding servers and sessions in the sidebar. Opening a window (palette,
   Cmd+J, new window) unfolds its group. Folding is not saved across restarts yet.
10. Window colour (`@rk_win_color`): a tinted sidebar row, set from the
    window's right-click menu.
11. Window flair (`@rk_win_flair`, `@rk_flair`): a looping animation behind
    the row, with original pictures.

### Not yet (next)

1. Window mark (`@rk_win_mark`) and session flair (`@rk_ses_flair`) in the
   sidebar, and colour shades (`-light`, `-dark`).
2. Reorder and move windows (drag, or move to another session).
3. Split a window and choose a pane layout (`@rk_win_layout`).
4. Kill server, and `rk mux new` when `rk` is installed.
5. Web tabs next to the terminal (`@rk_win_web_N`, webview split).

### Later

Boards, the operator drawer, cron and settings pages.

### Out of scope

Remote hosts, code lens, the GUI tile, the ChatGPT connector, web push.

## Native SDK notes (0.11.1)

Things that cost time and are not obvious from the docs:

- Do not `export` a function that takes `Msg`. Exported functions become
  view helpers, and the contract then lists `Msg` twice (V10 build error).
- Integer fields need a proof in the source: a range check that rules out
  NaN, then `Math.trunc`. The prover does not look inside helper functions.
- Compare a spawn exit `code` as a float (`code > -0.5 && code < 0.5`).
  An integer compare makes the SDK's own generated facade fail SC4022.
- `windows[0] ?? null` traps at runtime when the array is empty. Use a loop.
- The bundled font has no `⌘`. Write "Cmd+K".
- The runtime keeps one terminal emulator per pty key, and keeps its grid
  size when a new pty reuses the key. It sends `ptyResize` only when the
  layout size changes. So start a new pty at the size the last `on-terminal`
  state reported, not at a fixed size.
- `<terminal>` scrolls only the emulator's own history on the wheel (about
  1 MB, `max_scrollback = 1_000_000` bytes), and a click only selects text.
  It does not send wheel or click events to a program that turned on mouse
  reporting. We patch that (see "Scrolling and size").
- The runtime's wheel delta is positive toward the end of the content (the
  AppKit host sends `-scrollingDeltaY`). Scroll regions use it that way, but
  `<terminal>` in 0.11.1 reads a positive delta as "show history", so it
  scrolls against the user's setting. The patch fixes that too.
- Markup colours (`background`, `foreground`, …) are theme token names only.
  A binding must be an enum of token names. For any other colour, draw an
  image (`app.zon` `assets.images`, at most 16 slots). The TypeScript view
  compiler has no `source-x` crop, and the `native` checker has no `fit`
  (the default is stretch).
- A `number[]` element, or a number from a markup payload, does not count as
  an integer. Loop over a string array, or range-check and `Math.trunc` the
  value where it is used.
- Escape closes a dialog only when focus is inside it. Without a focused
  field there, Escape goes to the terminal. Give each dialog an `autofocus`
  text field.
- The runtime reads `canvasIcons` once, at boot. Icons that depend on the
  model do not appear. `patches/sdk-flair.patch` installs them again after
  each update when their content changes.
- An icon is fitted into its box ("contain", centered) at one scale for
  both axes. To draw a wide strip at 1:1, make the viewBox and the `<icon>`
  the same size.
- A render animation has no start delay. Its transform applies in the
  icon's own viewBox space, and it does not follow Reduce Motion: the app
  must read `reduceMotion` from `appearanceMsg`.
- A whole number and a fraction never share a variable, a parameter or an
  expression (NS1016). Count with a fractional accumulator
  (`let k = 0.5 - 0.5; k += 1`) when the value meets fractions.
- `tmux … -P -F "\t"` prints a backslash and a `t`. The scripts use a real tab
  (`T=$(printf '\t')`).
