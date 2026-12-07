// txui entry point: draw the app in the terminal and keep it fresh.
//   node src/main.ts          (or the txui wrapper in bin/)
// Inside the tmux popup (prefix u), TX_CLIENT names the client that opened
// it; "go" then closes the popup.

import { runApp } from "tui"
import { createTmux } from "./tmux.ts"
import { createUi } from "./ui.ts"

const inPopup = Boolean(process.env.TX_CLIENT)
let stopping = false
let listTimer: ReturnType<typeof setInterval> | undefined
let previewTimer: ReturnType<typeof setInterval> | undefined

const ui = createUi(createTmux(), {
  redraw: () => app.redraw(),
  onGo: inPopup ? () => stop() : undefined,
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
