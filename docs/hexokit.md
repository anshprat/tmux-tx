# tx and HexoKit

HexoKit is a browser dashboard over tmux. Underneath, it is plain tmux, so a
terminal can use the same servers directly.

## Facts

- Each HexoKit "server" is a tmux socket: `tmux -L <server> attach -t <session>`.
- HexoKit servers load `~/.config/hexokit/tmux.conf` (prefix `Ctrl-s`). Your own
  additions go in `~/.config/hexokit/tmux.d/`. HexoKit never overwrites that folder.
- The agent hooks write `@rk_pane_agent_state` with `tmux set-option`. They work
  without the dashboard.
- The daemon writes git branch and worktree info into pane borders and takes
  layout snapshots. It costs about 3% of one CPU core. The browser or desktop UI
  costs more.
- Without `-t`, `tmux attach` can land in HexoKit's hidden `_rk-ctl` session.

## Feature map

| HexoKit | tx / tmux | Gap |
|---|---|---|
| Sidebar: servers → sessions → windows | `prefix b` left bar, `prefix j` picker | None |
| Status dots | `!` `●` `○` in the status bar, trees, picker and bar | No PR glyph, no fab colours |
| "Agent is waiting" | `prefix J` | No phone push (`rk notify` still works) |
| Boards (watch many panes) | `prefix s`, select a session: the preview tiles its windows | One session at a time |
| Cmd+K palette | `prefix :` and `prefix ?` | Less discoverable |
| Phone access | SSH over Tailscale, then `tx` | No touch UI |
| `rk riff`, `wt`, `rk notify`, `rk cron` | Unchanged: these are CLIs | None |
| Session restore | `rk mux snapshot restore <server>` (needs the daemon running before the crash) | Agents restart by hand |
| code / web / GUI tiles | Not covered | Yes |

## Options considered

| Option | Verdict |
|---|---|
| Plain tmux + tx | Closest: same sessions, same hooks, terminal only |
| tuios | Separate multiplexer with its own daemon. It cannot see tmux servers |
| Zellij | More discoverable, but a different tool. Loses the HexoKit integration |
| ttyd | Lightest HTML option: one page, one terminal. `ttyd -W -i 127.0.0.1 tmux -L <server> attach` |
| HexoKit dashboard on demand | Open it only for the phone, then close it |
