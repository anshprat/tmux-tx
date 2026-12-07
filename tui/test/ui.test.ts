import assert from "node:assert/strict"
import { test } from "node:test"
import { createTestApp } from "tui"
import { createUi, type Prefs } from "../src/ui.ts"
import { fakeTmux, sample } from "./fake.ts"

const tick = () => new Promise((resolve) => setImmediate(resolve))

async function setup(columns = 110, rows = 24, prefs: Prefs = {}) {
  const { windows, client } = sample()
  const { tmux, log } = fakeTmux(windows, client)
  let app: ReturnType<typeof createTestApp> | undefined
  let went = 0
  const saved: Prefs[] = []
  const ui = createUi(tmux, { redraw: () => app?.frame.redraw(), onGo: () => went++, prefs, savePrefs: (p) => saved.push(p) })
  ui.onQuit(() => {})
  app = createTestApp({ columns, rows, mouse: true, view: ui.view, keys: ui.keys })
  await ui.refresh()
  await ui.refreshPreview()
  const a = app
  const settle = async () => {
    for (let i = 0; i < 4; i++) await tick()
    a.frame.redraw()
    a.settle()
  }
  await settle()
  const screen = () => a.screen().join("\n")
  const at = (s: string) => {
    const p = a.find(s)
    assert.ok(p, `"${s}" is not on the screen:\n${screen()}`)
    return p
  }
  const rightClick = (x: number, y: number) => a.input(`\x1b[<2;${x + 1};${y + 1}M\x1b[<2;${x + 1};${y + 1}m`)
  return { app: a, ui, log, screen, at, settle, rightClick, saved, went: () => went }
}

