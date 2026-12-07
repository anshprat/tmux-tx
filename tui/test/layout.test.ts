import assert from "node:assert/strict"
import { test } from "node:test"
import { type PaneBox, place } from "../src/layout.ts"

const pane = (x: number, y: number, width: number, height: number, active = false): PaneBox => ({ x, y, width, height, active })

/** The borders as text, one string per row, for easy reading. */
function draw(borders: { x: number; y: number; ch: string }[], columns: number, rows: number) {
  const grid = Array.from({ length: rows }, () => Array(columns).fill(" "))
  for (const b of borders) {
    const row = grid[b.y]
    if (row) row[b.x] = b.ch
  }
  return grid.map((r) => r.join("").trimEnd())
}

test("two panes side by side keep their size in a box that fits", () => {
  const { panes, borders } = place([pane(0, 0, 40, 24, true), pane(41, 0, 40, 24)], 81, 24, 81, 24)
  assert.deepEqual(
    panes.map(({ x, y, columns, rows }) => ({ x, y, columns, rows })),
    [
      { x: 0, y: 0, columns: 40, rows: 24 },
      { x: 41, y: 0, columns: 40, rows: 24 },
    ],
  )
  assert.equal(borders.length, 24)
  assert.ok(borders.every((b) => b.x === 40 && b.ch === "│" && b.active))
})

test("a big window is scaled down to the box", () => {
  const { panes, borders } = place([pane(0, 0, 40, 24), pane(41, 0, 40, 24, true)], 81, 24, 41, 12)
  assert.deepEqual(
    panes.map(({ x, columns, rows }) => ({ x, columns, rows })),
    [
      { x: 0, columns: 20, rows: 12 },
      { x: 21, columns: 20, rows: 12 },
    ],
  )
  assert.ok(borders.every((b) => b.x === 20))
  assert.equal(borders.length, 12)
})

test("a small window is not scaled up", () => {
  const { panes, borders } = place([pane(0, 0, 20, 5, true)], 20, 5, 80, 24)
  assert.deepEqual(
    panes.map(({ x, y, columns, rows }) => ({ x, y, columns, rows })),
    [{ x: 0, y: 0, columns: 20, rows: 5 }],
  )
  assert.deepEqual(borders, [])
})

test("borders join like tmux draws them", () => {
  // Left pane, right column split in two: ├
  let b = place([pane(0, 0, 4, 5), pane(5, 0, 4, 2), pane(5, 3, 4, 2)], 9, 5, 9, 5).borders
  assert.deepEqual(draw(b, 9, 5), ["    │", "    │", "    ├────", "    │", "    │"])
  // Four panes: ┼
  b = place([pane(0, 0, 4, 2), pane(5, 0, 4, 2), pane(0, 3, 4, 2), pane(5, 3, 4, 2)], 9, 5, 9, 5).borders
  assert.deepEqual(draw(b, 9, 5), ["    │", "    │", "────┼────", "    │", "    │"])
  // Top pane, bottom row split in two: ┬
  b = place([pane(0, 0, 9, 2), pane(0, 3, 4, 2), pane(5, 3, 4, 2)], 9, 5, 9, 5).borders
  assert.deepEqual(draw(b, 9, 5), ["", "", "────┬────", "    │", "    │"])
  // Left column split in two, right pane: ┤
  b = place([pane(0, 0, 4, 2), pane(0, 3, 4, 2), pane(5, 0, 4, 5)], 9, 5, 9, 5).borders
  assert.deepEqual(draw(b, 9, 5), ["    │", "    │", "────┤", "    │", "    │"])
})

test("only the active pane's outline is marked active", () => {
  // Top-right pane is active: its left border and the line under it.
  const b = place([pane(0, 0, 4, 5), pane(5, 0, 4, 2, true), pane(5, 3, 4, 2)], 9, 5, 9, 5).borders
  const active = b.filter((x) => x.active).map((x) => `${x.x},${x.y}`).sort()
  assert.deepEqual(active, ["4,0", "4,1", "4,2", "5,2", "6,2", "7,2", "8,2"])
})
