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

import { Cmd, Sub, asciiBytes, utf8Bytes } from "@native-sdk/core";
import { type TerminalState } from "@native-sdk/core/events";
import { type Bytes, concat, eq, idNumber, parseNat, splitOn, tilde } from "./text.ts";

export type Agent = "waiting" | "active" | "idle" | "none";
export type TermPhase = "off" | "live" | "stopping";
export type PtyState = "output" | "exit";
export type PtyExitReason = "exited" | "signaled" | "cancelled" | "rejected" | "spawn_failed";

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
  readonly split: number;
}

export type Msg =
  | { readonly kind: "booted"; readonly at: number }
  | { readonly kind: "home"; readonly value: Bytes }
  | { readonly kind: "tick"; readonly at: number }
  | { readonly kind: "listed"; readonly code: number; readonly output: Bytes }
  | { readonly kind: "list_err"; readonly reason: Bytes }
  | { readonly kind: "pick"; readonly index: number }
  | { readonly kind: "switched"; readonly code: number; readonly output: Bytes }
  | { readonly kind: "switch_err"; readonly reason: Bytes }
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
  | { readonly kind: "split_resized"; readonly fraction: number };

export const envMsgs = [{ env: "HOME", msg: "home" }] as const;

export const viewUnbound = [
  "booted",
  "home",
  "tick",
  "listed",
  "list_err",
  "switched",
  "switch_err",
  "term",
  "shown",
  "pending",
  "group",
  "nonce",
  "seq",
  "listing",
  "loaded",
  "windows",
  "sel",
  "status",
  "statusError",
] as const;

const NONE: Target = { server: new Uint8Array(0), sessionId: new Uint8Array(0), id: new Uint8Array(0) };

export function initialModel(): Model | [Model, Cmd<Msg>] {
  const model: Model = {
    windows: [],
    sel: NONE,
    shown: NONE,
    pending: NONE,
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
    split: Math.fround(0.24),
  };
  return [model, Cmd.batch([Cmd.now("booted"), Cmd.spawn(listArgv(), { collect: true, exit: "listed", err: "list_err" })])];
}

export function subscriptions(_model: Model): Sub<Msg> {
  return Sub.timer("list", 2000, "tick");
}

// --- tmux -------------------------------------------------------------------

// Every script starts with this: Finder starts apps with a short PATH, and
// an app started from inside tmux must not look like a nested client.
function sh(script: Bytes): Bytes[] {
  return [
    asciiBytes("/bin/sh"),
    asciiBytes("-c"),
    concat([asciiBytes('PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"; unset TMUX TMUX_PANE; '), script]),
    asciiBytes("txn"),
  ];
}

/** One line per window on every server: W, server, then the fields parseList reads. */
function listArgv(): Bytes[] {
  return sh(
    asciiBytes(
      'd="${TMUX_TMPDIR:-/tmp}/tmux-$(id -u)"; for s in "$d"/*; do [ -S "$s" ] || continue; n="${s##*/}"; case " ${TX_SKIP_SERVERS:-rk-daemon} " in *" $n "*) continue ;; esac; tmux -L "$n" list-windows -a -F "W\t$n\t#{session_id}\t#{session_name}\t#{window_id}\t#{window_index}\t#{window_name}\t#{P:#{@rk_pane_agent_state} }\t#{pane_current_path}\t#{window_panes}\t#{@rk_win_note}" 2>/dev/null; done; exit 0',
    ),
  );
}

/** The terminal: a hidden session grouped with the window's session, attached in the pty. */
function attachArgv(t: Target, group: Bytes): Bytes[] {
  const script = asciiBytes('exec tmux -L "$1" new-session -t "$2" -s "$4" \\; set-option destroy-unattached on \\; select-window -t "$4:$3"');
  return [...sh(script), t.server, t.sessionId, t.id, group];
}

