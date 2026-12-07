// Turn `tmux capture-pane -e` output (text with SGR color codes) into styled
// spans that tui can draw. tui has no ANSI parser of its own.

import type { StyleInput } from "tui"

export interface Span {
  text: string
  style: StyleInput
}

type Color = NonNullable<StyleInput["fg"]>

/** One line of spans per input line. Escape sequences other than SGR are dropped. */
export function parseAnsi(input: string): Span[][] {
  const lines: Span[][] = []
  let style: StyleInput = {}
  for (const raw of input.replace(/\n$/, "").split("\n")) {
    const spans: Span[] = []
    let buf = ""
    let i = 0
    const flush = () => {
      if (buf) spans.push({ text: buf, style })
      buf = ""
    }
    while (i < raw.length) {
      const ch = raw[i]
      if (ch !== "\x1b") {
        if (ch !== "\r") buf += ch
        i++
        continue
      }
      const next = raw[i + 1]
      if (next === "[") {
        // CSI: parameters, then one final byte from @ to ~.
        let j = i + 2
        while (j < raw.length && !/[@-~]/.test(raw[j] ?? "")) j++
        if (raw[j] === "m") {
          flush()
          style = applySgr(style, raw.slice(i + 2, j))
        }
        i = j + 1
      } else if (next === "]") {
        // OSC (for example a hyperlink): up to BEL or ESC \.
        let j = i + 2
        while (j < raw.length && raw[j] !== "\x07" && !(raw[j] === "\x1b" && raw[j + 1] === "\\")) j++
        i = raw[j] === "\x07" ? j + 1 : j + 2
      } else {
        i += 2
      }
    }
    flush()
    lines.push(spans)
  }
  return lines
}

function applySgr(current: StyleInput, params: string): StyleInput {
  let style: StyleInput = { ...current }
  // Groups split on ";". A group can carry ":" sub-parameters (38:2::r:g:b, 4:3).
  const groups = (params === "" ? "0" : params).split(";").map((g) => g.split(":").map((p) => (p === "" ? -1 : Number(p))))
  for (let k = 0; k < groups.length; k++) {
    const group = groups[k] ?? [0]
    const c = group[0] === -1 ? 0 : (group[0] ?? 0)
    if (c === 0) style = {}
    else if (c === 1) style.bold = true
    else if (c === 2) style.dim = true
    else if (c === 3) style.italic = true
    else if (c === 4) style.underline = group[1] !== 0
    else if (c === 7) style.inverse = true
    else if (c === 9) style.strikethrough = true
    else if (c === 22) {
      style.bold = false
      style.dim = false
    } else if (c === 23) style.italic = false
    else if (c === 24) style.underline = false
    else if (c === 27) style.inverse = false
    else if (c === 29) style.strikethrough = false
    else if (c >= 30 && c <= 37) style.fg = c - 30
    else if (c >= 90 && c <= 97) style.fg = c - 90 + 8
    else if (c >= 40 && c <= 47) style.bg = c - 40
    else if (c >= 100 && c <= 107) style.bg = c - 100 + 8
    else if (c === 39) style.fg = "default"
    else if (c === 49) style.bg = "default"
    else if (c === 38 || c === 48 || c === 58) {
      let color: Color | null
      if (group.length > 1) {
        // Colon form, all in this group: 38:5:n, 38:2:r:g:b or 38:2:<space>:r:g:b.
        color = extendedColor(group.slice(1))
      } else {
        // Semicolon form: the next groups are 5;n or 2;r;g;b.
        const mode = groups[k + 1]?.[0]
        const take = mode === 5 ? 2 : mode === 2 ? 4 : 1
        color = extendedColor(groups.slice(k + 1, k + 1 + take).map((g) => g[0] ?? 0))
        k += take
      }
      if (c === 38 && color !== null) style.fg = color
      if (c === 48 && color !== null) style.bg = color
    }
  }
  return style
}

/** [5, n] is a palette color; [2, r, g, b] or [2, space, r, g, b] is RGB. */
function extendedColor(values: number[]): Color | null {
  const mode = values[0] ?? -1
  if (mode === 5) return Math.max(0, values[1] ?? 0)
  if (mode === 2) {
    const rgb = values.length >= 5 ? values.slice(2, 5) : values.slice(1, 4)
    const hex = (n: number) => Math.max(0, Math.min(255, n)).toString(16).padStart(2, "0")
    return `#${rgb.map((n) => hex(n ?? 0)).join("")}`
  }
  return null
}
