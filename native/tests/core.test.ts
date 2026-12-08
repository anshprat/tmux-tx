// Headless tests: fake effects, no window, no tmux. `npm test` runs them.
import assert from "node:assert/strict";
import test from "node:test";
import { NativeApp, findWidget, type NativeSnapshot } from "@native-sdk/core/testing";

const enc = new TextEncoder();
const dec = new TextDecoder();
const HOME = "/Users/t";

// One list-windows line: W server sid session wid index name states path panes color flair flair-switch note
function line(server: string, sid: string, session: string, wid: string, index: number, name: string, states = " ", path = `${HOME}/src`, panes = 1, note = "", color = "", flair = "", flairSwitch = ""): string {
  return ["W", server, sid, session, wid, String(index), name, states, path, String(panes), color, flair, flairSwitch, note].join("\t");
}

const LIST = [
  line("alpha", "$0", "work", "@0", 0, "editor"),
  line("alpha", "$0", "work", "@1", 1, "agent", "idle:100:1 waiting:200:2 "),
  line("alpha", "$1", "notes", "@2", 0, "todo", " ", `${HOME}/notes`, 2, "ship txn"),
  line("alpha", "$2", "_txn-9-1", "@1", 1, "agent"), // our own viewer session: hidden
  line("beta", "$0", "ops", "@0", 0, "logs", "active:300:3 "),
].join("\n") + "\n";

function argvText(s: NativeSnapshot["effects"]["spawns"][number]): string {
  return s.argv.map(a => dec.decode(new Uint8Array(a))).join(" ");
}
function spawnWith(snap: NativeSnapshot, needle: string) {
  return snap.effects.spawns.find(s => argvText(s).includes(needle));
}
function text(v: unknown): string {
  return Array.isArray(v) ? dec.decode(new Uint8Array(v as number[])) : String(v);
}
function target(snap: NativeSnapshot, field: "sel" | "shown" | "pending"): string {
  const t = snap.model[field] as Record<string, unknown>;
  return `${text(t.server)}:${text(t.sessionId)}:${text(t.id)}`;
}

async function listed(): Promise<{ app: NativeApp; snap: NativeSnapshot }> {
  const app = await NativeApp.start({ environment: [{ name: "HOME", value: HOME }], wallMs: 1000 });
  let snap = await app.snapshot();
  const list = spawnWith(snap, "list-windows");
  assert.ok(list, "boot spawns tmux list-windows");
  snap = await app.spawnExit(list.key, 0, "exited", enc.encode(LIST));
  return { app, snap };
}

test("lists servers, sessions and windows; hides _ sessions", async () => {
  const { app, snap } = await listed();
  try {
    const items = snap.widgets.filter(w => w.role === "listitem").map(w => w.name);
    assert.deepEqual(items, ["0 editor", "1 agent", "0 todo", "0 logs"]);
    assert.ok(snap.widgets.some(w => w.name === "alpha"));
    assert.ok(snap.widgets.some(w => w.name === "beta"));
    assert.ok(snap.widgets.some(w => w.name === "1 waiting"));
    assert.ok(!snap.widgets.some(w => w.name.includes("_txn")));
  } finally {
    await app.close();
  }
});

test("opens the waiting window first, through a hidden grouped session", async () => {
  const { app, snap } = await listed();
  try {
    assert.equal(target(snap, "sel"), "alpha:$0:@1");
    assert.equal(target(snap, "shown"), "alpha:$0:@1");
    assert.equal(snap.model.term, "live");
    assert.match(text(snap.model.group), /^_txn-/);
    assert.ok(snap.widgets.some(w => w.name === "! waiting on you"));
    assert.ok(snap.widgets.some(w => w.name.startsWith("work:1") && w.name.includes("~/src")));
  } finally {
    await app.close();
  }
});

test("another window in the same session restarts the terminal", async () => {
  const { app, snap: first } = await listed();
  try {
    // A fresh terminal prints that window's history, so the wheel scrolls it.
    const snap = await app.click(findWidget(first, { role: "listitem", name: "0 editor" }));
    assert.equal(target(snap, "sel"), "alpha:$0:@0");
    assert.equal(snap.model.term, "stopping");
    assert.equal(target(snap, "pending"), "alpha:$0:@0");
    assert.ok(!spawnWith(snap, "select-window"), "no in-place switch");
  } finally {
    await app.close();
  }
});

