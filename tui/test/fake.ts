// A fake Tmux for tests: an in-memory list of windows, and a log of actions.
import type { Snapshot, Tmux, Win } from "../src/tmux.ts"

export function win(server: string, session: string, index: number, name: string, extra: Partial<Win> = {}): Win {
  return {
    server,
    sessionId: `$${session}`,
    session,
    id: `@${server}-${session}-${index}`,
    index,
    name,
    panes: 1,
    path: `/home/u/${name}`,
    agent: "",
    since: 0,
    ...extra,
  }
}

export function fakeTmux(windows: Win[], client: Snapshot["client"] = null) {
  const log: string[] = []
  const snap = (): Snapshot => ({ servers: [...new Set(windows.map((w) => w.server))].sort(), windows, client })
  const did = async (what: string) => {
    log.push(what)
    return null
  }
  const tmux: Tmux = {
    snapshot: async () => snap(),
    capture: async (s, id) => {
      const w = windows.find((x) => x.server === s && x.id === id)
      if (!w) return null
      const text = (n: number) => `\x1b[32m$\x1b[0m echo ${id}${n ? ` pane ${n}` : ""}\n${id}\n\n\n`
      // Two panes side by side for a window with panes: 2, like tmux's split-window -h.
      if (w.panes === 2)
        return {
          width: 81,
          height: 24,
          zoomed: false,
          panes: [
            { id: "%1", x: 0, y: 0, width: 40, height: 24, active: true, text: text(1) },
            { id: "%2", x: 41, y: 0, width: 40, height: 24, active: false, text: text(2) },
          ],
        }
      return { width: 80, height: 24, zoomed: false, panes: [{ id: "%1", x: 0, y: 0, width: 80, height: 24, active: true, text: text(0) }] }
    },
    jump: (s, id) => did(`jump ${s} ${id}`),
    renameWindow: async (s, id, name) => {
      const w = windows.find((x) => x.server === s && x.id === id)
      if (w) w.name = name
      return did(`renameWindow ${s} ${id} ${name}`)
    },
    renameSession: (s, id, name) => did(`renameSession ${s} ${id} ${name}`),
    newWindow: (s, id) => did(`newWindow ${s} ${id}`),
    newSession: (s, name) => did(`newSession ${s} ${name}`),
    newServer: (name) => did(`newServer ${name}`),
    join: (s, id, split) => did(`join ${s} ${id} ${split}`),
    move: (s, id) => did(`move ${s} ${id}`),
    closeWindow: (s, id) => did(`closeWindow ${s} ${id}`),
    closeSession: (s, id) => did(`closeSession ${s} ${id}`),
    send: (s, id, t) => did(`send ${s} ${id} ${t}`),
  }
  return { tmux, log }
}

/** Six windows on two servers; the client is in experiments personal:7. */
export function sample() {
  const now = Math.floor(Date.now() / 1000)
  const windows = [
    win("experiments", "personal", 1, "network"),
    win("experiments", "personal", 6, "mg-obs", { agent: "active", panes: 2 }),
    win("experiments", "personal", 7, "mg-charge-tracker"),
    win("experiments", "SRE", 3, "scratchpad-wt", { agent: "idle" }),
    win("noon", "loom", 6, "multiplayer", { agent: "waiting", since: now - 300 }),
    win("noon", "infra", 1, "terraform"),
  ]
  const client = {
    server: "experiments",
    name: "/dev/ttys000",
    sessionId: "$personal",
    session: "personal",
    windowId: "@experiments-personal-7",
    windowIndex: 7,
    path: "/home/u",
  }
  return { windows, client }
}
