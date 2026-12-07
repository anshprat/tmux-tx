// Headless tests: fake effects, no window, no tmux. `npm test` runs them.
import assert from "node:assert/strict";
import test from "node:test";
import { NativeApp, findWidget, type NativeSnapshot } from "@native-sdk/core/testing";

const enc = new TextEncoder();
const dec = new TextDecoder();
const HOME = "/Users/t";

// One list-windows line: W server sid session wid index name states path panes note
function line(server: string, sid: string, session: string, wid: string, index: number, name: string, states = " ", path = `${HOME}/src`, panes = 1, note = ""): string {
  return ["W", server, sid, session, wid, String(index), name, states, path, String(panes), note].join("\t");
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

test("a window in the same session switches with select-window", async () => {
  const { app, snap: first } = await listed();
  try {
    const snap = await app.click(findWidget(first, { role: "listitem", name: "0 editor" }));
    assert.equal(target(snap, "sel"), "alpha:$0:@0");
    assert.equal(snap.model.term, "live");
    const sw = spawnWith(snap, "select-window");
    assert.ok(sw, "select-window spawned");
    assert.match(argvText(sw), /alpha \$0 @0|alpha.*@0/);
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
