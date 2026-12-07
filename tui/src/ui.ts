// txui: tx as a Slack-like app. Servers are the workspaces in the left rail,
// sessions are sidebar sections, windows are the channels in them, and the
// main pane shows the selected window live, with a message box under it.
//
// Mouse: click selects, double-click goes there, right-click opens a menu.
// The view is drawn from `state` on every frame (tui's model); `hits` records
// what each clickable cell does, rebuilt every frame.

import {
  type Color,
  center,
  drawBox,
  type Frame,
  Input,
  type Key,
  matchesShortcut,
  type Rect,
  type StyleInput,
  text,
  truncate,
  widthOf,
} from "tui"
import { parseAnsi, type Span } from "./ansi.ts"
import { type PaneBox, place } from "./layout.ts"
import { mix, theme } from "./theme.ts"
import type { Snapshot, Tmux, Win } from "./tmux.ts"

// --- Look -------------------------------------------------------------------

// Colors: Slack's "Raspberry Beret" theme in dark mode (see theme.ts).
const C = {
  rail: theme.railBottom,
  tile: theme.tile,
  side: theme.sideTop,
  sideField: theme.sideField,
  sideBright: theme.sideBright,
  sideText: theme.sideText,
  sideFaint: theme.sideFaint,
  main: theme.main,
  raised: theme.raised,
  line: theme.line,
  text: theme.text,
  muted: theme.muted,
  faint: theme.faint,
  white: theme.bright,
  accent: theme.selected,
  accentText: theme.selectedText,
  badge: theme.badge,
  badgeText: theme.badgeText,
  // An agent waiting on you is Slack's mention; a working agent is Slack's active presence.
  waiting: theme.badge,
  active: theme.presence,
  idle: theme.faint,
  success: theme.green,
  danger: theme.danger,
  dangerText: theme.dangerText,
  here: theme.link,
} as const

/** Row y of a gradient that runs from color top (row r.y) to color bottom (the last row). */
function gradient(top: string, bottom: string, r: Rect, y: number) {
  return mix(top, bottom, r.rows > 1 ? (y - r.y) / (r.rows - 1) : 0)
}

const GLYPH = { waiting: "!", active: "●", idle: "○", "": " " } as const
const GLYPH_COLOR = { waiting: C.waiting, active: C.active, idle: C.idle, "": C.faint } as const

const DOUBLE_CLICK_MS = 400
const STATUS_MS = 6000
/** Errors stay longer, and take the whole status line. */
const ERROR_MS = 10000

// --- State ------------------------------------------------------------------

/** The selected window as it looks now: every pane with its lines. */
interface PreviewPane extends PaneBox {
  lines: Span[][]
}

function noPreview(key = "") {
  return { key, width: 0, height: 0, zoomed: false, panes: [] as PreviewPane[] }
}

type Action =
  | "go"
  | "message"
  | "rename"
  | "newWindow"
  | "joinH"
  | "joinV"
  | "move"
  | "closeWindow"
  | "toggle"
  | "renameSession"
  | "newSession"
  | "closeSession"
  | "newServer"
  | "rail"

interface MenuItem {
  label: string
  keys: string
  action: Action
  danger?: boolean
  /** Why the item cannot work here; it is drawn dim, and choosing it explains why. */
  off?: string
}

interface Menu {
  x: number
  y: number
  title: string
  items: MenuItem[]
  index: number
  target: Target
}

/** What an action works on: a window, a session, or a server. */
type Target =
  | { kind: "window"; win: Win }
  | { kind: "session"; server: string; sessionId: string; session: string }
  | { kind: "server"; server: string }

type DialogState =
  | { kind: "rename"; target: Target }
  | { kind: "newSession"; server: string }
  | { kind: "newServer" }
  | { kind: "confirm"; target: Target }
  | { kind: "switcher"; query: string; index: number }
  | { kind: "help" }

interface Hit {
  rect: Rect
  // Left click, double click, right click (null = nothing).
  left?: () => void
  double?: () => void
  right?: (x: number, y: number) => void
  wheel?: (dir: 1 | -1) => void
}

type Row =
  | { kind: "header" }
  | { kind: "jump" }
  | { kind: "blank" }
  | { kind: "section"; label: string }
  | { kind: "waiting"; win: Win; key: string }
  | { kind: "session"; server: string; sessionId: string; session: string; count: number; open: boolean; key: string }
  | { kind: "window"; win: Win; key: string }
  | { kind: "newSession" }

/** Settings kept between runs (main.ts stores them in a file). */
export interface Prefs {
  /** Server names in the rail: true = shown, false = hidden, unset = shown when the terminal is wide. */
  railWide?: boolean
}

/** The rail is this wide when it hides server names. */
const RAIL_NARROW = 6
/** Unset railWide shows server names from this terminal width. */
const RAIL_AUTO_WIDE = 120

export interface UiOptions {
  /** Called after a successful "go", for example to close a popup. */
  onGo?: () => void
  /** Settings from the last run. */
  prefs?: Prefs
  /** Saves the settings after the user changes one. */
  savePrefs?: (prefs: Prefs) => void
  /** Asks the app to draw again (tui's app.redraw), after async work. */
  redraw?: () => void
  now?: () => number
}