/** Switch the terminal's hidden session to another window of the same session. */
function selectArgv(t: Target, group: Bytes): Bytes[] {
  return [...sh(asciiBytes('tmux -L "$1" select-window -t "$2:$3"')), t.server, group, t.id];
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
    if (f.length < 11) continue;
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
      note: f[10] ?? new Uint8Array(0),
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

// --- Effects as data ----------------------------------------------------------
// A Cmd may only be built in update's return, so the helpers below return
// what to do (Fx), and update turns it into the Cmd in one place.

export type Fx =
  | { readonly kind: "none" }
  | { readonly kind: "list" }
  | { readonly kind: "attach" } // start the terminal on model.shown, in model.group
  | { readonly kind: "switch" } // select model.shown in the running terminal
  | { readonly kind: "stop" }; // kill the terminal; model.pending attaches after

export interface Step {
  readonly model: Model;
  readonly fx: Fx;
}

const NO_FX: Fx = { kind: "none" };

/** Start a terminal on `t`. */
function startTerm(model: Model, t: Target): Step {
  const seq = model.seq < 1000000 ? model.seq + 1 : 1;
  const group = utf8Bytes(`_txn-${model.nonce}-${seq}`);
  return { model: { ...model, seq, group, term: "live", shown: t, pending: NONE }, fx: { kind: "attach" } };
}

/** Show `t`: switch windows in place, or restart the terminal on another session. */
function showIn(model: Model, t: Target): Step {
  if (model.term === "live" && eq(model.shown.server, t.server) && eq(model.shown.sessionId, t.sessionId)) {
    if (eq(model.shown.id, t.id)) return { model, fx: NO_FX };
    return { model: { ...model, shown: t }, fx: { kind: "switch" } };
  }
  if (model.term === "live") return { model: { ...model, term: "stopping", pending: t }, fx: { kind: "stop" } };
  if (model.term === "stopping") return { model: { ...model, pending: t }, fx: NO_FX };
  return startTerm(model, t);
}

/** The window to show when nothing is selected: the first one waiting on you, else the first. */
function defaultWin(windows: readonly Win[]): Win | null {
  for (const w of windows) if (w.agent === "waiting") return w;
  // A loop, not `windows[0] ?? null`: scriptc 0.11.1 traps on that when empty.
  for (const w of windows) return w;
  return null;
}

/** The pure transition: the next model and the effect to run. */
function step(model: Model, msg: Msg): Step {
  switch (msg.kind) {
    case "booted":
      return { model: { ...model, nonce: msg.at % 1000000 }, fx: NO_FX };
    case "home":
      return { model: { ...model, home: msg.value }, fx: NO_FX };
    case "tick":
      if (model.listing) return { model, fx: NO_FX };
      return { model: { ...model, listing: true }, fx: { kind: "list" } };
    case "list_err":
      return {
        model: { ...model, listing: false, status: concat([utf8Bytes("Could not list tmux: "), msg.reason]), statusError: true },
        fx: NO_FX,
      };
    case "listed": {
      const windows = parseList(msg.output);
      const empty = windows.length === 0;
      const next: Model = {
        ...model,
        windows,
        listing: false,
        loaded: true,
        status: empty ? utf8Bytes("No tmux servers found. Start one with: tmux new-session") : model.statusError ? model.status : new Uint8Array(0),
        statusError: empty ? false : model.statusError,
      };
      if (!isNone(next.sel) && findWin(next, next.sel) !== null) return { model: next, fx: NO_FX };
      const first = defaultWin(windows);
      if (first === null) return { model: { ...next, sel: NONE }, fx: NO_FX };
      return showIn({ ...next, sel: targetOf(first) }, targetOf(first));
    }
    case "pick": {
      const w = model.windows[msg.index];
      if (w === undefined) return { model, fx: NO_FX };
      const t = targetOf(w);
      return showIn({ ...model, sel: t, status: new Uint8Array(0), statusError: false }, t);
    }
    case "switched":
      // A float compare keeps code an f64: scriptc 0.11.1 cannot prove its own
      // facade for an i64 number_bytes field (SC4022).
      if (msg.code > -0.5 && msg.code < 0.5) return { model, fx: NO_FX };
      return { model: { ...model, status: concat([utf8Bytes("tmux: "), msg.output]), statusError: true }, fx: NO_FX };
    case "switch_err":
      return { model: { ...model, status: concat([utf8Bytes("tmux: "), msg.reason]), statusError: true }, fx: NO_FX };
    case "term":
      if (msg.state === "output") return { model, fx: NO_FX };
      // The terminal exited: we stopped it to show another session, or tmux ended.
      if (!isNone(model.pending)) return startTerm({ ...model, term: "off" }, model.pending);
      return {
        model: { ...model, term: "off", shown: NONE, status: utf8Bytes("The terminal closed. Click a window to open it again."), statusError: false },
        fx: NO_FX,
      };
    case "term_state":
      return { model: { ...model, scrollback: msg.state.scrollback >>> 0 }, fx: NO_FX };
    case "split_resized":
      return { model: { ...model, split: Math.fround(msg.fraction) }, fx: NO_FX };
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
      return [m, Cmd.ptySpawn(attachArgv(m.shown, m.group), { key: "term", event: "term", cols: 120, rows: 36 })];
    case "switch":
      return [m, Cmd.spawn(selectArgv(m.shown, m.group), { collect: true, exit: "switched", err: "switch_err" })];
    case "stop":
      return [m, Cmd.ptyKill("term")];
  }
}

// --- View helpers (bound by app.native) -------------------------------------

export interface Row {
  readonly key: number;
  readonly index: number; // into model.windows, for window rows
  readonly label: Bytes;
  readonly meta: Bytes;
  readonly glyph: Bytes;
  readonly isServer: boolean;
  readonly isSession: boolean;
  readonly isWindow: boolean;
  readonly selected: boolean;
  readonly waiting: boolean;
  readonly busy: boolean;
}

function glyphOf(a: Agent): Bytes {
  if (a === "waiting") return utf8Bytes("!");
  if (a === "active") return utf8Bytes("●");
  if (a === "idle") return utf8Bytes("○");
  return utf8Bytes(" ");
}

function waitingOn(windows: readonly Win[], server: Bytes): number {
  let n = 0;
  for (const w of windows) if (w.agent === "waiting" && eq(w.server, server)) n++;
  return n;
}

/** The sidebar: a server row, then each session row with its windows. */
export function rows(model: Model): readonly Row[] {
  const out: Row[] = [];
  let server: Bytes = new Uint8Array(0);
  let session: Bytes = new Uint8Array(0);
  let serverNo = 0;
  for (let i = 0; i < model.windows.length; i++) {
    const w = model.windows[i];
    if (w === undefined) continue;
    if (i === 0 || !eq(w.server, server)) {
      server = w.server;
      session = new Uint8Array(0);
      serverNo = serverNo < 999 ? serverNo + 1 : serverNo;
      const waiting = waitingOn(model.windows, w.server);
      out.push({
        key: 2000000000 + serverNo,
        index: -1,
        label: w.server,
        meta: waiting > 0 ? utf8Bytes(`${waiting} waiting`) : new Uint8Array(0),
        glyph: new Uint8Array(0),
        isServer: true,
        isSession: false,
        isWindow: false,
        selected: false,
        waiting: waiting > 0,
        busy: false,
      });
    }
    if (!eq(w.sessionId, session)) {
      session = w.sessionId;
      const sid = idNumber(w.sessionId);
      out.push({
        key: 1000000000 + serverNo * 100000 + (sid >= 0 && sid <= 99999 ? Math.trunc(sid) : 0),
        index: -1,
        label: w.session,
        meta: new Uint8Array(0),
        glyph: new Uint8Array(0),
        isServer: false,
        isSession: true,
        isWindow: false,
        selected: false,
        waiting: false,
        busy: false,
      });
    }
    const wid = idNumber(w.id);
    out.push({
      key: serverNo * 1000000 + (wid >= 0 && wid <= 999999 ? Math.trunc(wid) : 0),
      index: i >= 0 && i < 1000000 ? Math.trunc(i) : -1,
      label: concat([utf8Bytes(`${w.index} `), w.name]),
      meta: w.panes > 1 ? utf8Bytes(`${w.panes}`) : new Uint8Array(0),
      glyph: glyphOf(w.agent),
      isServer: false,
      isSession: false,
      isWindow: true,
      selected: same(targetOf(w), model.sel),
      waiting: w.agent === "waiting",
      busy: w.agent === "active",
    });
  }
  return out;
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

export function agentText(model: Model): Bytes {
  const w = findWin(model, model.sel);
  if (w === null || w.agent === "none") return new Uint8Array(0);
  if (w.agent === "waiting") return utf8Bytes("! waiting on you");
  if (w.agent === "active") return utf8Bytes("● working");
  return utf8Bytes("○ idle");
}

export function termKey(_model: Model): Bytes {
  return asciiBytes("term");
}

export function statusText(model: Model): Bytes {
  if (model.status.length > 0) return model.status;
  let waiting = 0;
  for (const w of model.windows) if (w.agent === "waiting") waiting++;
  return utf8Bytes(`${model.windows.length} windows  ·  ${waiting} waiting on you`);
}