test("the model keeps the grid the runtime laid out, for the next start", async () => {
  const { app, snap } = await listed();
  try {
    // A restarted pty starts at this size; the 120x36 default would stick.
    assert.notDeepEqual([snap.model.termCols, snap.model.termRows], [120, 36]);
    assert.ok(Number(snap.model.termCols) >= 2 && Number(snap.model.termRows) >= 2);
  } finally {
    await app.close();
  }
});

test("a window on another server stops the terminal first", async () => {
  const { app, snap: first } = await listed();
  try {
    const snap = await app.click(findWidget(first, { role: "listitem", name: "0 logs" }));
    assert.equal(target(snap, "sel"), "beta:$0:@0");
    assert.equal(snap.model.term, "stopping");
    assert.equal(target(snap, "pending"), "beta:$0:@0");
  } finally {
    await app.close();
  }
});

test("a tmux failure shows in the status bar", async () => {
  const app = await NativeApp.start({ environment: [{ name: "HOME", value: HOME }] });
  try {
    let snap = await app.snapshot();
    const list = spawnWith(snap, "list-windows");
    assert.ok(list);
    snap = await app.spawnExit(list.key, 0, "exited", new Uint8Array(0));
    assert.ok(snap.widgets.some(w => w.name.includes("No tmux servers found")));
  } finally {
    await app.close();
  }
});

// --- Actions ------------------------------------------------------------------

async function menuItem(app: NativeApp, snap: NativeSnapshot, row: string, item: string): Promise<NativeSnapshot> {
  const opened = await app.contextPress(findWidget(snap, { role: "listitem", name: row }));
  const menu = opened.contextMenu;
  assert.ok(menu, `context menu on ${row}`);
  const found = menu.items.find(i => dec.decode(new Uint8Array(i.label)) === item);
  assert.ok(found, `menu item ${item}`);
  return app.contextMenuAction(menu, found.id);
}

test("rename a window from its context menu", async () => {
  const { app, snap: first } = await listed();
  try {
    let snap = await menuItem(app, first, "0 editor", "Rename window…");
    assert.equal(snap.model.dialog, "rename_window");
    assert.ok(snap.widgets.some(w => w.name === 'Rename window "editor"'));
    snap = await app.setText(findWidget(snap, { role: "textbox", name: "Name" }), "code");
    snap = await app.click(findWidget(snap, { role: "button", name: "Confirm" }));
    assert.equal(snap.model.dialog, "none");
    const run = spawnWith(snap, "rename-window");
    assert.ok(run, "rename-window spawned");
    assert.match(argvText(run), / alpha @0 code$/);
  } finally {
    await app.close();
  }
});

test("a bad name keeps the dialog open with a hint", async () => {
  const { app, snap: first } = await listed();
  try {
    const opened = await app.contextPress(findWidget(first, { role: "group", name: "work" }));
    const item = opened.contextMenu?.items.find(i => dec.decode(new Uint8Array(i.label)) === "Rename session…");
    assert.ok(opened.contextMenu && item);
    let snap = await app.contextMenuAction(opened.contextMenu, item.id);
    snap = await app.setText(findWidget(snap, { role: "textbox", name: "Name" }), "a:b");
    snap = await app.click(findWidget(snap, { role: "button", name: "Confirm" }));
    assert.equal(snap.model.dialog, "rename_session");
    assert.ok(snap.widgets.some(w => w.name.startsWith("Use a name without")));
    assert.ok(!spawnWith(snap, "rename-session"));
  } finally {
    await app.close();
  }
});

test("kill asks first, then kills the window it named", async () => {
  const { app, snap: first } = await listed();
  try {
    let snap = await menuItem(app, first, "0 todo", "Kill window…");
    assert.equal(snap.model.dialog, "kill_window");
    assert.ok(!spawnWith(snap, "kill-window"), "nothing killed before confirm");
    snap = await app.click(findWidget(snap, { role: "button", name: "Confirm" }));
    const run = spawnWith(snap, "kill-window");
    assert.ok(run);
    assert.match(argvText(run), / alpha @2$/);
  } finally {
    await app.close();
  }
});