export function createUi(tmux: Tmux, options: UiOptions = {}) {
  const now = options.now ?? Date.now
  const redraw = () => options.redraw?.()

  const state = {
    snap: { servers: [], windows: [], client: null } as Snapshot,
    server: "",
    selected: "", // a row key: "w:<server>:<window id>" or "s:<server>:<session id>"
    collapsed: new Set<string>(),
    scroll: 0,
    preview: noPreview(),
    status: { text: "", error: false, at: 0 },
    menu: null as Menu | null,
    dialog: null as DialogState | null,
    composing: false,
    draft: "",
    lastClick: { key: "", at: 0 },
    railWide: options.prefs?.railWide,
  }
  // What the last frame drew, so the toggle flips what the user sees.
  let railShown = false

  let hits: Hit[] = []
  const styleIds = new Map<string, number>()

  // --- Helpers ----------------------------------------------------------------

  function style(frame: Frame, s: StyleInput): number {
    const key = JSON.stringify(s)
    let id = styleIds.get(key)
    if (id === undefined) {
      id = frame.styles.style(s)
      styleIds.set(key, id)
    }
    return id
  }

  function fill(frame: Frame, rect: Rect, bg: Color) {
    const blank = " ".repeat(Math.max(0, rect.columns))
    for (let y = rect.y; y < rect.y + rect.rows; y++) text(frame, rect.x, y, blank, style(frame, { bg }), rect)
  }

  const winKey = (w: Win) => `w:${w.server}:${w.id}`
  const sessionKey = (server: string, sessionId: string) => `s:${server}:${sessionId}`
  const home = process.env.HOME ?? ""
  const tilde = (p: string) => (home && p.startsWith(home) ? `~${p.slice(home.length)}` : p)

  function say(message: string, error = false) {
    state.status = { text: message, error, at: now() }
    redraw()
  }

  function windowByKey(key: string): Win | undefined {
    const [, server = "", id = ""] = key.split(":")
    return state.snap.windows.find((w) => w.server === server && w.id === id)
  }

  function selectedTarget(): Target | null {
    const key = state.selected
    if (key.startsWith("w:")) {
      const win = windowByKey(key)
      return win ? { kind: "window", win } : null
    }
    if (key.startsWith("s:")) {
      const [, server = "", sessionId = ""] = key.split(":")
      const w = state.snap.windows.find((x) => x.server === server && x.sessionId === sessionId)
      return w ? { kind: "session", server, sessionId, session: w.session } : null
    }
    return null
  }

  const isHere = (w: Win) => state.snap.client?.server === w.server && state.snap.client.windowId === w.id

  function waiting(): Win[] {
    return state.snap.windows.filter((w) => w.agent === "waiting").sort((a, b) => a.since - b.since)
  }

  function sessionsOf(server: string) {
    const out: { sessionId: string; session: string; windows: Win[] }[] = []
    for (const w of state.snap.windows) {
      if (w.server !== server) continue
      let s = out.find((x) => x.sessionId === w.sessionId)
      if (!s) {
        s = { sessionId: w.sessionId, session: w.session, windows: [] }
        out.push(s)
      }
      s.windows.push(w)
    }
    return out
  }

  function rows(): Row[] {
    const out: Row[] = [{ kind: "header" }, { kind: "jump" }, { kind: "blank" }]
    const wait = waiting()
    if (wait.length) {
      out.push({ kind: "section", label: "Waiting on you" })
      for (const win of wait) out.push({ kind: "waiting", win, key: `a:${win.server}:${win.id}` })
      out.push({ kind: "blank" })
    }
    for (const s of sessionsOf(state.server)) {
      const key = sessionKey(state.server, s.sessionId)
      const open = !state.collapsed.has(key)
      out.push({ kind: "session", server: state.server, sessionId: s.sessionId, session: s.session, count: s.windows.length, open, key })
      if (open) for (const win of s.windows) out.push({ kind: "window", win, key: winKey(win) })
    }
    out.push({ kind: "blank" }, { kind: "newSession" })
    return out
  }

  /** Rows the keys move between, in order. A waiting row selects its window. */
  function selectable(): string[] {
    return rows().flatMap((r) => (r.kind === "window" || r.kind === "session" ? [r.key] : r.kind === "waiting" ? [r.key] : []))
  }

  function select(key: string) {
    if (key.startsWith("a:")) key = `w:${key.slice(2)}`
    const win = key.startsWith("w:") ? windowByKey(key) : undefined
    if (win && win.server !== state.server) state.server = win.server
    if (key !== state.selected) {
      state.selected = key
      state.preview = noPreview()
      void refreshPreview()
    }
    redraw()
  }

  // --- Data -----------------------------------------------------------------

  async function refresh() {
    const snap = await tmux.snapshot()
    state.snap = snap
    if (!snap.servers.includes(state.server)) {
      state.server = snap.client?.server ?? snap.servers.find((s) => snap.windows.some((w) => w.server === s)) ?? snap.servers[0] ?? ""
    }
    // Keep the selection on something that still exists; start on the window you are in.
    const exists = state.selected.startsWith("w:") ? !!windowByKey(state.selected) : selectedTarget() !== null
    if (!exists) {
      const here = snap.client ? snap.windows.find((w) => w.server === snap.client?.server && w.id === snap.client.windowId) : undefined
      const first = here ?? snap.windows.find((w) => w.server === state.server)
      state.selected = first ? winKey(first) : ""
      state.preview = noPreview()
    }
    redraw()
  }

  async function refreshPreview() {
    const target = selectedTarget()
    if (target?.kind !== "window") {
      state.preview = noPreview(state.selected)
      return
    }
    const key = state.selected
    const shot = await tmux.capture(target.win.server, target.win.id)
    if (state.selected !== key) return
    if (!shot) {
      state.preview = noPreview(key)
      redraw()
      return
    }
    const panes = shot.panes.map((p) => {
      const lines = parseAnsi(p.text)
      // A shell often leaves blank rows under its prompt: show the bottom of the content.
      while (lines.length && lines[lines.length - 1]?.every((s) => s.text.trim() === "")) lines.pop()
      return { x: p.x, y: p.y, width: p.width, height: p.height, active: p.active, lines }
    })
    state.preview = { key, width: shot.width, height: shot.height, zoomed: shot.zoomed, panes }
    redraw()
  }

  // --- Actions --------------------------------------------------------------

  // Actions run one after another, in the order they were asked for.
  let queue: Promise<void> = Promise.resolve()
  function act(work: () => Promise<string | null>, done: string, after?: () => void): Promise<void> {
    queue = queue.then(async () => {
      try {
        const err = await work()
        if (err) say(err, true)
        else {
          say(done)
          after?.()
        }
      } catch (e) {
        say(String(e), true)
      }
      await refresh()
      await refreshPreview()
    })
    return queue
  }

  function run(action: Action, target: Target | null) {
    state.menu = null
    if (!target) return
    const win = target.kind === "window" ? target.win : null
    switch (action) {
      case "go":
        if (win) void act(() => tmux.jump(win.server, win.id), `→ ${win.server} ${win.session}:${win.index} ${win.name}`, options.onGo)
        break
      case "message":
        if (win) {
          select(winKey(win))
          state.composing = true
        }
        break
      case "rename":
      case "renameSession":
        state.dialog = { kind: "rename", target }
        break
      case "newWindow":
        if (win) void act(() => tmux.newWindow(win.server, win.id), "new window", options.onGo)
        else if (target.kind === "session") {
          const first = state.snap.windows.find((w) => w.server === target.server && w.sessionId === target.sessionId)
          if (first) void act(() => tmux.newWindow(first.server, first.id), "new window", options.onGo)
        }
        break
      case "joinH":
        if (win) void act(() => tmux.join(win.server, win.id, "-h"), `${win.name} joined your window, side by side`)
        break
      case "joinV":
        if (win) void act(() => tmux.join(win.server, win.id, "-v"), `${win.name} joined your window, stacked`)
        break
      case "move":
        if (win) void act(() => tmux.move(win.server, win.id), `${win.name} moved into your session`, options.onGo)
        break
      case "closeWindow":
      case "closeSession":
        state.dialog = { kind: "confirm", target }
        break
      case "toggle":
        if (target.kind === "session") {
          const key = sessionKey(target.server, target.sessionId)
          if (state.collapsed.has(key)) state.collapsed.delete(key)
          else state.collapsed.add(key)
        }
        break
      case "newSession":
        state.dialog = { kind: "newSession", server: target.kind === "window" ? target.win.server : target.server }
        break
      case "newServer":
        state.dialog = { kind: "newServer" }
        break
      case "rail":
        toggleRail()
        break
    }
    redraw()
  }

  /** Show or hide the server names in the rail, and keep the choice for the next run. */
  function toggleRail() {
    state.railWide = !railShown
    options.savePrefs?.({ railWide: state.railWide })
    redraw()
  }

  /** Rail width: narrow (labels only) or wide enough for the longest server name. */
  function railWidth(columns: number): number {
    if (!(state.railWide ?? columns >= RAIL_AUTO_WIDE)) return RAIL_NARROW
    const longest = Math.max(widthOf("New server"), ...state.snap.servers.map((s) => widthOf(s)))
    // "▌ ex " + name + " ! "
    const wide = Math.min(RAIL_NARROW + longest + 3, 28, Math.floor(columns * 0.25))
    return wide >= RAIL_NARROW + 8 ? wide : RAIL_NARROW
  }

  function windowMenu(win: Win, x: number, y: number): Menu {
    // tmux joins and moves panes only inside one server.
    const mine = state.snap.client?.server
    const off = mine && mine !== win.server ? "other server" : undefined
    return {
      x,
      y,
      title: `# ${win.name}`,
      index: 0,
      target: { kind: "window", win },
      items: [
        { label: "Go to window", keys: "↵", action: "go" },
        { label: "Send a message", keys: "i", action: "message" },
        { label: "Rename…", keys: "F2", action: "rename" },
        { label: "New window next to it", keys: "^n", action: "newWindow" },
        { label: "Join my window: side by side", keys: "^v", action: "joinH", off },
        { label: "Join my window: stacked", keys: "^x", action: "joinV", off },
        { label: "Move into my session", keys: "^t", action: "move", off },
        { label: "Close window…", keys: "^w", action: "closeWindow", danger: true },
      ],
    }
  }

  function sessionMenu(server: string, sessionId: string, session: string, x: number, y: number): Menu {
    const open = !state.collapsed.has(sessionKey(server, sessionId))
    return {
      x,
      y,
      title: session,
      index: 0,
      target: { kind: "session", server, sessionId, session },
      items: [
        { label: "New window", keys: "^n", action: "newWindow" },
        { label: "Rename session…", keys: "F2", action: "renameSession" },
        { label: open ? "Collapse" : "Expand", keys: "↵", action: "toggle" },
        { label: "New session…", keys: "S", action: "newSession" },
        { label: "Close session…", keys: "^w", action: "closeSession", danger: true },
      ],
    }
  }

  function serverMenu(server: string, x: number, y: number): Menu {
    return {
      x,
      y,
      title: server,
      index: 0,
      target: { kind: "server", server },
      items: [
        { label: "New session…", keys: "S", action: "newSession" },
        { label: "New server…", keys: "N", action: "newServer" },
        { label: railShown ? "Hide server names" : "Show server names", keys: "e", action: "rail" },
      ],
    }
  }

  function menuFor(target: Target, x: number, y: number): Menu {
    if (target.kind === "window") return windowMenu(target.win, x, y)
    if (target.kind === "session") return sessionMenu(target.server, target.sessionId, target.session, x, y)
    return serverMenu(target.server, x, y)
  }

  function openMenu(menu: Menu) {
    state.composing = false
    state.menu = menu
    redraw()
  }

  /** Left click on a selectable row: select it; a second click soon after goes there. */
  function clickRow(key: string) {
    const t = now()
    const double = state.lastClick.key === key && t - state.lastClick.at < DOUBLE_CLICK_MS
    state.lastClick = { key: double ? "" : key, at: t }
    select(key)
    if (!double) return
    const target = selectedTarget()
    if (target?.kind === "window") run("go", target)
    else if (target?.kind === "session") run("toggle", target)
  }

  // --- Drawing ----------------------------------------------------------------

  function view(frame: Frame) {
    hits = []
    const { columns: W, rows: H } = frame.rect
    fill(frame, frame.rect, C.main)
    const railW = railWidth(W)
    railShown = railW > RAIL_NARROW
    const sideW = Math.max(24, Math.min(38, Math.floor(W * 0.24)))
    const body = H - 1
    drawRail(frame, { x: 0, y: 0, columns: railW, rows: body })
    drawSidebar(frame, { x: railW, y: 0, columns: sideW, rows: body })
    drawMain(frame, { x: railW + sideW, y: 0, columns: Math.max(0, W - railW - sideW), rows: body })
    drawStatus(frame, { x: 0, y: H - 1, columns: W, rows: 1 })
    drawMenu(frame)
    drawDialogs(frame)
  }

  function drawRail(frame: Frame, r: Rect) {
    const bgAt = (y: number) => gradient(theme.railTop, theme.railBottom, r, y)
    for (let y = r.y; y < r.y + r.rows; y++) fill(frame, { ...r, y, rows: 1 }, bgAt(y))
    const wide = r.columns > RAIL_NARROW
    // Top row: the button that shows or hides the server names.
    text(frame, r.x + 2, r.y, wide ? "«  Servers" : "»", style(frame, { fg: C.sideFaint, bg: bgAt(r.y) }), r)
    hits.push({ rect: { x: r.x, y: r.y, columns: r.columns, rows: 1 }, left: toggleRail })
    let y = r.y + 2
    const labels = railLabels(state.snap.servers)
    const nameW = r.columns - RAIL_NARROW - 3
    for (const server of state.snap.servers) {
      if (y + 1 >= r.y + r.rows - 2) break
      const selected = server === state.server
      const tile = ` ${(labels.get(server) ?? "").padEnd(2)} `
      const bg = bgAt(y)
      if (selected) text(frame, r.x, y, "▌", style(frame, { fg: C.sideBright, bg }))
      text(frame, r.x + 1, y, tile, style(frame, { fg: selected ? C.accentText : C.sideBright, bg: selected ? C.accent : C.tile, bold: selected }))
      if (wide) {
        const name = truncate(server, nameW)
        text(frame, r.x + RAIL_NARROW, y, name, style(frame, { fg: selected ? C.sideBright : C.sideText, bg, bold: selected }), r)
      }
      const waits = state.snap.windows.some((w) => w.server === server && w.agent === "waiting")
      if (waits) text(frame, wide ? r.x + r.columns - 2 : r.x + 5, y, "!", style(frame, { fg: C.badgeText, bg: C.badge, bold: true }))
      const tileRect = { x: r.x, y, columns: r.columns, rows: 1 }
      hits.push({
        rect: tileRect,
        left: () => {
          state.server = server
          const first = state.snap.windows.find((w) => w.server === server)
          select(first ? winKey(first) : "")
        },
        right: (x, yy) => openMenu(serverMenu(server, x, yy)),
      })
      y += 2
    }
    const plusY = r.y + r.rows - 2
    text(frame, r.x + 1, plusY, " +  ", style(frame, { fg: C.sideText, bg: C.tile }))
    if (wide) text(frame, r.x + RAIL_NARROW, plusY, truncate("New server", nameW), style(frame, { fg: C.sideText, bg: bgAt(plusY) }), r)
    hits.push({ rect: { x: r.x, y: plusY, columns: r.columns, rows: 1 }, left: () => run("newServer", { kind: "server", server: "" }) })
  }

  function drawSidebar(frame: Frame, r: Rect) {
    const bgAt = (y: number) => gradient(theme.sideTop, theme.sideBottom, r, y)
    for (let y = r.y; y < r.y + r.rows; y++) fill(frame, { ...r, y, rows: 1 }, bgAt(y))
    const all = rows()
    // Keep the selected row in view.
    const selIndex = all.findIndex((row) => "key" in row && (row.key === state.selected || row.key === `a:${state.selected.slice(2)}`))
    if (selIndex >= 0) {
      if (selIndex < state.scroll) state.scroll = selIndex
      if (selIndex >= state.scroll + r.rows) state.scroll = selIndex - r.rows + 1
    }
    state.scroll = Math.max(0, Math.min(state.scroll, Math.max(0, all.length - r.rows)))
    hits.push({
      rect: r,
      wheel: (dir) => {
        state.scroll = Math.max(0, Math.min(state.scroll + dir * 3, Math.max(0, all.length - r.rows)))
        redraw()
      },
    })
    const inner = r.columns - 2
    for (let i = 0; i < r.rows; i++) {
      const row = all[state.scroll + i]
      if (!row) break
      const y = r.y + i
      const line = { x: r.x, y, columns: r.columns, rows: 1 }
      const selected = "key" in row && (row.key === state.selected || (row.kind === "waiting" && state.selected === `w:${row.key.slice(2)}`))
      const bg = selected ? C.accent : bgAt(y)
      if (selected) fill(frame, line, C.accent)
      const at = (x: number, s: string, st: StyleInput) => text(frame, r.x + x, y, s, style(frame, { bg, ...st }), line)
      switch (row.kind) {
        case "header": {
          at(1, truncate(state.server || "no tmux server", inner - 2), { fg: C.sideBright, bold: true })
          at(r.columns - 2, "⌄", { fg: C.sideText })
          hits.push({ rect: line, left: () => openMenu(serverMenu(state.server, r.x + 1, y + 1)), right: (x, yy) => openMenu(serverMenu(state.server, x, yy)) })
          break
        }
        case "jump": {
          const box = { x: r.x + 1, y, columns: r.columns - 2, rows: 1 }
          fill(frame, box, C.sideField)
          text(frame, box.x + 1, y, "⌕ Jump to…", style(frame, { fg: C.sideText, bg: C.sideField }), box)
          text(frame, box.x + box.columns - 4, y, "^k", style(frame, { fg: C.sideFaint, bg: C.sideField }), box)
          hits.push({ rect: box, left: () => openSwitcher() })
          break
        }
        case "section":
          at(1, row.label, { fg: C.waiting, bold: true })
          break
        case "waiting": {
          const w = row.win
          at(1, "!", { fg: selected ? C.accentText : C.waiting, bold: true })
          const where = `${w.server}·${w.session}`
          const name = truncate(w.name, Math.max(4, inner - widthOf(where) - 4))
          at(3, name, { fg: selected ? C.accentText : C.sideText, bold: true })
          at(r.columns - 1 - widthOf(truncate(where, inner - widthOf(name) - 4)), truncate(where, inner - widthOf(name) - 4), { fg: selected ? C.accentText : C.sideFaint })
          hits.push({ rect: line, left: () => clickRow(row.key), double: undefined, right: (x, yy) => openMenu(windowMenu(w, x, yy)) })
          break
        }
        case "session": {
          at(1, row.open ? "▾" : "▸", { fg: selected ? C.accentText : C.sideText })
          const label = truncate(row.session, inner - 6)
          at(3, label, { fg: selected ? C.accentText : C.sideText, bold: true })
          if (!row.open) at(4 + widthOf(label), String(row.count), { fg: selected ? C.accentText : C.sideFaint })
          at(r.columns - 2, "+", { fg: selected ? C.accentText : C.sideFaint })
          const target: Target = { kind: "session", server: row.server, sessionId: row.sessionId, session: row.session }
          hits.push({ rect: { ...line, x: r.x + r.columns - 3, columns: 3 }, left: () => run("newWindow", target) })
          hits.push({ rect: { ...line, columns: r.columns - 3 }, left: () => clickRow(row.key), right: (x, yy) => openMenu(menuFor(target, x, yy)) })
          break
        }
        case "window": {
          const w = row.win
          const here = isHere(w)
          at(3, here ? "▸" : "#", { fg: selected ? C.accentText : here ? C.here : C.sideFaint, bold: here })
          at(5, truncate(w.name, inner - 7), { fg: selected ? C.accentText : here ? C.sideBright : C.sideText, bold: here || w.agent === "waiting" })
          at(r.columns - 2, GLYPH[w.agent], { fg: selected ? C.accentText : GLYPH_COLOR[w.agent], bold: w.agent === "waiting" })
          hits.push({ rect: line, left: () => clickRow(row.key), right: (x, yy) => openMenu(windowMenu(w, x, yy)) })
          break
        }
        case "newSession":
          at(1, "+ New session", { fg: C.sideText })
          hits.push({ rect: line, left: () => run("newSession", { kind: "server", server: state.server }) })
          break
        case "blank":
          break
      }
    }
  }

  function drawMain(frame: Frame, r: Rect) {
    if (r.columns < 10) return
    const target = selectedTarget()
    const pad = { x: r.x + 2, columns: r.columns - 4 }
    if (!target) {
      text(frame, pad.x, r.y + 1, state.snap.servers.length ? "Select a window." : "No tmux servers found.", style(frame, { fg: C.muted, bg: C.main }))
      return
    }
    // Header: name and where it is, with buttons on the right.
    const head = { x: r.x, y: r.y, columns: r.columns, rows: 1 }
    let x = pad.x
    if (target.kind === "window") {
      const w = target.win
      x = text(frame, x, r.y, "# ", style(frame, { fg: C.faint, bg: C.main, bold: true }), head)
      x = text(frame, x, r.y, w.name, style(frame, { fg: C.white, bg: C.main, bold: true }), head)
      text(frame, x + 2, r.y, `${w.session}:${w.index} · ${w.server}`, style(frame, { fg: C.muted, bg: C.main }), head)
      const agent = w.agent ? `${GLYPH[w.agent]} ${w.agent}${w.agent === "waiting" && w.since ? ` ${ago(w.since)}` : ""}` : ""
      const zoomed = state.preview.key === state.selected && state.preview.zoomed ? ", zoomed" : ""
      const sub = [tilde(w.path), `${w.panes} pane${w.panes === 1 ? "" : "s"}${zoomed}`, isHere(w) ? "your terminal is here" : ""].filter(Boolean).join(" · ")
      const after = text(frame, pad.x, r.y + 1, truncate(sub, pad.columns), style(frame, { fg: C.muted, bg: C.main }), head.columns ? { ...head, y: r.y + 1 } : head)
      if (agent) text(frame, after + 2, r.y + 1, agent, style(frame, { fg: GLYPH_COLOR[w.agent], bg: C.main, bold: true }), { ...head, y: r.y + 1 })
      button(frame, r.x + r.columns - 2 - 6, r.y, " ⋯ ", C.line, () => openMenu(windowMenu(w, r.x + r.columns - 34, r.y + 1)))
      button(frame, r.x + r.columns - 2 - 14, r.y, " Go ↵ ", C.accent, () => run("go", target))
    } else if (target.kind === "session") {
      x = text(frame, x, r.y, target.session, style(frame, { fg: C.white, bg: C.main, bold: true }), head)
      text(frame, x + 2, r.y, `session · ${target.server}`, style(frame, { fg: C.muted, bg: C.main }), head)
      button(frame, r.x + r.columns - 2 - 6, r.y, " ⋯ ", C.line, () => openMenu(menuFor(target, r.x + r.columns - 30, r.y + 1)))
    }
    text(frame, r.x, r.y + 2, "─".repeat(r.columns), style(frame, { fg: C.line, bg: C.main }))

    const composerH = target.kind === "window" ? 3 : 0
    const body = { x: pad.x, y: r.y + 3, columns: pad.columns, rows: Math.max(0, r.rows - 3 - composerH - 1) }
    if (target.kind === "window") {
      drawPreview(frame, state.preview.key === state.selected ? state.preview : noPreview(), body)
      drawComposer(frame, target.win, { x: pad.x, y: r.y + r.rows - composerH, columns: pad.columns, rows: composerH })
    } else if (target.kind === "session") {
      const wins = state.snap.windows.filter((w) => w.server === target.server && w.sessionId === target.sessionId)
      wins.slice(0, body.rows).forEach((w, i) => {
        const line = { x: body.x, y: body.y + i, columns: body.columns, rows: 1 }
        let cx = text(frame, body.x, line.y, `${GLYPH[w.agent]} `, style(frame, { fg: GLYPH_COLOR[w.agent], bg: C.main }), line)
        cx = text(frame, cx, line.y, `${w.index} ${w.name}`, style(frame, { fg: C.text, bg: C.main }), line)
        text(frame, cx + 2, line.y, tilde(w.path), style(frame, { fg: C.faint, bg: C.main }), line)
        hits.push({ rect: line, left: () => clickRow(winKey(w)), right: (mx, my) => openMenu(windowMenu(w, mx, my)) })
      })
    }
  }

  /** Every pane of the window in its place, scaled to fit, with tmux-style borders. */
  function drawPreview(frame: Frame, pv: ReturnType<typeof noPreview>, body: Rect) {
    const { panes, borders } = place(pv.panes, pv.width, pv.height, body.columns, body.rows)
    for (const b of borders) {
      text(frame, body.x + b.x, body.y + b.y, b.ch, style(frame, { fg: b.active ? C.success : C.line, bg: C.main }), body)
    }
    for (const { pane, x, y, columns, rows } of panes) {
      if (columns <= 0 || rows <= 0) continue
      const box = { x: body.x + x, y: body.y + y, columns, rows }
      pane.lines.slice(Math.max(0, pane.lines.length - rows)).forEach((spans, i) => {
        let cx = box.x
        for (const s of spans) {
          const st: StyleInput = { ...s.style }
          if (st.bg === undefined || st.bg === "default") st.bg = C.main
          if (st.fg === undefined || st.fg === "default") st.fg = C.text
          cx = text(frame, cx, box.y + i, s.text, style(frame, st), box)
          if (cx >= box.x + box.columns) break
        }
      })
    }
    if (!pv.panes.some((p) => p.lines.length)) text(frame, body.x, body.y, "…", style(frame, { fg: C.faint, bg: C.main }), body)
  }

  function drawComposer(frame: Frame, win: Win, r: Rect) {
    if (r.rows < 3) return
    const inner = drawBox(frame.cells, r, { border: "rounded", style: style(frame, { fg: state.composing ? C.muted : C.line, bg: C.main }) })
    const field = { x: inner.x + 1, y: inner.y, columns: inner.columns - 2, rows: 1 }
    if (state.composing) {
      Input.Root(
        frame,
        {
          id: "composer",
          label: `Message ${win.name}`,
          value: state.draft,
          autoFocus: true,
          placeholder: `Message #${win.name} — Enter sends the text and Enter to it; Esc stops`,
          onValueChange: (value) => {
            state.draft = value
          },
          onSubmit: (value) => {
            state.draft = ""
            if (value.trim() === "") return
            void act(() => tmux.send(win.server, win.id, value), `sent to #${win.name}`)
          },
        },
        (root) => Input.Field(root, field),
      )
    } else {
      text(frame, field.x, field.y, truncate(`Message #${win.name}   (i or click)`, field.columns), style(frame, { fg: C.faint, bg: C.main }), field)
      hits.push({
        rect: r,
        left: () => {
          state.composing = true
          redraw()
        },
      })
    }
  }

  function button(frame: Frame, x: number, y: number, label: string, bg: Color, onClick: () => void) {
    text(frame, x, y, label, style(frame, { fg: bg === C.accent ? C.accentText : C.white, bg, bold: true }))
    hits.push({ rect: { x, y, columns: widthOf(label), rows: 1 }, left: onClick })
  }

  function drawStatus(frame: Frame, r: Rect) {
    fill(frame, r, C.rail)
    const fresh = state.status.text && now() - state.status.at < (state.status.error ? ERROR_MS : STATUS_MS)
    const hint = state.composing
      ? "↵ send   esc stop typing"
      : "↵ go   ^k jump   i message   F2 rename   ^n new   ^v/^x join   ^t move   right-click menu   ? help   q quit"
    const left = fresh ? state.status.text : ""
    let x = r.x + 1
    const error = Boolean(left) && state.status.error
    if (left) x = text(frame, x, r.y, truncate(left, error ? r.columns - 2 : Math.floor(r.columns / 2)), style(frame, { fg: error ? C.dangerText : C.success, bg: C.rail, bold: true }), r) + 3
    if (error) return
    const room = r.x + r.columns - 1 - x
    if (room > 10) {
      const h = truncate(hint, room)
      text(frame, r.x + r.columns - 1 - widthOf(h), r.y, h, style(frame, { fg: C.sideFaint, bg: C.rail }), r)
    }
  }

  function drawMenu(frame: Frame) {
    const m = state.menu
    if (!m) return
    const width = Math.max(widthOf(m.title) + 4, ...m.items.map((i) => widthOf(i.label) + widthOf(i.off ?? i.keys) + 6))
    const height = m.items.length + 2
    const x = Math.max(0, Math.min(m.x, frame.rect.columns - width))
    const y = Math.max(0, Math.min(m.y, frame.rect.rows - height))
    const rect = { x, y, columns: width, rows: height }
    // Hits are searched last to first: outside (closes), then the box, then its items on top.
    const close = () => {
      state.menu = null
      redraw()
    }
    hits.push({ rect: frame.rect, left: close, right: close, wheel: () => {} })
    hits.push({ rect, left: () => {}, right: () => {} })
    fill(frame, rect, C.raised)
    const inner = drawBox(frame.cells, rect, {
      border: "rounded",
      title: m.title,
      style: style(frame, { fg: C.line, bg: C.raised }),
      titleStyle: style(frame, { fg: C.muted, bg: C.raised, bold: true }),
    })
    const pointer = frame.pointer
    m.items.forEach((item, i) => {
      const line = { x: inner.x, y: inner.y + i, columns: inner.columns, rows: 1 }
      if (pointer.y === line.y && pointer.x >= line.x && pointer.x < line.x + line.columns) m.index = i
      const on = i === m.index
      const bg = on ? (item.danger ? C.danger : C.accent) : C.raised
      fill(frame, line, bg)
      const fg = on ? (item.danger ? C.white : C.accentText) : item.off ? C.faint : item.danger ? C.dangerText : C.text
      text(frame, line.x + 1, line.y, item.label, style(frame, { fg, bg }), line)
      const keys = item.off ?? item.keys
      text(frame, line.x + line.columns - 1 - widthOf(keys), line.y, keys, style(frame, { fg: on ? C.white : C.faint, bg, italic: Boolean(item.off) }), line)
      hits.push({ rect: line, left: () => run(item.action, m.target), right: () => run(item.action, m.target) })
    })
  }

  // --- Dialogs ----------------------------------------------------------------

  function openSwitcher() {
    state.menu = null
    state.composing = false
    state.dialog = { kind: "switcher", query: "", index: 0 }
    redraw()
  }

  function matches(query: string): Win[] {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean)
    const list = [...state.snap.windows].sort((a, b) => (a.agent === "waiting" ? 0 : 1) - (b.agent === "waiting" ? 0 : 1))
    return list.filter((w) => {
      const hay = `${w.server} ${w.session} ${w.index} ${w.name} ${tilde(w.path)}`.toLowerCase()
      return words.every((word) => hay.includes(word))
    })
  }

  function closeDialog() {
    state.dialog = null
    redraw()
  }

  /**
   * Dialogs are drawn as overlays, not with tui's Dialog: an open Dialog takes every key and
   * click except Escape, and these dialogs need y/n, arrows and clicks.
   */
  function drawDialogs(frame: Frame) {
    const d = state.dialog
    if (!d) return
    const W = frame.rect.columns
    const H = frame.rect.rows
    let rect = center(frame.rect, Math.min(60, W - 4), 5)
    let title = ""
    if (d.kind === "rename") title = d.target.kind === "window" ? `Rename window ${d.target.win.name}` : "Rename session"
    if (d.kind === "newSession") title = `New session on ${d.server}`
    if (d.kind === "newServer") title = "New tmux server"
    if (d.kind === "confirm") title = d.target.kind === "window" ? `Close window ${d.target.win.name}?` : "Close session?"
    if (d.kind === "switcher") {
      title = "Jump to a window on any server"
      rect = center(frame.rect, Math.min(90, W - 4), Math.min(24, H - 2))
    }
    if (d.kind === "help") {
      title = "txui: mouse and keys"
      rect = center(frame.rect, Math.min(78, W - 4), Math.min(HELP.length + 2, H - 2))
    }
    // A click outside closes it (not a confirm: that needs an answer).
    hits.push({ rect: frame.rect, left: () => d.kind !== "confirm" && closeDialog(), right: () => d.kind !== "confirm" && closeDialog(), wheel: () => {} })
    hits.push({ rect, left: () => d.kind === "help" && closeDialog(), right: () => {} })
    fill(frame, rect, C.raised)
    drawBox(frame.cells, rect, {
      border: "rounded",
      title,
      style: style(frame, { fg: C.line, bg: C.raised }),
      titleStyle: style(frame, { fg: C.white, bg: C.raised, bold: true }),
    })
    const inner = { x: rect.x + 2, y: rect.y + 1, columns: rect.columns - 4, rows: rect.rows - 2 }
    if (d.kind === "rename" || d.kind === "newSession" || d.kind === "newServer") drawNameDialog(frame, d, inner)
    else if (d.kind === "confirm") drawConfirm(frame, d, inner)
    else if (d.kind === "switcher") drawSwitcher(frame, d, inner)
    else
      HELP.slice(0, inner.rows).forEach((line, i) => {
        const heading = line !== "" && !line.startsWith(" ")
        text(frame, inner.x, inner.y + i, line, style(frame, { fg: heading ? C.white : C.text, bg: C.raised, bold: heading }), inner)
      })
  }

  function drawNameDialog(frame: Frame, d: Extract<DialogState, { kind: "rename" | "newSession" | "newServer" }>, r: Rect) {
    const current = d.kind === "rename" ? (d.target.kind === "window" ? d.target.win.name : d.target.kind === "session" ? d.target.session : "") : ""
    const placeholder = d.kind === "newSession" ? "Name (empty: tmux picks one)" : d.kind === "newServer" ? "Name: letters, digits, - and _" : "New name"
    Input.Root(
      frame,
      {
        id: `name-${d.kind}`,
        label: "Name",
        defaultValue: current,
        autoFocus: true,
        placeholder,
        onSubmit: (value) => {
          const name = value.trim()
          state.dialog = null
          if (d.kind === "rename") {
            if (!name) return
            const t = d.target
            if (t.kind === "window") void act(() => tmux.renameWindow(t.win.server, t.win.id, name), `renamed to ${name}`)
            else if (t.kind === "session") void act(() => tmux.renameSession(t.server, t.sessionId, name), `session renamed to ${name}`)
          } else if (d.kind === "newSession") {
            void act(() => tmux.newSession(d.server, name), `new session ${name}`, options.onGo)
          } else if (name) {
            void act(() => tmux.newServer(name), `new server ${name}`, options.onGo)
          }
        },
      },
      (root) => Input.Field(root, { x: r.x, y: r.y, columns: r.columns, rows: 1 }),
    )
    text(frame, r.x, r.y + 2, "↵ ok   esc cancel", style(frame, { fg: C.faint, bg: C.raised }), r)
  }

  function drawConfirm(frame: Frame, d: Extract<DialogState, { kind: "confirm" }>, r: Rect) {
    const t = d.target
    const what = t.kind === "window" ? `The programs in its ${t.win.panes} pane${t.win.panes === 1 ? "" : "s"} stop.` : `Every window in session ${t.kind === "session" ? t.session : ""} closes.`
    text(frame, r.x, r.y, what, style(frame, { fg: C.text, bg: C.raised }), r)
    button(frame, r.x, r.y + 2, " Close (y) ", C.danger, () => confirm(true))
    button(frame, r.x + 13, r.y + 2, " Cancel (n) ", C.line, () => confirm(false))
  }

  function confirm(yes: boolean) {
    const d = state.dialog
    if (d?.kind !== "confirm") return
    state.dialog = null
    if (!yes) return redraw()
    const t = d.target
    if (t.kind === "window") void act(() => tmux.closeWindow(t.win.server, t.win.id), `closed ${t.win.name}`)
    else if (t.kind === "session") void act(() => tmux.closeSession(t.server, t.sessionId), `closed session ${t.session}`)
  }

  function drawSwitcher(frame: Frame, d: Extract<DialogState, { kind: "switcher" }>, r: Rect) {
    Input.Root(
      frame,
      {
        id: "switcher",
        label: "Jump to",
        value: d.query,
        autoFocus: true,
        placeholder: "Type a server, session, window or folder",
        onValueChange: (value) => {
          d.query = value
          d.index = 0
        },
        onSubmit: () => pickSwitcher(),
      },
      (root) => Input.Field(root, { x: r.x, y: r.y, columns: r.columns, rows: 1 }),
    )
    const found = matches(d.query)
    d.index = Math.max(0, Math.min(d.index, found.length - 1))
    const listRows = r.rows - 2
    const start = Math.max(0, d.index - listRows + 1)
    found.slice(start, start + listRows).forEach((w, i) => {
      const y = r.y + 2 + i
      const on = start + i === d.index
      const bg = on ? C.accent : C.raised
      const line = { x: r.x, y, columns: r.columns, rows: 1 }
      fill(frame, line, bg)
      let x = text(frame, r.x, y, `${GLYPH[w.agent]} `, style(frame, { fg: on ? C.white : GLYPH_COLOR[w.agent], bg }), line)
      x = text(frame, x, y, `# ${w.name}`, style(frame, { fg: on ? C.white : C.text, bg, bold: true }), line)
      x = text(frame, x + 2, y, `${w.server} · ${w.session}:${w.index}`, style(frame, { fg: on ? C.white : C.muted, bg }), line)
      text(frame, x + 2, y, tilde(w.path), style(frame, { fg: on ? C.white : C.faint, bg }), line)
      hits.push({
        rect: line,
        left: () => {
          d.index = start + i
          pickSwitcher()
        },
      })
    })
    if (!found.length) text(frame, r.x, r.y + 2, "No window matches.", style(frame, { fg: C.faint, bg: C.raised }), r)
  }

  function pickSwitcher() {
    const d = state.dialog
    if (d?.kind !== "switcher") return
    const w = matches(d.query)[d.index]
    state.dialog = null
    if (w) select(winKey(w))
    redraw()
  }

  // --- Keys and mouse ----------------------------------------------------------

  function keys(key: Key, frame: Frame): boolean {
    if (key.name === "mouse" && key.mouse) return mouse(key)
    const d = state.dialog
    if (d) {
      if (d.kind === "switcher") {
        if (matchesShortcut(key, "down") || matchesShortcut(key, "ctrl+n")) d.index++
        else if (matchesShortcut(key, "up") || matchesShortcut(key, "ctrl+p")) d.index = Math.max(0, d.index - 1)
        else if (matchesShortcut(key, "escape")) closeDialog()
        else return false
        redraw()
        return true
      }
      if (d.kind === "confirm") {
        if (key.alone && (matchesShortcut(key, "y") || matchesShortcut(key, "enter"))) confirm(true)
        else if (matchesShortcut(key, "n") || matchesShortcut(key, "escape")) confirm(false)
        return true
      }
      if (matchesShortcut(key, "escape") || (d.kind === "help" && key.name !== "mouse")) closeDialog()
      // Keys the dialog's text field did not take stay in the dialog.
      return true
    }
    if (state.menu) return menuKeys(key)
    if (state.composing) {
      if (matchesShortcut(key, "escape")) {
        state.composing = false
        redraw()
      }
      // Arrows and the like stay in the message box.
      return true
    }
    const target = selectedTarget()
    const win = target?.kind === "window" ? target.win : null
    const list = selectable()
    const at = list.indexOf(state.selected) >= 0 ? list.indexOf(state.selected) : list.findIndex((k) => k === `a:${state.selected.slice(2)}`)
    const move = (by: number) => {
      if (!list.length) return
      const next = list[Math.max(0, Math.min(list.length - 1, at + by))]
      if (next) select(next)
    }
    if (matchesShortcut(key, "down") || matchesShortcut(key, "j")) move(1)
    else if (matchesShortcut(key, "up") || matchesShortcut(key, "k")) move(-1)
    else if (matchesShortcut(key, "pagedown")) move(10)
    else if (matchesShortcut(key, "pageup")) move(-10)
    else if (matchesShortcut(key, "home")) move(-list.length)
    else if (matchesShortcut(key, "end")) move(list.length)
    else if (matchesShortcut(key, "enter")) run(win ? "go" : "toggle", target)
    else if (matchesShortcut(key, "left") && target?.kind === "session" && !state.collapsed.has(state.selected)) run("toggle", target)
    else if (matchesShortcut(key, "right") && target?.kind === "session" && state.collapsed.has(state.selected)) run("toggle", target)
    else if (matchesShortcut(key, "[") || matchesShortcut(key, "]")) switchServer(key.text === "]" ? 1 : -1)
    else if (matchesShortcut(key, "ctrl+k") || matchesShortcut(key, "/")) openSwitcher()
    else if (matchesShortcut(key, "e")) toggleRail()
    else if (matchesShortcut(key, "i") && win) run("message", target)
    else if (matchesShortcut(key, "f2") || matchesShortcut(key, "r")) run(target?.kind === "session" ? "renameSession" : "rename", target)
    else if (matchesShortcut(key, "ctrl+n")) run("newWindow", target)
    else if (matchesShortcut(key, "ctrl+v")) run("joinH", target)
    else if (matchesShortcut(key, "ctrl+x")) run("joinV", target)
    else if (matchesShortcut(key, "ctrl+t")) run("move", target)
    else if (matchesShortcut(key, "ctrl+w")) run(target?.kind === "session" ? "closeSession" : "closeWindow", target)
    else if (key.alone && matchesShortcut(key, "S")) run("newSession", { kind: "server", server: state.server })
    else if (key.alone && matchesShortcut(key, "N")) run("newServer", { kind: "server", server: state.server })
    else if (matchesShortcut(key, "shift+f10") || matchesShortcut(key, "m")) {
      if (target) openMenu(menuFor(target, Math.floor(frame.rect.columns / 3), Math.floor(frame.rect.rows / 3)))
    } else if (matchesShortcut(key, "?")) state.dialog = { kind: "help" }
    else if (matchesShortcut(key, "q") || matchesShortcut(key, "escape")) quit()
    else return false
    redraw()
    return true
  }

  function menuKeys(key: Key): boolean {
    const m = state.menu
    if (!m) return false
    if (matchesShortcut(key, "down") || matchesShortcut(key, "j")) m.index = (m.index + 1) % m.items.length
    else if (matchesShortcut(key, "up") || matchesShortcut(key, "k")) m.index = (m.index - 1 + m.items.length) % m.items.length
    else if (matchesShortcut(key, "enter")) {
      const item = m.items[m.index]
      if (item) run(item.action, m.target)
    } else if (matchesShortcut(key, "escape") || matchesShortcut(key, "q")) state.menu = null
    redraw()
    return true
  }

  function switchServer(by: number) {
    const list = state.snap.servers
    if (!list.length) return
    const i = (list.indexOf(state.server) + by + list.length) % list.length
    state.server = list[i] ?? state.server
    const first = state.snap.windows.find((w) => w.server === state.server)
    select(first ? winKey(first) : "")
  }

  function mouse(key: Key): boolean {
    const m = key.mouse
    if (!m) return false
    const hit = [...hits].reverse().find((h) => m.x >= h.rect.x && m.x < h.rect.x + h.rect.columns && m.y >= h.rect.y && m.y < h.rect.y + h.rect.rows)
    if (m.action === "move" || m.action === "drag") {
      if (state.menu) redraw() // hover
      return true
    }
    if (!hit) return true
    if (m.action === "scroll-up" || m.action === "scroll-down") {
      hit.wheel?.(m.action === "scroll-up" ? -1 : 1)
      return true
    }
    if (m.action !== "press") return true
    if (m.button === "left") hit.left?.()
    else if (m.button === "right") {
      if (state.menu && !hit.right) state.menu = null
      hit.right?.(m.x, m.y)
    }
    redraw()
    return true
  }

  let quitHandler: () => void = () => process.exit(0)
  function quit() {
    quitHandler()
  }

  return {
    state,
    view,
    keys,
    refresh,
    refreshPreview,
    onQuit(handler: () => void) {
      quitHandler = handler
    },
  }
}

