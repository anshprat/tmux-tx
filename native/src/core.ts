// txn: tx as a native desktop app. The left sidebar lists every tmux server
// on this machine (HexoKit's "servers"), their sessions and windows, with
// the agent state HexoKit's hooks write. The right side is a live terminal
// on the selected window.
//
// How the terminal shows a window without moving your other terminals:
// it attaches through a hidden session grouped with the window's session
// (`new-session -t`, named `_txn-…`, destroy-unattached on). A grouped
// session shares the windows but has its own current window, so the app
// can show any window while every other tmux client stays where it is.
// When the app closes the terminal, tmux removes the hidden session.
//
// Scrolling. With tmux `mouse on` (the usual case), the terminal sends the
// wheel to tmux, as any terminal does, and tmux scrolls its whole history in
// copy mode. Plain clicks go to tmux too, so clickable TUI text works.
// Native SDK 0.11.1 does neither by itself: patches/sdk-terminal-mouse.patch
// adds both. With `mouse off`, the wheel
// scrolls the terminal's own history. For that case the terminal first
// prints the window's last lines, and runs tmux with TERM=txn-256color
// (xterm-256color without the alternate screen, which keeps no history).
// Each window gets a fresh terminal, so that history belongs to the window.

import { Cmd, Sub, asciiBytes, utf8Bytes } from "@native-sdk/core";
import { type CanvasAnimation, type CanvasIconDefinition, type ColorScheme, type FrameEvent, type TerminalState } from "@native-sdk/core/events";
import { applyTextInputEvent, caretSelectionAt, containsIgnoreCase, type TextEditState, type TextInputEvent } from "@native-sdk/core/text";
import { FLAIR_BUDGET, FLAIR_NOTES, FLAIRS, flairAnimation, flairCosts, flairIcons, flairIndex, flairLayers, flairSwitchOff, flairWidth } from "./flair.ts";
import { type Bytes, concat, eq, idNumber, parseNat, splitOn, tilde } from "./text.ts";

export type Agent = "waiting" | "active" | "idle" | "none";
export type TermPhase = "off" | "live" | "stopping";
export type PtyState = "output" | "exit";
export type PtyExitReason = "exited" | "signaled" | "cancelled" | "rejected" | "spawn_failed";
/** The open dialog. Kill dialogs confirm; the others take a name. */
export type Dialog =
  | "none"
  | "palette"
  | "rename_window"
  | "rename_session"
  | "kill_window"
  | "kill_session"
  | "new_session"
  | "new_server"
  | "color" // the window colour picker
  | "flair"; // the window flair picker

/** One tmux window, as the list script reports it. */
export interface Win {
  readonly server: Bytes;
  readonly sessionId: Bytes; // $N
  readonly session: Bytes;
  readonly id: Bytes; // @N
  readonly index: number;
  readonly name: Bytes;
  readonly agent: Agent; // the most urgent state of its panes
  readonly since: number; // epoch seconds of that state
  readonly path: Bytes; // folder of the active pane
  readonly panes: number;
  readonly color: Bytes; // HexoKit's @rk_win_color: "blue", "blue-dark", "1+3", …
  readonly flair: Bytes; // HexoKit's @rk_win_flair: "rain", "nyan", … (src/flair.ts)
  readonly flairSwitch: Bytes; // HexoKit's @rk_flair: "false" turns flair off for the server
  readonly note: Bytes; // HexoKit's @rk_win_note ("<epoch>:<text>")
}

/** Where a window lives. An empty server means "none". */
export interface Target {
  readonly server: Bytes;
  readonly sessionId: Bytes;
  readonly id: Bytes;
}

export interface Model {
  readonly windows: readonly Win[];
  readonly sel: Target; // the selected window
  readonly shown: Target; // what the terminal shows
  readonly pending: Target; // attach here once the old terminal has exited
  readonly focus: Target; // show this window once a list contains it (new windows)
  readonly term: TermPhase;
  readonly group: Bytes; // the hidden grouped session the terminal uses
  readonly nonce: number; // boot time: keeps hidden session names unique
  readonly seq: number;
  readonly listing: boolean;
  readonly loaded: boolean;
  readonly home: Bytes;
  readonly status: Bytes;
  readonly statusError: boolean;
  readonly scrollback: number;
  readonly termCols: number; // the terminal grid, as the runtime last reported it
  readonly termRows: number;
  readonly split: number;
  readonly dialog: Dialog;
  readonly act: Target; // what the open dialog acts on
  readonly actName: Bytes; // its name, as the dialog shows it
  readonly field: TextEditState; // the dialog's text field
  readonly hint: Bytes; // why the dialog cannot confirm yet
  readonly seen: readonly Bytes[]; // "server\t@id" of windows already waiting (no repeat alerts)
  readonly collapsed: readonly Bytes[]; // folded sidebar groups: serverKey / sessionKey
  readonly viewW: number; // the view's width, from the last frame (0: not known yet)
  readonly flairW: number; // the sidebar's width for flair, in 16-point steps
  readonly flairCost: readonly number[]; // path elements per flair at flairW (src/flair.ts)
  readonly dark: boolean; // the system appearance
  readonly still: boolean; // the system's Reduce Motion: no flair
  readonly flairOff: boolean; // Cmd+Shift+F: no flair in txn
}

export type Msg =
  | { readonly kind: "booted"; readonly at: number }
  | { readonly kind: "home"; readonly value: Bytes }
  | { readonly kind: "tick"; readonly at: number }
  | { readonly kind: "refresh" }
  | { readonly kind: "listed"; readonly code: number; readonly output: Bytes }
  | { readonly kind: "list_err"; readonly reason: Bytes }
  | { readonly kind: "pick"; readonly index: number }
  | { readonly kind: "pick_close"; readonly index: number } // from the palette
  | { readonly kind: "next_waiting" }
  | { readonly kind: "toggle_server"; readonly index: number } // fold/unfold the server of window `index`
  | { readonly kind: "toggle_session"; readonly index: number } // fold/unfold its session
  | {
      readonly kind: "term";
      readonly key: Bytes;
      readonly state: PtyState;
      readonly bytes: Bytes;
      readonly code: number;
      readonly reason: PtyExitReason;
      readonly signal: number;
      readonly droppedWrites: number;
    }
  | { readonly kind: "term_state"; readonly state: TerminalState }
  | { readonly kind: "split_resized"; readonly fraction: number }
  // Actions. The number is an index into model.windows: a window, or the
  // first window of a session or server row.
  | { readonly kind: "new_window"; readonly index: number }
  | { readonly kind: "new_window_here" }
  | { readonly kind: "ask_rename_window"; readonly index: number }
  | { readonly kind: "ask_kill_window"; readonly index: number }
  | { readonly kind: "ask_color"; readonly index: number }
  | { readonly kind: "set_color"; readonly index: number } // into TINT_FAMILIES
  | { readonly kind: "clear_color" }
  | { readonly kind: "ask_flair"; readonly index: number }
  | { readonly kind: "set_flair"; readonly index: number } // into FLAIRS
  | { readonly kind: "clear_flair" }
  | { readonly kind: "toggle_flair" }
  | { readonly kind: "view_size"; readonly width: number }
  | { readonly kind: "appearance"; readonly colorScheme: ColorScheme; readonly reduceMotion: boolean; readonly highContrast: boolean }
  | { readonly kind: "ask_rename_session"; readonly index: number }
  | { readonly kind: "ask_kill_session"; readonly index: number }
  | { readonly kind: "ask_new_session"; readonly index: number }
  | { readonly kind: "ask_new_server" }
  | { readonly kind: "open_palette" }
  | { readonly kind: "field_edit"; readonly event: TextInputEvent }
  | { readonly kind: "confirm" }
  | { readonly kind: "cancel" }
  | { readonly kind: "acted"; readonly code: number; readonly output: Bytes }
  | { readonly kind: "created"; readonly code: number; readonly output: Bytes }
  | { readonly kind: "act_err"; readonly reason: Bytes };