test("a new window opens in the terminal once tmux lists it", async () => {
  const { app, snap: first } = await listed();
  try {
    let snap = await menuItem(app, first, "0 editor", "New window");
    const made = spawnWith(snap, "new-window");
    assert.ok(made);
    assert.match(argvText(made), / alpha \$0 \/Users\/t\/src$/);
    snap = await app.spawnExit(made.key, 0, "exited", enc.encode("alpha\t$0\t@7\n"));
    assert.equal(target(snap, "sel"), "alpha:$0:@7");
    const list = spawnWith(snap, "list-windows");
    assert.ok(list);
    snap = await app.spawnExit(list.key, 0, "exited", enc.encode(LIST + line("alpha", "$0", "work", "@7", 2, "zsh") + "\n"));
    assert.equal(target(snap, "sel"), "alpha:$0:@7");
    assert.equal(target(snap, "pending"), "alpha:$0:@7", "the terminal restarts on the new window");
  } finally {
    await app.close();
  }
});

test("the palette filters windows and opens the one you click", async () => {
  const { app, snap: first } = await listed();
  try {
    let snap = await app.menu("txn.palette");
    assert.equal(snap.model.dialog, "palette");
    snap = await app.setText(findWidget(snap, { role: "textbox", name: "Find a window" }), "LOG");
    const hits = snap.widgets.filter(w => w.role === "listitem" && w.name === "logs");
    assert.equal(hits.length, 1);
    snap = await app.click(hits[0]!);
    assert.equal(snap.model.dialog, "none");
    assert.equal(target(snap, "sel"), "beta:$0:@0");
    void first;
  } finally {
    await app.close();
  }
});

test("Cmd+J goes to the next window waiting on you", async () => {
  const { app, snap: first } = await listed();
  try {
    let snap = await app.click(findWidget(first, { role: "listitem", name: "0 logs" }));
    assert.equal(target(snap, "sel"), "beta:$0:@0");
    snap = await app.menu("txn.next_waiting");
    assert.equal(target(snap, "sel"), "alpha:$0:@1");
  } finally {
    await app.close();
  }
});

test("a window that starts waiting is recorded once for the alert", async () => {
  const { app, snap: first } = await listed();
  try {
    assert.equal((first.model.seen as unknown[]).length, 1, "first list records, no alert");
    let snap = await app.menu("txn.refresh");
    const list = spawnWith(snap, "list-windows");
    assert.ok(list);
    const now = LIST.replace("\teditor\t \t", "\teditor\twaiting:400:9 \t");
    snap = await app.spawnExit(list.key, 0, "exited", enc.encode(now));
    assert.deepEqual((snap.model.seen as number[][]).map(k => text(k)).sort(), ["alpha\t@0", "alpha\t@1"]);
    assert.ok(snap.widgets.some(w => w.name === "2 waiting"));
  } finally {
    await app.close();
  }
});

// --- Folding ------------------------------------------------------------------

function items(snap: NativeSnapshot): string[] {
  return snap.widgets.filter(w => w.role === "listitem").map(w => w.name);
}

test("a click folds a session: its windows hide, the row shows counts", async () => {
  const { app, snap: first } = await listed();
  try {
    let snap = await app.click(findWidget(first, { role: "group", name: "work" }));
    assert.deepEqual(items(snap), ["0 todo", "0 logs"]);
    assert.ok(snap.widgets.some(w => w.name === "2 windows"));
    assert.ok(snap.widgets.filter(w => w.name === "1 waiting").length === 2, "server badge + folded session badge");
    assert.equal(target(snap, "sel"), "alpha:$0:@1", "folding does not change the selection");
    snap = await app.click(findWidget(snap, { role: "group", name: "work" }));
    assert.deepEqual(items(snap), ["0 editor", "1 agent", "0 todo", "0 logs"]);
  } finally {
    await app.close();
  }
});

test("a click folds a server: its sessions hide too", async () => {
  const { app, snap: first } = await listed();
  try {
    const snap = await app.click(findWidget(first, { role: "group", name: "alpha" }));
    assert.deepEqual(items(snap), ["0 logs"]);
    assert.ok(!snap.widgets.some(w => w.name === "work" || w.name === "notes"));
    assert.ok(snap.widgets.some(w => w.name === "2 sessions"));
  } finally {
    await app.close();
  }
});

test("opening a window in a folded group unfolds it", async () => {
  const { app, snap: first } = await listed();
  try {
    let snap = await app.click(findWidget(first, { role: "group", name: "alpha" }));
    snap = await app.click(findWidget(snap, { role: "listitem", name: "0 logs" }));
    snap = await app.menu("txn.next_waiting");
    assert.equal(target(snap, "sel"), "alpha:$0:@1");
    assert.deepEqual(items(snap), ["0 editor", "1 agent", "0 todo", "0 logs"]);
  } finally {
    await app.close();
  }
});