/** Two-letter labels for the rail, unique among the servers: "experiments" → "ex", "txtest2" → "t2". */
export function railLabels(servers: string[]): Map<string, string> {
  const out = new Map<string, string>()
  const used = new Set<string>()
  for (const name of servers) {
    const first = name[0] ?? "?"
    const tries = [name.slice(0, 2), ...[...name.slice(1)].reverse().map((ch) => first + ch), ...[..."0123456789"].map((d) => first + d)]
    const label = tries.find((t) => t.length === 2 && !used.has(t)) ?? name.slice(0, 2)
    used.add(label)
    out.set(name, label)
  }
  return out
}

function ago(since: number) {
  const s = Math.max(0, Math.floor(Date.now() / 1000) - since)
  if (s < 60) return `${s}s`
  if (s < 3600) return `${Math.floor(s / 60)}m`
  return `${Math.floor(s / 3600)}h`
}

const HELP = [
  "Mouse",
  "  click: select a window      double-click: go there (moves your terminal)",
  "  right-click: menu for a window, a session (its header) or a server (rail)",
  "  click » or « at the top of the rail: show or hide the server names",
  "  click the message box to type into the selected window",
  "",
  "Keys",
  "  ↑ ↓ or j k   select            ↵       go (window) / fold (session)",
  "  [ ]          previous / next server   ^k or /  jump to any window",
  "  i            message the window       F2 or r  rename",
  "  ^n           new window next to it    ^w       close (asks first)",
  "  ^v / ^x      join it into your window: side by side / stacked",
  "  ^t           move it into your session",
  "  S / N        new session / new server  m  menu   ?  help   q  quit",
  "  e            show or hide the server names in the rail",
]