export const envMsgs = [{ env: "HOME", msg: "home" }] as const;
export const appearanceMsg = "appearance";

export const viewUnbound = [
  "booted",
  "home",
  "tick",
  "refresh",
  "listed",
  "list_err",
  "next_waiting",
  "term",
  "new_window_here",
  "open_palette",
  "acted",
  "created",
  "act_err",
  "shown",
  "pending",
  "focus",
  "group",
  "nonce",
  "seq",
  "listing",
  "loaded",
  "windows",
  "sel",
  "status",
  "statusError",
  "dialog",
  "act",
  "actName",
  "field",
  "hint",
  "seen",
  "collapsed",
  "termCols",
  "termRows",
  "toggle_flair",
  "view_size",
  "appearance",
  "viewW",
  "flairW",
  "flairCost",
  "dark",
  "still",
  "flairOff",
] as const;

/** Menu and shortcut commands (app.zon) as messages. */
export function commandMsg(name: Bytes): Msg | null {
  if (eq(name, asciiBytes("txn.palette"))) return { kind: "open_palette" };
  if (eq(name, asciiBytes("txn.new_window"))) return { kind: "new_window_here" };
  if (eq(name, asciiBytes("txn.next_waiting"))) return { kind: "next_waiting" };
  if (eq(name, asciiBytes("txn.refresh"))) return { kind: "refresh" };
  if (eq(name, asciiBytes("txn.flair"))) return { kind: "toggle_flair" };
  return null;
}

const NONE: Target = { server: new Uint8Array(0), sessionId: new Uint8Array(0), id: new Uint8Array(0) };
const FIELD_MAX = 64;

function fieldOf(text: Bytes): TextEditState {
  const t = text.length > FIELD_MAX ? text.slice(0, FIELD_MAX) : text;
  return { text: t, selection: caretSelectionAt(0, t.length), composition: null };
}

export function initialModel(): Model | [Model, Cmd<Msg>] {
  const model: Model = {
    windows: [],
    sel: NONE,
    shown: NONE,
    pending: NONE,
    focus: NONE,
    term: "off",
    group: new Uint8Array(0),
    nonce: 0,
    seq: 0,
    listing: true,
    loaded: false,
    home: new Uint8Array(0),
    status: utf8Bytes("Reading tmux servers…"),
    statusError: false,
    scrollback: 0,
    termCols: 120,
    termRows: 36,
    split: Math.fround(0.24),
    dialog: "none",
    act: NONE,
    actName: new Uint8Array(0),
    field: fieldOf(new Uint8Array(0)),
    hint: new Uint8Array(0),
    seen: [],
    collapsed: [],
    viewW: 0,
    flairW: 320,
    flairCost: flairCosts(320),
    dark: true,
    still: false,
    flairOff: false,
  };
  return [model, Cmd.batch([Cmd.now("booted"), Cmd.spawn(listArgv(), { collect: true, exit: "listed", err: "list_err" })])];
}

export function subscriptions(_model: Model): Sub<Msg> {
  return Sub.timer("list", 2000, "tick");
}

// --- tmux -------------------------------------------------------------------

// Every script starts with this: Finder and Spotlight start apps with a short
// PATH and no LANG. Without a UTF-8 locale the tmux client draws every
// non-ASCII character as "_", so fall back to en_US.UTF-8. An app started
// from inside tmux must not look like a nested client.
// Values reach the script as "$1", "$2", … and are never spliced into it.
function sh(script: Bytes): Bytes[] {
  return [
    asciiBytes("/bin/sh"),
    asciiBytes("-c"),
    concat([asciiBytes('PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"; [ -n "$LC_ALL$LC_CTYPE$LANG" ] || export LANG=en_US.UTF-8; unset TMUX TMUX_PANE; T=$(printf "\\t"); '), script]),
    asciiBytes("txn"),
  ];
}

/** One line per window on every server: W, server, then the fields parseList reads. */
function listArgv(): Bytes[] {
  return sh(
    asciiBytes(
      'd="${TMUX_TMPDIR:-/tmp}/tmux-$(id -u)"; for s in "$d"/*; do [ -S "$s" ] || continue; n="${s##*/}"; case " ${TX_SKIP_SERVERS:-rk-daemon} " in *" $n "*) continue ;; esac; tmux -L "$n" list-windows -a -F "W\t$n\t#{session_id}\t#{session_name}\t#{window_id}\t#{window_index}\t#{window_name}\t#{P:#{@rk_pane_agent_state} }\t#{pane_current_path}\t#{window_panes}\t#{@rk_win_color}\t#{@rk_win_flair}\t#{@rk_flair}\t#{@rk_win_note}" 2>/dev/null; done; exit 0',
    ),
  );
}

// xterm-256color without the alternate screen (smcup/rmcup), with true
// colour. The attach script compiles it into ~/.terminfo once.
const TERMINFO_SRC = "txn-256color|tmux-tx native view,\\n\\tsmcup@, rmcup@, Tc, RGB, use=xterm-256color,\\n";
const HISTORY_LINES = 3000;

/**
 * The terminal: with tmux `mouse off`, print the window's tmux history.
 * Then attach through a hidden session grouped with the window's session.
 */
function attachArgv(t: Target, group: Bytes): Bytes[] {
  const script = concat([
    asciiBytes(`infocmp txn-256color >/dev/null 2>&1 || { f=$(mktemp) && printf '${TERMINFO_SRC}' > "$f" && mkdir -p "$HOME/.terminfo" && tic -x -o "$HOME/.terminfo" "$f"; rm -f "$f"; } >/dev/null 2>&1; `),
    asciiBytes("infocmp txn-256color >/dev/null 2>&1 && export TERM=txn-256color; "),
    asciiBytes(`[ "$(tmux -L "$1" display -p -t "$3" '#{mouse}' 2>/dev/null)" = 1 ] || { tmux -L "$1" capture-pane -p -e -J -S -${HISTORY_LINES} -t "$3" 2>/dev/null; printf '\\033[0m'; }; `),
    asciiBytes('exec tmux -L "$1" new-session -t "$2" -s "$4" \\; set-option destroy-unattached on \\; select-window -t "$4:$3"'),
  ]);
  return [...sh(script), t.server, t.sessionId, t.id, group];
}

// New windows and sessions print "server<TAB>$session<TAB>@window" so the app
// can show them. -P does not expand "\t", so T holds a real tab.
const CREATED_FMT = '-P -F "$1$T#{session_id}$T#{window_id}"';

function newWindowArgv(w: Win): Bytes[] {
  return [...sh(utf8Bytes(`tmux -L "$1" new-window -t "$2:" -c "$3" ${CREATED_FMT}`)), w.server, w.sessionId, w.path];
}

function newSessionArgv(server: Bytes, name: Bytes): Bytes[] {
  return [...sh(utf8Bytes(`tmux -L "$1" new-session -d -s "$2" -c "$HOME" ${CREATED_FMT}`)), server, name];
}