// --- Window colours (HexoKit's @rk_win_color) ------------------------------------

const COLOURED = [
  line("alpha", "$0", "work", "@0", 0, "editor", " ", `${HOME}/src`, 1, "", "blue"),
  line("alpha", "$0", "work", "@1", 1, "agent", " ", `${HOME}/src`, 1, "", "1+3"),
  line("alpha", "$1", "notes", "@2", 0, "todo", " ", `${HOME}/notes`, 1, "", "teal-dark"),
  line("beta", "$0", "ops", "@0", 0, "logs", " ", `${HOME}/src`, 1, "", "bogus"),
].join("\n") + "\n";

async function coloured(): Promise<{ app: NativeApp; snap: NativeSnapshot }> {
  const app = await NativeApp.start({ environment: [{ name: "HOME", value: HOME }], wallMs: 1000 });
  let snap = await app.snapshot();
  const list = spawnWith(snap, "list-windows");
  assert.ok(list);
  snap = await app.spawnExit(list.key, 0, "exited", enc.encode(COLOURED));
  return { app, snap };
}

function picked(snap: NativeSnapshot): string[] {
  return snap.widgets.filter(w => w.role === "group" && w.name.startsWith("● ")).map(w => w.name);
}

test("the colour picker reads HexoKit's colour names and older ANSI values", async () => {
  const { app, snap: first } = await coloured();
  try {
    // "blue" as is; "1+3" is HexoKit's old orange; shades show as the family; junk is no colour.
    const want: Record<string, string[]> = { "0 editor": ["● blue"], "1 agent": ["● orange"], "0 todo": ["● teal"], "0 logs": [] };
    let snap = first;
    for (const [row, mark] of Object.entries(want)) {
      snap = await menuItem(app, snap, row, "Colour…");
      assert.equal(snap.model.dialog, "color");
      assert.deepEqual(picked(snap), mark, row);
      snap = await app.key("txn-canvas", "escape");
      assert.equal(snap.model.dialog, "none");
    }
  } finally {
    await app.close();
  }
});

test("picking a colour writes @rk_win_color; No colour unsets it", async () => {
  const { app, snap: first } = await coloured();
  try {
    let snap = await menuItem(app, first, "0 todo", "Colour…");
    assert.ok(snap.widgets.some(w => w.name === 'Colour for "todo"'));
    snap = await app.click(findWidget(snap, { role: "group", name: "red" }));
    assert.equal(snap.model.dialog, "none");
    const set = spawnWith(snap, "@rk_win_color");
    assert.ok(set, "set-option spawned");
    assert.match(argvText(set), /set-option -w -t "\$2" @rk_win_color "\$3".* alpha @2 red$/);
    const todo = (snap.model.windows as Record<string, unknown>[]).find(w => text(w.name) === "todo");
    assert.equal(text(todo?.color), "red", "the row recolours before tmux lists again");

    snap = await app.spawnExit(set.key, 0, "exited", new Uint8Array(0));
    snap = await menuItem(app, snap, "0 editor", "Colour…");
    snap = await app.click(findWidget(snap, { role: "button", name: "No colour" }));
    const unset = snap.effects.spawns.find(s => argvText(s).includes("set-option -w -u"));
    assert.ok(unset, "set-option -u spawned");
    assert.match(argvText(unset), / alpha @0$/);
  } finally {
    await app.close();
  }
});

test("the picker filters colours; Enter picks the first match", async () => {
  const { app, snap: first } = await coloured();
  try {
    let snap = await menuItem(app, first, "0 logs", "Colour…");
    snap = await app.setText(findWidget(snap, { role: "textbox", name: "Find a colour" }), "MAG");
    assert.deepEqual(snap.widgets.filter(w => w.role === "group" && w.name === "magenta").length, 1);
    assert.ok(!snap.widgets.some(w => w.role === "group" && w.name === "red"));
    snap = await app.key("txn-canvas", "enter");
    const set = spawnWith(snap, "@rk_win_color");
    assert.ok(set);
    assert.match(argvText(set), / beta @0 magenta$/);
  } finally {
    await app.close();
  }
});

// --- Window flair (HexoKit's @rk_win_flair) ----------------------------------------

