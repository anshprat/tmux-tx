import assert from "node:assert/strict"
import { test } from "node:test"
import { parseAnsi } from "../src/ansi.ts"

test("plain text is one span per line", () => {
  assert.deepEqual(parseAnsi("a\nb\n"), [[{ text: "a", style: {} }], [{ text: "b", style: {} }]])
})

test("SGR colors, bold and reset", () => {
  const [line] = parseAnsi("x\x1b[1;31my\x1b[0mz")
  assert.deepEqual(line, [
    { text: "x", style: {} },
    { text: "y", style: { bold: true, fg: 1 } },
    { text: "z", style: {} },
  ])
})

test("256 and RGB colors, semicolon and colon forms", () => {
  const [line] = parseAnsi("\x1b[38;5;208ma\x1b[48;2;1;2;255;1mb\x1b[0;38:2::16:32:48mc")
  assert.deepEqual(line?.map((s) => s.style), [
    { fg: 208 },
    { fg: 208, bg: "#0102ff", bold: true },
    { fg: "#102030" },
  ])
})

test("bright colors, defaults and underline styles", () => {
  const [line] = parseAnsi("\x1b[91;104;4:3ma\x1b[39;49;4:0mb")
  assert.deepEqual(line?.map((s) => s.style), [
    { fg: 9, bg: 12, underline: true },
    { fg: "default", bg: "default", underline: false },
  ])
})

test("other escapes are dropped, and styles carry to the next line", () => {
  const lines = parseAnsi("\x1b]8;;https://x\x07link\x1b]8;;\x1b\\ \x1b[2Kok\x1b[32m\nnext")
  assert.deepEqual(lines, [[{ text: "link ok", style: {} }], [{ text: "next", style: { fg: 2 } }]])
})