function renameWindowArgv(t: Target, name: Bytes): Bytes[] {
  return [...sh(asciiBytes('tmux -L "$1" rename-window -t "$2" "$3"')), t.server, t.id, name];
}

function renameSessionArgv(t: Target, name: Bytes): Bytes[] {
  return [...sh(asciiBytes('tmux -L "$1" rename-session -t "$2" "$3"')), t.server, t.sessionId, name];
}

// HexoKit's sidebar colour. `rk tab color` writes the same option.
function setColorArgv(t: Target, value: Bytes): Bytes[] {
  return [...sh(asciiBytes('tmux -L "$1" set-option -w -t "$2" @rk_win_color "$3"')), t.server, t.id, value];
}

function clearColorArgv(t: Target): Bytes[] {
  return [...sh(asciiBytes('tmux -L "$1" set-option -w -u -t "$2" @rk_win_color')), t.server, t.id];
}

// HexoKit's row animation. `rk` writes the same option.
function setFlairArgv(t: Target, value: Bytes): Bytes[] {
  return [...sh(asciiBytes('tmux -L "$1" set-option -w -t "$2" @rk_win_flair "$3"')), t.server, t.id, value];
}

function clearFlairArgv(t: Target): Bytes[] {
  return [...sh(asciiBytes('tmux -L "$1" set-option -w -u -t "$2" @rk_win_flair')), t.server, t.id];
}

function killWindowArgv(t: Target): Bytes[] {
  return [...sh(asciiBytes('tmux -L "$1" kill-window -t "$2"')), t.server, t.id];
}

// A grouped session keeps the group's windows alive, so killing a session
// the terminal shows must take the hidden _txn session with it.
function killSessionArgv(t: Target, group: Bytes): Bytes[] {
  return [
    ...sh(asciiBytes('if [ -n "$3" ]; then tmux -L "$1" kill-session -t "$3" 2>/dev/null; fi; tmux -L "$1" kill-session -t "$2"')),
    t.server,
    t.sessionId,
    group,
  ];
}

const RANK_WAITING = 3;
const RANK_ACTIVE = 2;
const RANK_IDLE = 1;

function rankOf(kind: Bytes): number {
  if (eq(kind, asciiBytes("waiting"))) return RANK_WAITING;
  if (eq(kind, asciiBytes("active"))) return RANK_ACTIVE;
  if (eq(kind, asciiBytes("idle"))) return RANK_IDLE;
  return 0;
}

/** Parse the list script's output. Hidden sessions (`_…`) are left out. */
export function parseList(output: Bytes): Win[] {
  const out: Win[] = [];
  for (const line of splitOn(output, 10)) {
    const f = splitOn(line, 9);
    if (f.length < 14) continue;
    const tag = f[0] ?? new Uint8Array(0);
    if (!eq(tag, asciiBytes("W"))) continue;
    const session = f[3] ?? new Uint8Array(0);
    if (session.length > 0 && session[0] === 95) continue; // "_": HexoKit's _rk-ctl, our _txn-…
    // One state per pane: "idle:<epoch>:<pid> waiting:… ". Keep the most urgent.
    let best = 0;
    let since = 0;
    for (const st of splitOn(f[7] ?? new Uint8Array(0), 32)) {
      const parts = splitOn(st, 58);
      const rank = rankOf(parts[0] ?? new Uint8Array(0));
      if (rank > best) {
        best = rank;
        const at = parseNat(parts[1] ?? new Uint8Array(0));
        since = at >= 0 && at <= 9000000000000 ? Math.trunc(at) : 0;
      }
    }
    const agent: Agent = best === RANK_WAITING ? "waiting" : best === RANK_ACTIVE ? "active" : best === RANK_IDLE ? "idle" : "none";
    const ix = parseNat(f[5] ?? new Uint8Array(0));
    const np = parseNat(f[9] ?? new Uint8Array(0));
    out.push({
      server: f[1] ?? new Uint8Array(0),
      sessionId: f[2] ?? new Uint8Array(0),
      session,
      id: f[4] ?? new Uint8Array(0),
      index: ix >= 0 && ix <= 1000000 ? Math.trunc(ix) : 0,
      name: f[6] ?? new Uint8Array(0),
      agent,
      since,
      path: f[8] ?? new Uint8Array(0),
      panes: np >= 0 && np <= 100000 ? Math.trunc(np) : 0,
      color: f[10] ?? new Uint8Array(0),
      flair: f[11] ?? new Uint8Array(0),
      flairSwitch: f[12] ?? new Uint8Array(0),
      note: f[13] ?? new Uint8Array(0),
    });
  }
  return out;
}

function targetOf(w: Win): Target {
  return { server: w.server, sessionId: w.sessionId, id: w.id };
}

function same(a: Target, b: Target): boolean {
  return eq(a.server, b.server) && eq(a.id, b.id);
}

function isNone(t: Target): boolean {
  return t.server.length === 0;
}

function findWin(model: Model, t: Target): Win | null {
  for (const w of model.windows) if (same(targetOf(w), t)) return w;
  return null;
}

function winAt(model: Model, index: number): Win | null {
  const w = model.windows[index];
  return w === undefined ? null : w;
}

function seenKey(w: Win): Bytes {
  return concat([w.server, asciiBytes("\t"), w.id]);
}

function hasKey(keys: readonly Bytes[], key: Bytes): boolean {
  for (const k of keys) if (eq(k, key)) return true;
  return false;
}

/** tmux names: not empty; no ":" or "." (target syntax); no control bytes. */
function validName(name: Bytes): boolean {
  if (name.length === 0) return false;
  for (const c of name) if (c < 32 || c === 58 || c === 46) return false;
  return true;
}

