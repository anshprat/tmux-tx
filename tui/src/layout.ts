// Fit a tmux window's panes into the preview box: every pane keeps its place,
// scaled down to fit, with tmux-style borders between them. Pure, so tests can
// check the geometry without a terminal.

/** One pane of a window, in tmux cells, with tx bars already left out. */
export interface PaneBox {
  x: number
  y: number
  width: number
  height: number
  active: boolean
}

export interface Placed<P extends PaneBox> {
  pane: P
  x: number
  y: number
  columns: number
  rows: number
}

export interface Border {
  x: number
  y: number
  ch: string
  active: boolean // next to the active pane, like tmux's green border
}

const UP = 1
const DOWN = 2
const LEFT = 4
const RIGHT = 8
const JOIN: Record<number, string> = {
  [UP | DOWN]: "│",
  [LEFT | RIGHT]: "─",
  [UP | DOWN | RIGHT]: "├",
  [UP | DOWN | LEFT]: "┤",
  [LEFT | RIGHT | DOWN]: "┬",
  [LEFT | RIGHT | UP]: "┴",
  [UP | DOWN | LEFT | RIGHT]: "┼",
  [DOWN | RIGHT]: "┌",
  [DOWN | LEFT]: "┐",
  [UP | RIGHT]: "└",
  [UP | LEFT]: "┘",
}

/**
 * Place `panes` (a window `width` x `height` cells) in a box of `columns` x `rows`.
 * Never scales up: a small window keeps its size in a big box.
 */
export function place<P extends PaneBox>(
  panes: P[],
  width: number,
  height: number,
  columns: number,
  rows: number,
): { panes: Placed<P>[]; borders: Border[] } {
  if (!panes.length || width <= 0 || height <= 0 || columns <= 0 || rows <= 0) return { panes: [], borders: [] }
  const sx = Math.min(1, columns / width)
  const sy = Math.min(1, rows / height)
  const X = (v: number) => Math.round(v * sx)
  const Y = (v: number) => Math.round(v * sy)

  // tmux puts a one-cell border left of (and above) a pane that is not at the
  // edge. Give that border to the pane, so the scaled boxes tile with no gaps.
  const vert = new Set<string>()
  const horiz = new Set<string>()
  const at = (x: number, y: number) => `${x},${y}`
  const placed: Placed<P>[] = []
  let activeBox: { x0: number; y0: number; x1: number; y1: number } | null = null
  for (const p of panes) {
    const hasLeft = p.x > 0
    const hasTop = p.y > 0
    const x0 = X(hasLeft ? p.x - 1 : p.x)
    const y0 = Y(hasTop ? p.y - 1 : p.y)
    const x1 = X(p.x + p.width)
    const y1 = Y(p.y + p.height)
    if (hasLeft) for (let y = y0; y < y1; y++) vert.add(at(x0, y))
    if (hasTop) for (let x = x0; x < x1; x++) horiz.add(at(x, y0))
    const cx = hasLeft ? x0 + 1 : x0
    const cy = hasTop ? y0 + 1 : y0
    placed.push({ pane: p, x: cx, y: cy, columns: Math.max(0, x1 - cx), rows: Math.max(0, y1 - cy) })
    // The active pane's outline: its own left/top border and its neighbours' right/bottom one.
    if (p.active && panes.length > 1) activeBox = { x0, y0, x1, y1 }
  }

  const borders: Border[] = []
  for (const key of new Set([...vert, ...horiz])) {
    const [x = 0, y = 0] = key.split(",").map(Number)
    let bits = 0
    if (vert.has(key)) bits |= DOWN | (vert.has(at(x, y - 1)) ? UP : 0)
    else if (vert.has(at(x, y - 1))) bits |= UP
    if (vert.has(at(x, y + 1)) && !vert.has(key)) bits |= DOWN
    if (horiz.has(key)) bits |= RIGHT | (horiz.has(at(x - 1, y)) ? LEFT : 0)
    else if (horiz.has(at(x - 1, y))) bits |= LEFT
    if (horiz.has(at(x + 1, y)) && !horiz.has(key)) bits |= RIGHT
    // A line that runs off the end of the box keeps going.
    if (vert.has(key) && !(bits & UP) && !horiz.has(key)) bits |= UP
    if (horiz.has(key) && !(bits & LEFT) && !vert.has(key)) bits |= LEFT
    const ch = JOIN[bits] ?? (bits & (UP | DOWN) ? "│" : "─")
    const a = activeBox
    const active =
      !!a &&
      (((x === a.x0 || x === a.x1) && y >= a.y0 && y <= a.y1) || ((y === a.y0 || y === a.y1) && x >= a.x0 && x <= a.x1))
    borders.push({ x, y, ch, active })
  }
  return { panes: placed, borders }
}
