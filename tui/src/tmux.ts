// The tmux side of txui: read every server's windows, find the user's tmux
// client, and run the actions. A port of bin/tx; the comments there explain
// the tmux details (HexoKit's hidden control-mode client, TMUX_PANE, …).

import { execFile } from "node:child_process"
import { readdirSync, statSync } from "node:fs"
import { homedir } from "node:os"
import { basename, join } from "node:path"

export type Agent = "waiting" | "active" | "idle" | ""

export interface Win {
  server: string
  sessionId: string
  session: string
  id: string // window id, @N
  index: number
  name: string
  panes: number
  path: string // folder of the active pane
  agent: Agent // the most urgent agent state of its panes
  since: number // epoch seconds of that state
}

export interface Client {
  server: string
  name: string // tty, e.g. /dev/ttys000
  sessionId: string
  session: string
  windowId: string
  windowIndex: number
  path: string // folder of the client's active pane
}

/** A pane of a window, for the preview. Cells are relative to the window, tx bars left out. */
export interface PaneShot {
  id: string
  x: number
  y: number
  width: number
  height: number
  active: boolean
  text: string // capture-pane -e output
}

/** What a window looks like now: every pane in its place. */
export interface Shot {
  width: number
  height: number
  zoomed: boolean
  panes: PaneShot[]
}

export interface Snapshot {
  servers: string[]
  windows: Win[]
  client: Client | null
}

/** What the app needs from tmux. Tests pass a fake. */
export interface Tmux {
  snapshot(): Promise<Snapshot>
  capture(server: string, windowId: string): Promise<Shot | null>
  /** Each action returns an error message for the status line, or null. */
  jump(server: string, windowId: string): Promise<string | null>
  renameWindow(server: string, windowId: string, name: string): Promise<string | null>
  renameSession(server: string, sessionId: string, name: string): Promise<string | null>
  newWindow(server: string, nextTo: string): Promise<string | null>
  newSession(server: string, name: string): Promise<string | null>
  newServer(name: string): Promise<string | null>
  join(server: string, windowId: string, split: "-h" | "-v"): Promise<string | null>
  move(server: string, windowId: string): Promise<string | null>
  closeWindow(server: string, windowId: string): Promise<string | null>
  closeSession(server: string, sessionId: string): Promise<string | null>
  send(server: string, windowId: string, text: string): Promise<string | null>
}

const TAB = "\t"
const RANK: Record<string, number> = { waiting: 3, active: 2, idle: 1 }

/** Most urgent state of "idle:123 waiting:456 " (one entry per pane). */
export function parseAgent(states: string): { agent: Agent; since: number } {
  let agent: Agent = ""
  let since = 0
  let best = 0
  for (const part of states.split(" ")) {
    const [kind = "", at = "0"] = part.split(":")
    const rank = RANK[kind] ?? 0
    if (rank > best) {
      best = rank
      agent = kind as Agent
      since = Number(at) || 0
    }
  }
  return { agent, since }
}