/** Server names become socket file names: letters, digits, "-" and "_". */
function validServer(name: Bytes): boolean {
  if (name.length === 0 || name.length > 40) return false;
  for (const c of name) {
    const ok = (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 45 || c === 95;
    if (!ok) return false;
  }
  return true;
}

// --- Window colours -----------------------------------------------------------
// HexoKit's colour families. app.zon registers assets/tint-<family>.png as
// image id 1..11 in this order, and tint-grey.png as id 12
// (scripts/tints.py). A TypeScript view cannot crop one image, and an app has
// 16 image slots, so HexoKit's -light/-dark shades show as the family colour.
const TINT_FAMILIES: readonly string[] = ["red", "orange", "amber", "olive", "green", "teal", "blue", "violet", "purple", "magenta", "slate"];
// HexoKit's older ANSI values ("a" or "a+b"), in the same order.
const TINT_LEGACY_A: readonly number[] = [1, 1, 3, 1, 2, 6, 4, 4, 1, 5, 3];
const TINT_LEGACY_B: readonly number[] = [-1, 3, -1, 2, -1, -1, -1, 5, 4, -1, 4];
const TINT_GREY = 11; // "8"

function trimmed(b: Bytes): Bytes {
  let s = 0;
  let e = b.length;
  while (s < e && (b[s] === 32 || b[s] === 9)) s++;
  while (e > s && (b[e - 1] === 32 || b[e - 1] === 9)) e--;
  return b.subarray(s, e);
}

/** The colour of a @rk_win_color value: 0..10 a family, 11 grey, -1 none. */
export function tintIndex(color: Bytes): number {
  const v = trimmed(color);
  if (v.length === 0) return -1;
  for (let f = 0; f < TINT_FAMILIES.length; f++) {
    const name = TINT_FAMILIES[f] ?? "";
    if (eq(v, asciiBytes(name)) || eq(v, asciiBytes(`${name}-light`)) || eq(v, asciiBytes(`${name}-dark`))) return f;
  }
  const parts = splitOn(v, 43); // "+"
  if (parts.length > 2) return -1;
  const a = parseNat(trimmed(parts[0] ?? new Uint8Array(0)));
  const b = parts.length === 2 ? parseNat(trimmed(parts[1] ?? new Uint8Array(0))) : -1;
  if (a < 0 || (parts.length === 2 && b < 0)) return -1;
  if (a === 8 && parts.length === 1) return TINT_GREY;
  for (let f = 0; f < TINT_FAMILIES.length; f++) {
    if (TINT_LEGACY_A[f] === a && TINT_LEGACY_B[f] === b) return f;
  }
  return -1;
}

/** The app.zon image id that paints a colour, or 0 (draws nothing). */
function tintImage(color: Bytes): number {
  const t = tintIndex(color);
  return t >= 0 && t <= TINT_GREY ? Math.trunc(t + 1) : 0;
}

/** Whether a colour family's name contains the picker's filter text. */
function colorMatch(model: Model, family: string): boolean {
  return model.field.text.length === 0 || containsIgnoreCase(asciiBytes(family), model.field.text);
}

function recolored(model: Model, t: Target, color: Bytes): Model {
  const windows: Win[] = [];
  for (const w of model.windows) windows.push(same(targetOf(w), t) ? { ...w, color } : w);
  return { ...model, windows };
}

// --- Window flair ---------------------------------------------------------------
// The pictures and motion live in src/flair.ts.

/** Whether a flair's name or note contains the picker's filter text. */
function flairMatch(model: Model, f: number): boolean {
  if (model.field.text.length === 0) return true;
  return containsIgnoreCase(asciiBytes(FLAIRS[f] ?? ""), model.field.text) || containsIgnoreCase(utf8Bytes(FLAIR_NOTES[f] ?? ""), model.field.text);
}

function reflaired(model: Model, t: Target, flair: Bytes): Model {
  const windows: Win[] = [];
  for (const w of model.windows) windows.push(same(targetOf(w), t) ? { ...w, flair } : w);
  return { ...model, windows };
}

/** Give the picker's window a flair, as HexoKit stores it ("rain"). */
function setFlair(model: Model, f: number): Step {
  const value = asciiBytes(FLAIRS[f] ?? "rain");
  return { model: reflaired(closed(model), model.act, value), fx: { kind: "run", argv: setFlairArgv(model.act, value) } };
}

/** The model with a new flair width, and the costs at that width. */
function resized(model: Model, viewW: number, split: number): Model {
  const flairW = viewW > 0 ? flairWidth(viewW, split) : model.flairW;
  if (flairW === model.flairW) return { ...model, viewW };
  return { ...model, viewW, flairW, flairCost: flairCosts(flairW) };
}

// --- Effects as data ----------------------------------------------------------
// A Cmd may only be built in update's return, so the helpers below return
// what to do (Fx), and update turns it into the Cmd in one place.

export type Fx =
  | { readonly kind: "none" }
  | { readonly kind: "list" }
  | { readonly kind: "attach" } // start the terminal on model.shown, in model.group
  | { readonly kind: "stop" } // kill the terminal; model.pending attaches after
  | { readonly kind: "run"; readonly argv: readonly Bytes[] } // a tmux action; then list again
  | { readonly kind: "create"; readonly argv: readonly Bytes[] } // like run, and show what it made
  | { readonly kind: "notify"; readonly title: Bytes; readonly body: Bytes };

export interface Step {
  readonly model: Model;
  readonly fx: Fx;
}

const NO_FX: Fx = { kind: "none" };

function stay(model: Model): Step {
  return { model, fx: NO_FX };
}

function failed(model: Model, why: Bytes): Step {
  return stay({ ...model, status: concat([utf8Bytes("tmux: "), why]), statusError: true });
}

/** Start a terminal on `t`. */
function startTerm(model: Model, t: Target): Step {
  const seq = model.seq < 1000000 ? model.seq + 1 : 1;
  const group = utf8Bytes(`_txn-${model.nonce}-${seq}`);
  return { model: { ...model, seq, group, term: "live", shown: t, pending: NONE }, fx: { kind: "attach" } };
}

/**
 * Show `t`. Another window restarts the terminal, so the scrollback holds
 * that window's history and not the last one's.
 */
function showIn(model: Model, t: Target): Step {
  if (model.term === "live" && eq(model.shown.server, t.server) && eq(model.shown.sessionId, t.sessionId) && eq(model.shown.id, t.id)) {
    return stay(model);
  }
  if (model.term === "live") return { model: { ...model, term: "stopping", pending: t }, fx: { kind: "stop" } };
  if (model.term === "stopping") return stay({ ...model, pending: t });
  return startTerm(model, t);
}

// Sidebar folding. Keys survive refreshes because they use names and ids.
function serverKey(w: Win): Bytes {
  return concat([asciiBytes("S\t"), w.server]);
}
function sessionKey(w: Win): Bytes {
  return concat([asciiBytes("s\t"), w.server, asciiBytes("\t"), w.sessionId]);
}
function without(keys: readonly Bytes[], key: Bytes): Bytes[] {
  const out: Bytes[] = [];
  for (const k of keys) if (!eq(k, key)) out.push(k);
  return out;
}
function toggled(keys: readonly Bytes[], key: Bytes): Bytes[] {
  if (!hasKey(keys, key)) return [...keys, key];
  return without(keys, key);
}

/** Select and show `w`, and unfold its server and session so the row is visible. */
function select(model: Model, w: Win): Step {
  const t = targetOf(w);
  const collapsed = without(without(model.collapsed, serverKey(w)), sessionKey(w));
  return showIn({ ...model, sel: t, collapsed, status: new Uint8Array(0), statusError: false }, t);
}

/** The window to show when nothing is selected: the first one waiting on you, else the first. */
function defaultWin(windows: readonly Win[]): Win | null {
  for (const w of windows) if (w.agent === "waiting") return w;
  // A loop, not `windows[0] ?? null`: scriptc 0.11.1 traps on that when empty.
  for (const w of windows) return w;
  return null;
}

/** The next waiting window after the selected one, wrapping around. */
function nextWaiting(model: Model): Win | null {
  let after = false;
  let first: Win | null = null;
  for (const w of model.windows) {
    if (w.agent === "waiting") {
      if (after && !same(targetOf(w), model.sel)) return w;
      if (first === null) first = w;
    }
    if (same(targetOf(w), model.sel)) after = true;
  }
  return first;
}

/** Windows the palette matches: name, session or server contains the text. */
function matches(model: Model): Win[] {
  const q = model.field.text;
  const out: Win[] = [];
  for (const w of model.windows) {
    if (out.length >= 12) break;
    if (q.length === 0 || containsIgnoreCase(w.name, q) || containsIgnoreCase(w.session, q) || containsIgnoreCase(w.server, q)) out.push(w);
  }
  return out;
}

function openDialog(model: Model, dialog: Dialog, w: Win | null, name: Bytes, text: Bytes): Step {
  return stay({ ...model, dialog, act: w === null ? NONE : targetOf(w), actName: name, field: fieldOf(text), hint: new Uint8Array(0) });
}

function closed(model: Model): Model {
  return { ...model, dialog: "none", act: NONE, actName: new Uint8Array(0), field: fieldOf(new Uint8Array(0)), hint: new Uint8Array(0) };
}

function hinted(model: Model, hint: string): Step {
  return stay({ ...model, hint: utf8Bytes(hint) });
}

/** Run the open dialog's action. */
function confirm(model: Model): Step {
  const name = model.field.text;
  const t = model.act;
  switch (model.dialog) {
    case "none":
      return stay(model);
    case "palette": {
      const first = matches(model)[0];
      if (first === undefined) return hinted(model, "No window matches.");
      return select(closed(model), first);
    }
    case "rename_window":
      if (!validName(name)) return hinted(model, 'Use a name without ":" or ".".');
      return { model: closed(model), fx: { kind: "run", argv: renameWindowArgv(t, name) } };
    case "rename_session":
      if (!validName(name)) return hinted(model, 'Use a name without ":" or ".".');
      return { model: closed(model), fx: { kind: "run", argv: renameSessionArgv(t, name) } };
    case "kill_window":
      return { model: closed(model), fx: { kind: "run", argv: killWindowArgv(t) } };
    case "color":
      for (const family of TINT_FAMILIES) if (colorMatch(model, family)) return setColor(model, family);
      return hinted(model, "No colour matches.");
    case "flair":
      for (let f = 0; f < FLAIRS.length; f++) if (flairMatch(model, f)) return setFlair(model, f);
      return hinted(model, "No flair matches.");
    case "kill_session": {
      const ours = eq(model.shown.server, t.server) && eq(model.shown.sessionId, t.sessionId);
      return { model: closed(model), fx: { kind: "run", argv: killSessionArgv(t, ours ? model.group : new Uint8Array(0)) } };
    }
    case "new_session":
      if (!validName(name)) return hinted(model, 'Use a name without ":" or ".".');
      return { model: closed(model), fx: { kind: "create", argv: newSessionArgv(t.server, name) } };
    case "new_server":
      if (!validServer(name)) return hinted(model, 'Use letters, digits, "-" and "_" only.');
      return { model: closed(model), fx: { kind: "create", argv: newSessionArgv(name, asciiBytes("main")) } };
  }
}

/** Give the picker's window a colour family, as HexoKit stores it ("blue"). */
function setColor(model: Model, family: string): Step {
  const value = asciiBytes(family);
  return { model: recolored(closed(model), model.act, value), fx: { kind: "run", argv: setColorArgv(model.act, value) } };
}

/** After a list: alert on windows that started waiting since the last list. */
function alerts(model: Model, step: Step): Step {
  const waiting: Bytes[] = [];
  let fresh: Win | null = null;
  for (const w of model.windows) {
    if (w.agent !== "waiting") continue;
    const key = seenKey(w);
    waiting.push(key);
    if (fresh === null && !hasKey(model.seen, key) && !same(targetOf(w), model.shown)) fresh = w;
  }
  // The first list only records what already waits. While another effect
  // runs, keep the old record so the alert fires on the next list.
  if (!model.loaded) return { model: { ...step.model, seen: waiting }, fx: step.fx };
  if (fresh === null) return { model: { ...step.model, seen: waiting }, fx: step.fx };
  if (step.fx.kind !== "none") return step;
  return {
    model: { ...step.model, seen: waiting },
    fx: {
      kind: "notify",
      title: concat([fresh.name, utf8Bytes(" is waiting on you")]),
      body: concat([fresh.session, utf8Bytes(`:${fresh.index}  ·  `), fresh.server]),
    },
  };
}

/** The pure transition: the next model and the effect to run. */
function step(model: Model, msg: Msg): Step {
  switch (msg.kind) {
    case "booted":
      return stay({ ...model, nonce: msg.at % 1000000 });
    case "home":
      return stay({ ...model, home: msg.value });
    case "tick":
    case "refresh":
      if (model.listing) return stay(model);
      return { model: { ...model, listing: true }, fx: { kind: "list" } };
    case "list_err":
      return stay({ ...model, listing: false, status: concat([utf8Bytes("Could not list tmux: "), msg.reason]), statusError: true });
    case "listed": {
      const windows = parseList(msg.output);
      const empty = windows.length === 0;
      const next: Model = {
        ...model,
        windows,
        listing: false,
        status: empty ? utf8Bytes("No tmux servers found. Start one with: tmux new-session") : model.statusError ? model.status : new Uint8Array(0),
        statusError: empty ? false : model.statusError,
      };
      const done = (s: Step): Step => {
        const a = alerts(s.model, s);
        return { model: { ...a.model, loaded: true }, fx: a.fx };
      };
      if (!isNone(next.focus)) {
        const w = findWin(next, next.focus);
        if (w !== null) return done(select({ ...next, focus: NONE }, w));
      }
      if (!isNone(next.sel) && findWin(next, next.sel) !== null) return done(stay(next));
      const first = defaultWin(windows);
      if (first === null) return done(stay({ ...next, sel: NONE }));
      return done(showIn({ ...next, sel: targetOf(first) }, targetOf(first)));
    }
    case "pick": {
      const w = winAt(model, msg.index);
      return w === null ? stay(model) : select(model, w);
    }
    case "pick_close": {
      const w = winAt(model, msg.index);
      return w === null ? stay(closed(model)) : select(closed(model), w);
    }
    case "toggle_server": {
      const w = winAt(model, msg.index);
      return w === null ? stay(model) : stay({ ...model, collapsed: toggled(model.collapsed, serverKey(w)) });
    }
    case "toggle_session": {
      const w = winAt(model, msg.index);
      return w === null ? stay(model) : stay({ ...model, collapsed: toggled(model.collapsed, sessionKey(w)) });
    }
    case "next_waiting": {
      const w = nextWaiting(model);
      if (w === null) return stay({ ...model, status: utf8Bytes("Nothing is waiting on you."), statusError: false });
      return select(model, w);
    }
    case "term":
      if (msg.state === "output") return stay(model);
      // The terminal exited: we stopped it to show another session, or tmux ended.
      if (!isNone(model.pending)) return startTerm({ ...model, term: "off" }, model.pending);
      return stay({ ...model, term: "off", shown: NONE, status: utf8Bytes("The terminal closed. Click a window to open it again."), statusError: false });
    case "term_state": {
      // The runtime sizes the grid from the layout and resizes the running
      // pty. A new pty starts at the size we pass, and the runtime does not
      // resize it again while the grid keeps its size, so keep that size.
      const c = msg.state.cols;
      const r = msg.state.rows;
      const termCols = c >= 2 && c <= 1000 ? Math.trunc(c) : model.termCols;
      const termRows = r >= 2 && r <= 1000 ? Math.trunc(r) : model.termRows;
      return stay({ ...model, scrollback: msg.state.scrollback >>> 0, termCols, termRows });
    }
    case "split_resized": {
      const split = Math.fround(msg.fraction);
      return stay(resized({ ...model, split }, model.viewW, split));
    }
    case "view_size":
      return stay(resized(model, msg.width, model.split));
    case "appearance":
      return stay({ ...model, dark: msg.colorScheme === "dark", still: msg.reduceMotion });
    case "toggle_flair": {
      const flairOff = !model.flairOff;
      const status = flairOff ? "Flair is off in txn. Cmd+Shift+F turns it on again." : "Flair is on.";
      return stay({ ...model, flairOff, status: utf8Bytes(status), statusError: false });
    }
    case "ask_flair": {
      const w = winAt(model, msg.index);
      return w === null ? stay(model) : openDialog(model, "flair", w, w.name, new Uint8Array(0));
    }
    case "set_flair": {
      if (model.dialog !== "flair") return stay(model);
      const f = msg.index;
      if (!(f >= 0 && f < FLAIRS.length)) return stay(closed(model));
      return setFlair(model, Math.trunc(f));
    }
    case "clear_flair":
      if (model.dialog !== "flair") return stay(model);
      return { model: reflaired(closed(model), model.act, new Uint8Array(0)), fx: { kind: "run", argv: clearFlairArgv(model.act) } };
    case "new_window": {
      const w = winAt(model, msg.index);
      return w === null ? stay(model) : { model, fx: { kind: "create", argv: newWindowArgv(w) } };
    }
    case "new_window_here": {
      const w = findWin(model, model.sel);
      return w === null ? stay(model) : { model, fx: { kind: "create", argv: newWindowArgv(w) } };
    }
    case "ask_rename_window": {
      const w = winAt(model, msg.index);
      return w === null ? stay(model) : openDialog(model, "rename_window", w, w.name, w.name);
    }
    case "ask_kill_window": {
      const w = winAt(model, msg.index);
      return w === null ? stay(model) : openDialog(model, "kill_window", w, w.name, new Uint8Array(0));
    }
    case "ask_color": {
      const w = winAt(model, msg.index);
      return w === null ? stay(model) : openDialog(model, "color", w, w.name, new Uint8Array(0));
    }
    case "set_color": {
      if (model.dialog !== "color") return stay(model);
      const c = msg.index;
      if (!(c >= 0 && c < TINT_FAMILIES.length)) return stay(closed(model));
      return setColor(model, TINT_FAMILIES[Math.trunc(c)] ?? "slate");
    }
    case "clear_color":
      if (model.dialog !== "color") return stay(model);
      return { model: recolored(closed(model), model.act, new Uint8Array(0)), fx: { kind: "run", argv: clearColorArgv(model.act) } };
    case "ask_rename_session": {
      const w = winAt(model, msg.index);
      return w === null ? stay(model) : openDialog(model, "rename_session", w, w.session, w.session);
    }
    case "ask_kill_session": {
      const w = winAt(model, msg.index);
      return w === null ? stay(model) : openDialog(model, "kill_session", w, w.session, new Uint8Array(0));
    }
    case "ask_new_session": {
      const w = winAt(model, msg.index);
      return w === null ? stay(model) : openDialog(model, "new_session", w, w.server, new Uint8Array(0));
    }
    case "ask_new_server":
      return openDialog(model, "new_server", null, new Uint8Array(0), new Uint8Array(0));
    case "open_palette":
      return openDialog(model, "palette", null, new Uint8Array(0), new Uint8Array(0));
    case "field_edit": {
      const field = applyTextInputEvent(model.field, msg.event, FIELD_MAX);
      return field === null ? stay(model) : stay({ ...model, field, hint: new Uint8Array(0) });
    }
    case "confirm":
      return confirm(model);
    case "cancel":
      return stay(closed(model));
    case "acted":
      if (msg.code > -0.5 && msg.code < 0.5) return { model: { ...model, listing: true }, fx: { kind: "list" } };
      return failed(model, msg.output);
    case "created": {
      if (!(msg.code > -0.5 && msg.code < 0.5)) return failed(model, msg.output);
      const f = splitOn(msg.output, 9);
      const id = f[2] ?? new Uint8Array(0);
      // tmux ends the line with "\n": drop it from the window id.
      const wid = id.length > 0 && id[id.length - 1] === 10 ? id.subarray(0, id.length - 1) : id;
      const t: Target = { server: f[0] ?? new Uint8Array(0), sessionId: f[1] ?? new Uint8Array(0), id: wid };
      return { model: { ...model, sel: t, focus: t, listing: true }, fx: { kind: "list" } };
    }
    case "act_err":
      return failed(model, msg.reason);
  }
}

export function update(model: Model, msg: Msg): Model | [Model, Cmd<Msg>] {
  const s = step(model, msg);
  const m = s.model;
  switch (s.fx.kind) {
    case "none":
      return m;
    case "list":
      return [m, Cmd.spawn(listArgv(), { collect: true, exit: "listed", err: "list_err" })];
    case "attach":
      return [m, Cmd.ptySpawn(attachArgv(m.shown, m.group), { key: "term", event: "term", cols: m.termCols, rows: m.termRows })];
    case "stop":
      return [m, Cmd.ptyKill("term")];
    case "run":
      return [m, Cmd.spawn(s.fx.argv, { collect: true, exit: "acted", err: "act_err" })];
    case "create":
      return [m, Cmd.spawn(s.fx.argv, { collect: true, exit: "created", err: "act_err" })];
    case "notify":
      return [m, Cmd.showNotification({ id: asciiBytes("txn-waiting"), title: s.fx.title, subtitle: asciiBytes("txdeck"), body: s.fx.body })];
  }
}

// --- View helpers (bound by app.native) -------------------------------------

export interface Row {
  readonly key: number;
  readonly index: number; // into model.windows: the window, or the first window of the session/server
  readonly label: Bytes;
  readonly meta: Bytes; // muted text at the end of the row
  readonly badge: Bytes; // "N waiting" on server and session rows
  readonly glyph: Bytes;
  readonly open: boolean; // server and session rows: unfolded
  readonly isServer: boolean;
  readonly isSession: boolean;
  readonly isWindow: boolean;
  readonly selected: boolean;
  readonly waiting: boolean;
  readonly busy: boolean;
  readonly tint: number; // window rows: the colour's image id, or 0 (no colour)
  readonly flair: number; // window rows: an index into FLAIRS, or -1 (none, or over the budget)
  readonly fl: boolean; // draw the flair layers
  // The flair's layers, bottom first: icon names ("app:f-…") and labels; empty when unused.
  readonly f1: Bytes;
  readonly f2: Bytes;
  readonly f3: Bytes;
  readonly f4: Bytes;
  readonly f5: Bytes;
  readonly l1: Bytes;
  readonly l2: Bytes;
  readonly l3: Bytes;
  readonly l4: Bytes;
  readonly l5: Bytes;
}

/** The icon name and label of slot `i` of flair `f`, or empty. */
function slotIcon(f: number, w: number, i: number): Bytes {
  if (f < 0) return new Uint8Array(0);
  const l = flairLayers(f, w)[i];
  return l === undefined ? new Uint8Array(0) : asciiBytes(`app:${l.icon}`);
}
function slotLabel(f: number, w: number, i: number): Bytes {
  if (f < 0) return new Uint8Array(0);
  const l = flairLayers(f, w)[i];
  return l === undefined ? new Uint8Array(0) : asciiBytes(l.label);
}

/** Whether the app draws flair at all: not with Reduce Motion, and not after Cmd+Shift+F. */
function flairShown(model: Model): boolean {
  return !model.still && !model.flairOff;
}

function glyphOf(a: Agent): Bytes {
  if (a === "waiting") return utf8Bytes("!");
  if (a === "active") return utf8Bytes("●");
  if (a === "idle") return utf8Bytes("○");
  return utf8Bytes(" ");
}

/** Waiting windows and sessions on `w`'s server; waiting windows and all windows in its session. */
interface Counts {
  readonly serverWaiting: number;
  readonly serverSessions: number;
  readonly sessionWaiting: number;
  readonly sessionWindows: number;
}
function counts(windows: readonly Win[], w: Win): Counts {
  let serverWaiting = 0;
  let serverSessions = 0;
  let sessionWaiting = 0;
  let sessionWindows = 0;
  let last: Bytes = new Uint8Array(0);
  for (const v of windows) {
    if (!eq(v.server, w.server)) continue;
    if (v.agent === "waiting") serverWaiting = serverWaiting < 100000 ? serverWaiting + 1 : serverWaiting;
    if (!eq(v.sessionId, last)) {
      last = v.sessionId;
      serverSessions = serverSessions < 100000 ? serverSessions + 1 : serverSessions;
    }
    if (!eq(v.sessionId, w.sessionId)) continue;
    sessionWindows = sessionWindows < 100000 ? sessionWindows + 1 : sessionWindows;
    if (v.agent === "waiting") sessionWaiting = sessionWaiting < 100000 ? sessionWaiting + 1 : sessionWaiting;
  }
  return { serverWaiting, serverSessions, sessionWaiting, sessionWindows };
}

function plural(n: number, one: string, many: string): Bytes {
  return utf8Bytes(n === 1 ? `1 ${one}` : `${n} ${many}`);
}

/** The sidebar: a server row, then each session row with its windows.
 *  A folded server hides its sessions; a folded session hides its windows. */
export function rows(model: Model): readonly Row[] {
  const out: Row[] = [];
  let server: Bytes = new Uint8Array(0);
  let session: Bytes = new Uint8Array(0);
  let serverNo = 0;
  let serverOpen = true;
  let sessionOpen = true;
  const none = new Uint8Array(0);
  const shown = flairShown(model);
  let spent = 0;
  for (let i = 0; i < model.windows.length; i++) {
    const w = model.windows[i];
    if (w === undefined) continue;
    const index = i >= 0 && i < 1000000 ? Math.trunc(i) : -1;
    const newServer = i === 0 || !eq(w.server, server);
    const newSession = newServer || !eq(w.sessionId, session);
    const c = newSession ? counts(model.windows, w) : null;
    if (newServer && c !== null) {
      server = w.server;
      serverNo = serverNo < 999 ? serverNo + 1 : serverNo;
      serverOpen = !hasKey(model.collapsed, serverKey(w));
      out.push({
        key: 2000000000 + serverNo,
        index,
        label: w.server,
        meta: serverOpen ? none : plural(c.serverSessions, "session", "sessions"),
        badge: c.serverWaiting > 0 ? utf8Bytes(`${c.serverWaiting} waiting`) : none,
        glyph: none,
        open: serverOpen,
        isServer: true,
        isSession: false,
        isWindow: false,
        selected: false,
        waiting: c.serverWaiting > 0,
        busy: false,
        tint: 0,
        flair: -1,
        fl: false,
        f1: none,
        f2: none,
        f3: none,
        f4: none,
        f5: none,
        l1: none,
        l2: none,
        l3: none,
        l4: none,
        l5: none,
      });
    }
    if (newSession && c !== null) {
      session = w.sessionId;
      sessionOpen = !hasKey(model.collapsed, sessionKey(w));
      const sid = idNumber(w.sessionId);
      if (serverOpen)
        out.push({
          key: 1000000000 + serverNo * 100000 + (sid >= 0 && sid <= 99999 ? Math.trunc(sid) : 0),
          index,
          label: w.session,
          meta: sessionOpen ? none : plural(c.sessionWindows, "window", "windows"),
          badge: !sessionOpen && c.sessionWaiting > 0 ? utf8Bytes(`${c.sessionWaiting} waiting`) : none,
          glyph: none,
          open: sessionOpen,
          isServer: false,
          isSession: true,
          isWindow: false,
          selected: false,
          waiting: !sessionOpen && c.sessionWaiting > 0,
          busy: false,
          tint: 0,
          flair: -1,
          fl: false,
          f1: none,
          f2: none,
          f3: none,
          f4: none,
          f5: none,
          l1: none,
          l2: none,
          l3: none,
          l4: none,
          l5: none,
        });
    }
    if (!serverOpen || !sessionOpen) continue;
    const wid = idNumber(w.id);
    const tint = tintImage(w.color);
    // Flair, while the view's path budget lasts (src/flair.ts).
    let flair = shown && !flairSwitchOff(w.flairSwitch) ? flairIndex(w.flair) : -1;
    if (flair >= 0) {
      const cost = model.flairCost[flair] ?? FLAIR_BUDGET;
      if (spent + cost > FLAIR_BUDGET) flair = -1;
      else spent += cost;
    }
    const fw = model.flairW;
    out.push({
      key: serverNo * 1000000 + (wid >= 0 && wid <= 999999 ? Math.trunc(wid) : 0),
      index,
      label: concat([utf8Bytes(`${w.index} `), w.name]),
      meta: w.panes > 1 ? utf8Bytes(`${w.panes}`) : none,
      badge: none,
      glyph: glyphOf(w.agent),
      open: true,
      isServer: false,
      isSession: false,
      isWindow: true,
      selected: same(targetOf(w), model.sel),
      waiting: w.agent === "waiting",
      busy: w.agent === "active",
      tint: tint >= 0 && tint <= 12 ? Math.trunc(tint) : 0,
      flair: flair >= 0 && flair <= 99 ? Math.trunc(flair) : -1,
      fl: flair >= 0,
      f1: slotIcon(flair, fw, 0),
      f2: slotIcon(flair, fw, 1),
      f3: slotIcon(flair, fw, 2),
      f4: slotIcon(flair, fw, 3),
      f5: slotIcon(flair, fw, 4),
      l1: slotLabel(flair, fw, 0),
      l2: slotLabel(flair, fw, 1),
      l3: slotLabel(flair, fw, 2),
      l4: slotLabel(flair, fw, 3),
      l5: slotLabel(flair, fw, 4),
    });
  }
  return out;
}

// --- Flair channels (the SDK calls these) ------------------------------------------

/** Which flairs (FLAIRS order) the sidebar shows now. */
function flairsInUse(model: Model): boolean[] {
  const out: boolean[] = [];
  for (let f = 0; f < FLAIRS.length; f++) out.push(false);
  for (const r of rows(model)) if (r.flair >= 0 && r.flair < out.length) out[r.flair] = true;
  return out;
}

/** The vector icons the shown flairs draw (src/flair.ts). */
export function canvasIcons(model: Model): readonly CanvasIconDefinition[] {
  return flairIcons(flairsInUse(model), model.flairW, model.dark);
}

/**
 * One looping animation per flair layer on the sidebar. The SDK finds a
 * layer by its icon's label and how many icons with that label come before
 * it, so this walks the rows in the order app.native draws them.
 */
export function canvasAnimations(model: Model): readonly CanvasAnimation[] {
  const out: CanvasAnimation[] = [];
  const rs = rows(model);
  for (let i = 0; i < rs.length; i++) {
    const f = rs[i]?.flair ?? -1;
    if (f < 0) continue;
    let n = 0; // rows above with the same flair: the layers' occurrence index
    for (let j = 0; j < i; j++) if ((rs[j]?.flair ?? -1) === f) n++;
    for (const layer of flairLayers(f, model.flairW)) if (layer.ms > 0) out.push(flairAnimation(layer, n));
  }
  return out;
}

/** Frames report the view's width; the flair width follows the sidebar. */
export function frameMsg(model: Model, frame: FrameEvent): Msg | null {
  if (!(frame.width > 0)) return null;
  return flairWidth(frame.width, model.split) === model.flairW ? null : { kind: "view_size", width: frame.width };
}

export interface PaletteRow {
  readonly key: number;
  readonly index: number;
  readonly label: Bytes;
  readonly meta: Bytes;
  readonly glyph: Bytes;
  readonly waiting: boolean;
}

/** The palette's matches, best first (list order: servers, sessions, windows). */
export function paletteRows(model: Model): readonly PaletteRow[] {
  const out: PaletteRow[] = [];
  const found = matches(model);
  let n = 0;
  for (const w of found) {
    n = n < 1000 ? n + 1 : n;
    let i = 0;
    for (const v of model.windows) {
      if (same(targetOf(v), targetOf(w))) break;
      i = i < 1000000 ? i + 1 : i;
    }
    const wid = idNumber(w.id);
    out.push({
      key: n * 1000000 + (wid >= 0 && wid <= 999999 ? Math.trunc(wid) : 0),
      index: i,
      label: w.name,
      meta: concat([w.session, utf8Bytes(`:${w.index}  ·  `), w.server]),
      glyph: glyphOf(w.agent),
      waiting: w.agent === "waiting",
    });
  }
  return out;
}

export interface ColorRow {
  readonly key: number;
  readonly index: number; // into TINT_FAMILIES: the set_color payload
  readonly tint: number; // the colour's image id
  readonly label: Bytes; // "● " marks the window's current colour
}

/** The colour picker: one row per HexoKit colour family that matches the filter. */
export function colorRows(model: Model): readonly ColorRow[] {
  const out: ColorRow[] = [];
  const w = findWin(model, model.act);
  const current = w === null ? -1 : tintIndex(w.color);
  for (let f = 0; f < TINT_FAMILIES.length; f++) {
    const family = TINT_FAMILIES[f] ?? "slate";
    if (!colorMatch(model, family)) continue;
    const i = f >= 0 && f <= 10 ? Math.trunc(f) : 0;
    const name = utf8Bytes(family);
    out.push({ key: i + 1, index: i, tint: i + 1, label: i === current ? concat([utf8Bytes("● "), name]) : name });
  }
  return out;
}

export function colorOpen(model: Model): boolean {
  return model.dialog === "color";
}

export interface FlairRow {
  readonly key: number;
  readonly index: number; // into FLAIRS: the set_flair payload
  readonly label: Bytes; // "● " marks the window's current flair
  readonly note: Bytes; // what txn draws
}

/** The flair picker: one row per HexoKit flair name that matches the filter. */
export function flairRows(model: Model): readonly FlairRow[] {
  const out: FlairRow[] = [];
  const w = findWin(model, model.act);
  const current = w === null ? -1 : flairIndex(w.flair);
  for (let f = 0; f < FLAIRS.length; f++) {
    if (!flairMatch(model, f)) continue;
    const i = f >= 0 && f <= 99 ? Math.trunc(f) : 0;
    const name = asciiBytes(FLAIRS[f] ?? "");
    out.push({ key: i + 1, index: i, label: i === current ? concat([utf8Bytes("● "), name]) : name, note: utf8Bytes(FLAIR_NOTES[f] ?? "") });
  }
  return out;
}

export function flairOpen(model: Model): boolean {
  return model.dialog === "flair";
}

/** The picker's "No flair" button; "● " when the window has none. */
export function noFlairLabel(model: Model): Bytes {
  const w = findWin(model, model.act);
  return w !== null && flairIndex(w.flair) < 0 ? utf8Bytes("● No flair") : utf8Bytes("No flair");
}

/** The picker's "No colour" button; "● " when the window has none. */
export function noColorLabel(model: Model): Bytes {
  const w = findWin(model, model.act);
  return w !== null && tintIndex(w.color) < 0 ? utf8Bytes("● No colour") : utf8Bytes("No colour");
}

export function title(model: Model): Bytes {
  const w = findWin(model, model.sel);
  return w === null ? utf8Bytes("No window") : w.name;
}

export function subtitle(model: Model): Bytes {
  const w = findWin(model, model.sel);
  if (w === null) return new Uint8Array(0);
  return concat([w.session, utf8Bytes(`:${w.index}  ·  `), w.server, utf8Bytes("  ·  "), tilde(w.path, model.home)]);
}

/** HexoKit's window note, without its "<epoch>:" prefix. */
export function noteText(model: Model): Bytes {
  const w = findWin(model, model.sel);
  if (w === null || w.note.length === 0) return new Uint8Array(0);
  for (let i = 0; i < w.note.length; i++) {
    const c = w.note[i] ?? 0;
    if (c === 58) return i > 0 ? w.note.subarray(i + 1) : w.note;
    if (c < 48 || c > 57) return w.note;
  }
  return w.note;
}

export function agentText(model: Model): Bytes {
  const w = findWin(model, model.sel);
  if (w === null || w.agent === "none") return new Uint8Array(0);
  if (w.agent === "waiting") return utf8Bytes("! waiting on you");
  if (w.agent === "active") return utf8Bytes("● working");
  return utf8Bytes("○ idle");
}

export function hasSel(model: Model): boolean {
  return findWin(model, model.sel) !== null;
}

export function termKey(_model: Model): Bytes {
  return asciiBytes("term");
}

export function statusText(model: Model): Bytes {
  if (model.status.length > 0) return model.status;
  let waiting = 0;
  for (const w of model.windows) if (w.agent === "waiting") waiting++;
  return utf8Bytes(`${model.windows.length} windows  ·  ${waiting} waiting on you  ·  Cmd+K find  ·  Cmd+J next waiting  ·  Cmd+T new window`);
}

// Dialog bindings.
export function dialogOpen(model: Model): boolean {
  return model.dialog !== "none" && model.dialog !== "palette" && model.dialog !== "color" && model.dialog !== "flair";
}
export function paletteOpen(model: Model): boolean {
  return model.dialog === "palette";
}
export function asksName(model: Model): boolean {
  return model.dialog !== "kill_window" && model.dialog !== "kill_session";
}
export function isKill(model: Model): boolean {
  return model.dialog === "kill_window" || model.dialog === "kill_session";
}
export function dialogTitle(model: Model): Bytes {
  switch (model.dialog) {
    case "rename_window":
      return concat([utf8Bytes('Rename window "'), model.actName, utf8Bytes('"')]);
    case "rename_session":
      return concat([utf8Bytes('Rename session "'), model.actName, utf8Bytes('"')]);
    case "kill_window":
      return concat([utf8Bytes('Kill window "'), model.actName, utf8Bytes('"?')]);
    case "kill_session":
      return concat([utf8Bytes('Kill session "'), model.actName, utf8Bytes('" and all its windows?')]);
    case "new_session":
      return concat([utf8Bytes('New session on "'), model.actName, utf8Bytes('"')]);
    case "new_server":
      return utf8Bytes("New tmux server");
    case "color":
      return concat([utf8Bytes('Colour for "'), model.actName, utf8Bytes('"')]);
    case "flair":
      return concat([utf8Bytes('Flair for "'), model.actName, utf8Bytes('"')]);
    case "palette":
    case "none":
      return new Uint8Array(0);
  }
}
export function dialogPlaceholder(model: Model): Bytes {
  if (model.dialog === "new_server") return utf8Bytes("Server name, for example: work");
  if (model.dialog === "new_session") return utf8Bytes("Session name");
  return utf8Bytes("Name");
}
export function confirmLabel(model: Model): Bytes {
  if (model.dialog === "kill_window" || model.dialog === "kill_session") return utf8Bytes("Kill");
  if (model.dialog === "new_session" || model.dialog === "new_server") return utf8Bytes("Create");
  return utf8Bytes("Rename");
}
export function fieldText(model: Model): Bytes {
  return model.field.text;
}
export function hintText(model: Model): Bytes {
  return model.hint;
}
export function hasHint(model: Model): boolean {
  return model.hint.length > 0;
}
