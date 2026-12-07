// txui entry point: draw the app in the terminal and keep it fresh.
//   node src/main.ts          (or the txui wrapper in bin/)
// Inside the tmux popup (prefix u), TX_CLIENT names the client that opened
// it; "go" then closes the popup.

import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { runApp } from "tui"
import { createTmux } from "./tmux.ts"
import { createUi, type Prefs } from "./ui.ts"

// Settings kept between runs, next to tx's own state (install.sh --uninstall removes the folder).
const prefsFile = join(process.env.XDG_STATE_HOME || join(process.env.HOME ?? "", ".local", "state"), "tx", "txui.json")

function loadPrefs(): Prefs {
  try {
    const data: unknown = JSON.parse(readFileSync(prefsFile, "utf8"))
    if (data && typeof data === "object" && "railWide" in data && typeof data.railWide === "boolean") return { railWide: data.railWide }
  } catch {
    // No file yet, or a broken one: use the defaults.
  }
  return {}
}

function savePrefs(prefs: Prefs) {
  try {
    mkdirSync(dirname(prefsFile), { recursive: true })
    writeFileSync(prefsFile, `${JSON.stringify(prefs)}\n`)
  } catch {
    // Not fatal: the setting then lasts only for this run.
  }
}

const inPopup = Boolean(process.env.TX_CLIENT)
let stopping = false
let listTimer: ReturnType<typeof setInterval> | undefined
let previewTimer: ReturnType<typeof setInterval> | undefined

const ui = createUi(createTmux(), {
  redraw: () => app.redraw(),
  onGo: inPopup ? () => stop() : undefined,
  prefs: loadPrefs(),
  savePrefs,
})

const app = runApp({ view: ui.view, keys: ui.keys, mouse: true })

function stop() {
  if (stopping) return
  stopping = true
  clearInterval(listTimer)
  clearInterval(previewTimer)
  app.stop()
}
ui.onQuit(stop)

// The list every 2 s; the selected window's picture every 0.7 s.
await ui.refresh()
await ui.refreshPreview()
listTimer = setInterval(() => void ui.refresh(), 2000)
previewTimer = setInterval(() => void ui.refreshPreview(), 700)

const code = await app.done()
process.exit(code ?? 0)