/** Single quotes for a shell word. */
export function shq(s: string) {
  return `'${s.replaceAll("'", `'\\''`)}'`
}

interface Run {
  ok: boolean
  out: string
  err: string
}

function run(args: string[]): Promise<Run> {
  return new Promise((resolve) => {
    execFile("tmux", args, { timeout: 5000, maxBuffer: 8 << 20 }, (error, stdout, stderr) => {
      resolve({ ok: !error, out: String(stdout), err: String(stderr).trim() || (error ? error.message : "") })
    })
  })
}

export function createTmux(env: Record<string, string | undefined> = process.env): Tmux {
  const sockdir = join(env.TMUX_TMPDIR || "/tmp", `tmux-${process.getuid?.() ?? 0}`)
  const skip = new Set((env.TX_SKIP_SERVERS ?? "rk-daemon").split(/\s+/).filter(Boolean))
  // Inside the prefix key popup: the client that opened it, on this server.
  const popupClient = env.TX_CLIENT || ""
  const popupServer = env.TMUX ? basename(env.TMUX.split(",")[0] ?? "") : ""

  const tmux = (server: string, ...args: string[]) => run(["-L", server, ...args])
  const fail = (r: Run) => (r.ok ? null : r.err || "tmux failed")

  function servers(): string[] {
    let names: string[] = []
    try {
      names = readdirSync(sockdir)
    } catch {
      return []
    }
    return names
      .filter((name) => !skip.has(name))
      .filter((name) => {
        try {
          return statSync(join(sockdir, name)).isSocket()
        } catch {
          return false
        }
      })
      .sort()
  }

  const WIN_FMT = [
    "#{session_id}",
    "#{session_name}",
    "#{window_id}",
    "#{window_index}",
    "#{window_name}",
    "#{window_panes}",
    "#{pane_current_path}",
    "#{P:#{@rk_pane_agent_state} }",
  ].join(TAB)

  const CLIENT_FMT = [
    "#{client_name}",
    "#{client_control_mode}",
    "#{client_activity}",
    "#{session_id}",
    "#{session_name}",
    "#{window_id}",
    "#{window_index}",
    "#{pane_current_path}",
  ].join(TAB)

  async function windowsOf(server: string): Promise<Win[] | null> {
    const r = await tmux(server, "list-windows", "-a", "-F", WIN_FMT)
    if (!r.ok) return null // a dead socket
    const seen = new Set<string>()
    const out: Win[] = []
    for (const line of r.out.split("\n")) {
      if (!line) continue
      const [sessionId = "", session = "", id = "", index = "0", name = "", panes = "1", path = "", states = ""] =
        line.split(TAB)
      // HexoKit's hidden sessions; and one row per window (a linked window keeps its first link).
      if (session.startsWith("_rk-") || seen.has(id)) continue
      seen.add(id)
      out.push({ server, sessionId, session, id, index: Number(index), name, panes: Number(panes), path, ...parseAgent(states) })
    }
    return out
  }

  async function clientsOf(server: string) {
    const r = await tmux(server, "list-clients", "-F", CLIENT_FMT)
    if (!r.ok) return []
    return r.out
      .split("\n")
      .filter(Boolean)
      .map((line) => {
        const [name = "", control = "0", activity = "0", sessionId = "", session = "", windowId = "", index = "0", path = ""] =
          line.split(TAB)
        return {
          server,
          name,
          control: control === "1",
          activity: Number(activity),
          sessionId,
          session,
          windowId,
          windowIndex: Number(index),
          path,
        }
      })
  }

  /** The tmux client to act on: the popup's, else the most recently used real one. */
  async function client(list?: string[]): Promise<Client | null> {
    if (popupClient && popupServer) {
      const found = (await clientsOf(popupServer)).find((c) => c.name === popupClient)
      if (found) return found
    }
    const all = (await Promise.all((list ?? servers()).map(clientsOf))).flat().filter((c) => !c.control)
    all.sort((a, b) => b.activity - a.activity)
    return all[0] ?? null
  }

  async function snapshot(): Promise<Snapshot> {
    const names = servers()
    const lists = await Promise.all(names.map(windowsOf))
    const alive = names.filter((_, i) => lists[i] !== null)
    return { servers: alive, windows: lists.flatMap((l) => l ?? []), client: await client(alive) }
  }

  async function jump(server: string, windowId: string) {
    const c = await client()
    if (!c) return "no tmux terminal is attached: open tmux in a terminal first"
    if (c.server === server) return fail(await tmux(server, "switch-client", "-c", c.name, "-t", windowId))
    // Another server: replace that client with an attach to the other server.
    return fail(
      await tmux(c.server, "detach-client", "-t", c.name, "-E", `tmux -L ${shq(server)} attach-session -t ${shq(windowId)}`),
    )
  }

  /** The client's window on `server`, or an error when the client is elsewhere. */
  async function here(server: string): Promise<Client | string> {
    const c = await client()
    if (!c) return "no tmux terminal is attached"
    if (c.server !== server)
      return `that window is on server ${server}, your terminal on ${c.server}: tmux joins and moves only inside one server. Enter goes there`
    return c
  }

  return {
    snapshot,
    async capture(server, windowId) {
      const fmt = ["#{pane_id}", "#{pane_left}", "#{pane_top}", "#{pane_width}", "#{pane_height}", "#{pane_active}", "#{window_zoomed_flag}", "#{@tx_sidebar}"]
      const r = await tmux(server, "list-panes", "-t", windowId, "-F", fmt.join(TAB))
      if (!r.ok) return null
      const all = r.out
        .split("\n")
        .filter(Boolean)
        .map((line) => {
          const [id = "", left = "", top = "", width = "", height = "", active = "", zoomed = "", bar = ""] = line.split(TAB)
          const n = (v: string) => Number(v) || 0
          return { id, x: n(left), y: n(top), width: n(width), height: n(height), active: active === "1", zoomed: zoomed === "1", bar: bar === "1" }
        })
      const zoomed = all.some((p) => p.zoomed)
      // A zoomed window shows only its active pane. tx bars are left out: txui has its own list.
      let panes = zoomed ? all.filter((p) => p.active) : all.filter((p) => !p.bar)
      if (!panes.length) panes = all
      const x0 = Math.min(...panes.map((p) => p.x))
      const y0 = Math.min(...panes.map((p) => p.y))
      const width = Math.max(...panes.map((p) => p.x + p.width)) - x0
      const height = Math.max(...panes.map((p) => p.y + p.height)) - y0
      const texts = await Promise.all(panes.map((p) => tmux(server, "capture-pane", "-e", "-p", "-t", p.id)))
      return {
        width,
        height,
        zoomed,
        panes: panes.map((p, i) => ({
          id: p.id,
          x: zoomed ? 0 : p.x - x0,
          y: zoomed ? 0 : p.y - y0,
          width: p.width,
          height: p.height,
          active: p.active,
          text: texts[i]?.ok ? texts[i].out : "",
        })),
      }
    },
    jump,
    async renameWindow(server, windowId, name) {
      return fail(await tmux(server, "rename-window", "-t", windowId, name))
    },
    async renameSession(server, sessionId, name) {
      return fail(await tmux(server, "rename-session", "-t", sessionId, name))
    },
    async newWindow(server, nextTo) {
      const path = await tmux(server, "display-message", "-p", "-t", nextTo, "#{pane_current_path}")
      const r = await tmux(server, "new-window", "-d", "-a", "-t", nextTo, "-c", path.out.trim() || homedir(), "-P", "-F", "#{window_id}")
      return fail(r) ?? jump(server, r.out.trim())
    },
    async newSession(server, name) {
      const c = await client()
      const dir = c && c.server === server ? c.path : homedir()
      const args = ["new-session", "-d", ...(name ? ["-s", name] : []), "-c", dir || homedir(), "-P", "-F", "#{window_id}"]
      const r = await tmux(server, ...args)
      return fail(r) ?? jump(server, r.out.trim())
    },
    async newServer(name) {
      if (!/^[A-Za-z0-9_-]+$/.test(name)) return "server names: letters, digits, - and _ only"
      if ((await tmux(name, "list-sessions")).ok) return `server ${name} already exists`
      const c = await client()
      const dir = c?.path || homedir()
      // With HexoKit, rk makes the server, so it gets HexoKit's config and snapshots.
      const rk = await new Promise<string>((resolve) =>
        execFile("sh", ["-c", "command -v rk || command -v hexokit"], (_e, out) => resolve(String(out).trim())),
      )
      if (rk) {
        const made = await new Promise<boolean>((resolve) => execFile(rk, ["mux", "new", name], (e) => resolve(!e)))
        if (!made) return `rk mux new ${name} failed`
        await tmux(name, "respawn-pane", "-k", "-t", `=${name}:`, "-c", dir)
      } else {
        const files = c ? (await tmux(c.server, "display-message", "-p", "#{config_files}")).out.trim() : ""
        const conf = files && !files.includes(",") ? ["-f", files] : []
        const r = await run([...conf, "-L", name, "new-session", "-d", "-s", name, "-c", dir])
        if (!r.ok) return fail(r)
      }
      const first = (await tmux(name, "list-windows", "-t", `=${name}`, "-F", "#{window_id}")).out.split("\n")[0] ?? ""
      return jump(name, first)
    },
    async join(server, windowId, split) {
      const c = await here(server)
      if (typeof c === "string") return c
      if (c.windowId === windowId) return "that is the window you are in"
      // Your pane, not the tx bar: "1" = active pane, "11" = active bar, "0" = other pane.
      const mine = await tmux(server, "list-panes", "-t", c.windowId, "-F", "#{pane_active}#{@tx_sidebar} #{pane_id}")
      let active = ""
      let first = ""
      for (const line of mine.out.split("\n")) {
        const [flag, id = ""] = line.split(" ")
        if (flag === "1") active = id
        if (flag === "0" && !first) first = id
      }
      // Every pane of the window, first to last, except a tx bar.
      const theirs = await tmux(server, "list-panes", "-t", windowId, "-F", "#{@tx_sidebar} #{pane_id}")
      // Defaults, not holes: the native build (scriptc) checks the types at run time.
      const panes: string[] = []
      for (const line of theirs.out.split("\n")) {
        const [bar = "", id = ""] = line.split(" ")
        if (bar !== "1" && id) panes.push(id)
      }
      if (!panes.length) return fail(theirs) ?? "that window has no panes to join"
      // -d keeps your pane active, so the next join lands next to it too. The
      // window's own panes stay together: the first one beside (or under) your
      // pane, the others under (or beside) the one before.
      const other = split === "-h" ? "-v" : "-h"
      let to = active || first || c.windowId
      for (const [i, pane] of panes.entries()) {
        const err = fail(await tmux(server, "join-pane", "-d", i === 0 ? split : other, "-s", pane, "-t", to))
        if (err) return i === 0 ? err : `joined ${i} of ${panes.length} panes, then: ${err}`
        to = pane
      }
      return null
    },
    async move(server, windowId) {
      const c = await here(server)
      if (typeof c === "string") return c
      if (c.windowId === windowId) return "that is the window you are in"
      // <session id>:<index>, not the window id: a window linked into several sessions lets tmux pick.
      const r = await tmux(server, "move-window", "-a", "-s", windowId, "-t", `${c.sessionId}:${c.windowIndex}`)
      return fail(r) ?? jump(server, windowId)
    },
    async closeWindow(server, windowId) {
      return fail(await tmux(server, "kill-window", "-t", windowId))
    },
    async closeSession(server, sessionId) {
      return fail(await tmux(server, "kill-session", "-t", sessionId))
    },
    async send(server, windowId, text) {
      const typed = await tmux(server, "send-keys", "-t", windowId, "-l", "--", text)
      return fail(typed) ?? fail(await tmux(server, "send-keys", "-t", windowId, "Enter"))
    },
  }
}