const FLAIRED = [
  line("alpha", "$0", "work", "@0", 0, "editor", " ", `${HOME}/src`, 1, "", "", "rain"),
  line("alpha", "$0", "work", "@1", 1, "agent", " ", `${HOME}/src`, 1, "", "", "nyan"),
  line("alpha", "$1", "notes", "@2", 0, "todo", " ", `${HOME}/notes`, 1, "", "", "rain"),
  line("beta", "$0", "ops", "@0", 0, "logs", " ", `${HOME}/src`, 1, "", "", "noon", "off"),
  line("beta", "$0", "ops", "@1", 1, "web", " ", `${HOME}/src`, 1, "", "", "bogus"),
].join("\n") + "\n";

async function flaired(): Promise<{ app: NativeApp; snap: NativeSnapshot }> {
  const app = await NativeApp.start({ environment: [{ name: "HOME", value: HOME }], wallMs: 1000 });
  let snap = await app.snapshot();
  const list = spawnWith(snap, "list-windows");
  assert.ok(list);
  snap = await app.spawnExit(list.key, 0, "exited", enc.encode(FLAIRED));
  return { app, snap };
}

/** The labels of the flair layers the sidebar draws, in order. */
function layers(snap: NativeSnapshot): string[] {
  return snap.widgets.filter(w => w.name.startsWith("flair ")).map(w => w.name);
}

test("rows draw their flair layers; @rk_flair off and unknown names draw none", async () => {
  const { app, snap } = await flaired();
  try {
    const got = layers(snap);
    assert.deepEqual(got.filter(n => n.startsWith("flair rain")), ["flair rain 1", "flair rain 2", "flair rain 1", "flair rain 2"]);
    assert.equal(got.filter(n => n.startsWith("flair nyan")).length, 5);
    assert.equal(got.filter(n => n.startsWith("flair noon")).length, 0, "beta has @rk_flair off");
    assert.equal(got.length, 9);
  } finally {
    await app.close();
  }
});

test("Cmd+Shift+F turns flair off and on again", async () => {
  const { app, snap: first } = await flaired();
  try {
    assert.ok(layers(first).length > 0);
    let snap = await app.menu("txn.flair");
    assert.equal(snap.model.flairOff, true);
    assert.equal(layers(snap).length, 0);
    snap = await app.menu("txn.flair");
    assert.equal(layers(snap).length, 9);
  } finally {
    await app.close();
  }
});

test("picking a flair writes @rk_win_flair; No flair unsets it", async () => {
  const { app, snap: first } = await flaired();
  try {
    let snap = await menuItem(app, first, "0 todo", "Flair…");
    assert.equal(snap.model.dialog, "flair");
    assert.ok(snap.widgets.some(w => w.name === 'Flair for "todo"'));
    assert.ok(snap.widgets.some(w => w.role === "listitem" && w.name === "● rain"), "the current flair is marked");
    snap = await app.click(findWidget(snap, { role: "listitem", name: "matrix" }));
    assert.equal(snap.model.dialog, "none");
    const set = spawnWith(snap, "@rk_win_flair");
    assert.ok(set, "set-option spawned");
    assert.match(argvText(set), /set-option -w -t "\$2" @rk_win_flair "\$3".* alpha @2 matrix$/);
    assert.ok(layers(snap).includes("flair matrix 1"), "the row shows the new flair before tmux lists again");

    snap = await app.spawnExit(set.key, 0, "exited", new Uint8Array(0));
    snap = await menuItem(app, snap, "0 editor", "Flair…");
    snap = await app.click(findWidget(snap, { role: "button", name: "No flair" }));
    const unset = snap.effects.spawns.find(s => argvText(s).includes("set-option -w -u") && argvText(s).includes("@rk_win_flair"));
    assert.ok(unset, "set-option -u spawned");
    assert.match(argvText(unset), / alpha @0$/);
  } finally {
    await app.close();
  }
});

test("the flair picker filters by name or picture; Enter picks the first match", async () => {
  const { app, snap: first } = await flaired();
  try {
    let snap = await menuItem(app, first, "1 web", "Flair…");
    snap = await app.setText(findWidget(snap, { role: "textbox", name: "Find a flair" }), "rocket");
    assert.deepEqual(snap.widgets.filter(w => w.role === "listitem" && w.name === "ironman").length, 1);
    assert.ok(!snap.widgets.some(w => w.role === "listitem" && w.name === "rain"));
    snap = await app.key("txn-canvas", "enter");
    const set = spawnWith(snap, "@rk_win_flair");
    assert.ok(set);
    assert.match(argvText(set), / beta @1 ironman$/);
  } finally {
    await app.close();
  }
});