test("starts on the window your terminal shows, with its picture", async () => {
  const t = await setup()
  assert.match(t.screen(), /# mg-charge-tracker {2}personal:7 · experiments/)
  assert.match(t.screen(), /your terminal is here/)
  assert.match(t.screen(), /\$ echo @experiments-personal-7/)
  assert.match(t.screen(), /Waiting on you/)
})

test("click selects; a quick second click goes there", async () => {
  const t = await setup()
  const p = t.at("mg-obs")
  t.app.click(p.x, p.y)
  await t.settle()
  assert.match(t.screen(), /# mg-obs {2}personal:6/)
  assert.deepEqual(t.log, [])
  t.app.click(p.x, p.y)
  await t.settle()
  assert.deepEqual(t.log, ["jump experiments @experiments-personal-6"])
  assert.equal(t.went(), 1)
})

test("a split window shows every pane in its place", async () => {
  const t = await setup()
  const p = t.at("mg-obs") // two panes side by side in the fake
  t.app.click(p.x, p.y)
  await t.settle()
  assert.match(t.screen(), /\$ echo @experiments-personal-6[^\n]*│\$ echo @experiments-personal-6/)
})

test("right-click opens the window menu; Rename… renames", async () => {
  const t = await setup()
  const p = t.at("mg-obs")
  t.rightClick(p.x, p.y)
  await t.settle()
  assert.match(t.screen(), /Join my window: side by side/)
  const item = t.at("Rename…")
  t.app.click(item.x, item.y)
  await t.settle()
  assert.match(t.screen(), /Rename window mg-obs/)
  t.app.press("ctrl+a")
  t.app.press("ctrl+k")
  t.app.type("obs-2")
  t.app.press("enter")
  await t.settle()
  assert.deepEqual(t.log, ["renameWindow experiments @experiments-personal-6 obs-2"])
  assert.match(t.screen(), /# obs-2/)
})

test("menu keys: arrows and Enter run the highlighted item; Esc closes", async () => {
  const t = await setup()
  t.app.press("m")
  await t.settle()
  assert.match(t.screen(), /Go to window/)
  t.app.press("escape")
  await t.settle()
  assert.doesNotMatch(t.screen(), /Go to window/)
  t.app.press("m")
  for (let i = 0; i < 4; i++) t.app.press("down")
  t.app.press("enter")
  await t.settle()
  // The 5th item: join side by side. The selected window is the one you are in.
  assert.deepEqual(t.log, ["join experiments @experiments-personal-7 -h"])
})

test("keyboard: move, go, join, move-window, close with confirm", async () => {
  const t = await setup()
  t.app.press("up") // mg-obs
  t.app.press("ctrl+v")
  t.app.press("ctrl+x")
  t.app.press("ctrl+t")
  await t.settle()
  t.app.press("ctrl+w")
  await t.settle()
  assert.match(t.screen(), /Close window mg-obs\?/)
  t.app.press("n")
  await t.settle()
  t.app.press("ctrl+w")
  await t.settle()
  t.app.input("y")
  await t.settle()
  t.app.press("enter")
  await t.settle()
  assert.deepEqual(t.log, [
    "join experiments @experiments-personal-6 -h",
    "join experiments @experiments-personal-6 -v",
    "move experiments @experiments-personal-6",
    "closeWindow experiments @experiments-personal-6",
    "jump experiments @experiments-personal-6",
  ])
})

test("ctrl+k jumps to a window on another server", async () => {
  const t = await setup()
  t.app.press("ctrl+k")
  await t.settle()
  assert.match(t.screen(), /Jump to a window on any server/)
  t.app.type("terra")
  await t.settle()
  t.app.press("enter")
  await t.settle()
  assert.match(t.screen(), /# terraform {2}infra:1 · noon/)
  assert.match(t.screen(), /^ {2}» {4}noon/m) // the sidebar shows server noon
})

test("message box sends text to the selected window", async () => {
  const t = await setup()
  t.app.press("i")
  await t.settle()
  t.app.type("ls -la")
  t.app.press("enter")
  await t.settle()
  t.app.press("escape")
  await t.settle()
  assert.deepEqual(t.log, ["send experiments @experiments-personal-7 ls -la"])
  assert.match(t.screen(), /sent to #mg-charge-tracker/)
})

test("rail click switches server; session and server menus", async () => {
  const t = await setup()
  const tile = t.at(" no ")
  t.app.click(tile.x + 1, tile.y)
  await t.settle()
  assert.match(t.screen(), /^ {2}» {4}noon/m)
  const loom = t.at("▾ loom")
  t.rightClick(loom.x + 2, loom.y)
  await t.settle()
  assert.match(t.screen(), /Rename session…/)
  t.app.click(t.at("New session…").x, t.at("New session…").y)
  await t.settle()
  assert.match(t.screen(), /New session on noon/)
  t.app.type("work")
  t.app.press("enter")
  await t.settle()
  t.app.input("N")
  await t.settle()
  assert.match(t.screen(), /New tmux server/)
  t.app.type("lab")
  t.app.press("enter")
  await t.settle()
  assert.deepEqual(t.log, ["newSession noon work", "newServer lab"])
})

test("fits 80x24", async () => {
  const t = await setup(80, 24)
  assert.match(t.screen(), /mg-charge-tracker/)
  assert.ok(t.app.screen().every((line) => line.length <= 80))
})

test("switcher: arrows and a click pick a window; help opens and closes", async () => {
  const t = await setup()
  t.app.press("/")
  t.app.type("experiments")
  t.app.press("down")
  t.app.press("enter")
  await t.settle()
  assert.match(t.screen(), /# mg-obs/) // 2nd experiments window (waiting ones sort first)
  t.app.press("ctrl+k")
  await t.settle()
  const row = t.at("# multiplayer")
  t.app.click(row.x, row.y)
  await t.settle()
  assert.match(t.screen(), /# multiplayer {2}loom:6 · noon/)
  t.app.press("?")
  await t.settle()
  assert.match(t.screen(), /double-click: go there/)
  t.app.press("x")
  await t.settle()
  assert.doesNotMatch(t.screen(), /double-click: go there/)
})

test("close asks first; the mouse can answer", async () => {
  const t = await setup()
  t.rightClick(t.at("network").x, t.at("network").y)
  await t.settle()
  t.app.click(t.at("Close window…").x, t.at("Close window…").y)
  await t.settle()
  assert.match(t.screen(), /Close window network\?/)
  t.app.click(t.at("Cancel (n)").x, t.at("Cancel (n)").y)
  await t.settle()
  assert.deepEqual(t.log, [])
  t.rightClick(t.at("network").x, t.at("network").y)
  await t.settle()
  t.app.click(t.at("Close window…").x, t.at("Close window…").y)
  await t.settle()
  t.app.click(t.at("Close (y)").x, t.at("Close (y)").y)
  await t.settle()
  assert.deepEqual(t.log, ["closeWindow experiments @experiments-personal-1"])
})

test("rail labels are unique", async () => {
  const { railLabels } = await import("../src/ui.ts")
  const labels = railLabels(["experiments", "txtest", "txtest2", "tx", "noon", "n"])
  assert.deepEqual([...labels.values()], ["ex", "tx", "t2", "t0", "no", "n0"])
})

test("rail: e, the « » button and the server menu show or hide server names", async () => {
  const t = await setup()
  const named = () => / no {2}noon/.test(t.screen())
  assert.ok(!named(), "110 columns start with labels only")
  assert.match(t.screen(), /^ {2}»/m)
  t.app.input("e")
  await t.settle()
  assert.ok(named(), `e shows the names:\n${t.screen()}`)
  assert.match(t.screen(), / ex {2}experiments/)
  assert.match(t.screen(), /«  Servers/)
  assert.match(t.screen(), /New server/)
  assert.deepEqual(t.saved, [{ railWide: true }])
  const hide = t.at("«")
  t.app.click(hide.x, hide.y)
  await t.settle()
  assert.ok(!named(), "« hides them")
  const tile = t.at(" no ")
  t.rightClick(tile.x + 1, tile.y)
  await t.settle()
  t.app.click(t.at("Show server names").x, t.at("Show server names").y)
  await t.settle()
  assert.ok(named(), "the server menu shows them")
  assert.deepEqual(t.saved, [{ railWide: true }, { railWide: false }, { railWide: true }])
  // A wide rail still switches server on click.
  t.app.click(t.at(" no  noon").x + 6, t.at(" no  noon").y)
  await t.settle()
  assert.match(t.screen(), /# \S+ {2}loom:\d+ · noon/)
})

test("rail: wide terminals show server names; a saved choice wins", async () => {
  const wide = await setup(160, 30)
  assert.match(wide.screen(), / no {2}noon/)
  const kept = await setup(160, 30, { railWide: false })
  assert.doesNotMatch(kept.screen(), / no {2}noon/)
  const small = await setup(80, 24, { railWide: true })
  assert.match(small.screen(), / no {2}noon/)
  assert.ok(small.app.screen().every((line) => line.length <= 80))
})

test("window menu marks join and move for a window on another server", async () => {
  const t = await setup()
  const same = t.at("mg-obs")
  t.rightClick(same.x, same.y)
  await t.settle()
  assert.doesNotMatch(t.screen(), /other server/)
  t.app.press("escape")
  await t.settle()
  const far = t.at("multiplayer")
  t.rightClick(far.x, far.y)
  await t.settle()
  assert.equal(t.screen().match(/other server/g)?.length, 3, t.screen())
})
