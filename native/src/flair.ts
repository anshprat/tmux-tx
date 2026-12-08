// Flair: HexoKit's animated window-row backgrounds (@rk_win_flair).
//
// Each flair is a few layers. A layer is one app vector icon with one
// colour (the SDK animates only the first shape of an icon), drawn across
// the row and moved by one render animation. A multi-colour sprite is
// several layers with the same motion.
//
// The names are HexoKit's, so `rk` and txn read the same option. The
// pictures are txn's own: where HexoKit draws a character from a film,
// game or comic, txn draws an original stand-in (a comet, a runner, a
// snake, a spider, a rocket, saucers).
//
// Budget: an SDK view draws at most 2048 path elements, and icons are
// path elements. flairCosts says what each flair costs, and core.ts stops
// giving rows a flair once FLAIR_BUDGET is spent.

import { asciiBytes } from "@native-sdk/core";
import {
  type CanvasAnimation,
  type CanvasAnimationLoop,
  type CanvasColor,
  type CanvasIconDefinition,
  type CanvasPathElement,
  type CanvasTransform,
  type LayoutTweenEasing,
} from "@native-sdk/core/events";
import { type Bytes, eq } from "./text.ts";

/** HexoKit's flair names, in HexoKit's order. */
export const FLAIRS: readonly string[] = [
  "rain",
  "scan",
  "nyan",
  "naruto",
  "onepiece",
  "pacman",
  "matrix",
  "aquarium",
  "nemo",
  "roadrunner",
  "invaders",
  "cube",
  "warp",
  "spidey",
  "ironman",
  "noon",
];

/** What txn draws for each name (the picker shows it). */
export const FLAIR_NOTES: readonly string[] = [
  "drifting dashes",
  "scan lines and a moving band",
  "comet with a rainbow trail",
  "runner with a scarf",
  "sailing ship on waves",
  "snake after pellets",
  "falling green glyphs",
  "fish, bubbles and weed",
  "reef fish and bubbles",
  "fast bird",
  "three saucers",
  "turning wireframe cube",
  "star field",
  "spider over a city",
  "rocket over a city",
  "noon wordmark",
];

/** Path elements all flair rows together may use (the view's cap is 2048). */
export const FLAIR_BUDGET = 1500;
/** The most layers a flair has: app.native has this many icon slots per row. */
export const FLAIR_SLOTS = 5;
/** Row height, and the width of every flair icon (rows clip it). */
export const FLAIR_H = 28;
export const FLAIR_BOX = 1600;

/** The flair of an @rk_win_flair value: an index into FLAIRS, or -1. */
export function flairIndex(value: Bytes): number {
  let s = 0;
  let e = value.length;
  while (s < e && (value[s] === 32 || value[s] === 9)) s++;
  while (e > s && (value[e - 1] === 32 || value[e - 1] === 9)) e--;
  const v = value.subarray(s, e);
  if (v.length === 0) return -1;
  for (let f = 0; f < FLAIRS.length; f++) if (eq(v, asciiBytes(FLAIRS[f] ?? ""))) return f;
  return -1;
}

/** HexoKit's global switch @rk_flair: "0", "false", "off" or "no" turns flair off. */
export function flairSwitchOff(value: Bytes): boolean {
  const offs: readonly string[] = ["0", "f", "false", "off", "no", "F", "FALSE", "False", "OFF", "Off", "NO", "No"];
  for (const o of offs) if (eq(value, asciiBytes(o))) return true;
  return false;
}

/** The flair width for a view `width` points wide: the sidebar, in 16-point steps (160 to 1600). */
export function flairWidth(viewWidth: number, split: number): number {
  const raw = Math.ceil((viewWidth * split) / 16) * 16;
  return raw >= 160.5 ? (raw <= 1599.5 ? raw : 1600.5 - 0.5) : 160.5 - 0.5;
}

// --- Paths --------------------------------------------------------------------

type El = CanvasPathElement;
type Els = readonly CanvasPathElement[];

function mv(x: number, y: number): El {
  return { verb: "move_to", first: { x, y }, second: { x: 0, y: 0 }, third: { x: 0, y: 0 } };
}
function ln(x: number, y: number): El {
  return { verb: "line_to", first: { x, y }, second: { x: 0, y: 0 }, third: { x: 0, y: 0 } };
}
function cu(x1: number, y1: number, x2: number, y2: number, x: number, y: number): El {
  return { verb: "cubic_to", first: { x: x1, y: y1 }, second: { x: x2, y: y2 }, third: { x, y } };
}
function cl(): El {
  return { verb: "close", first: { x: 0, y: 0 }, second: { x: 0, y: 0 }, third: { x: 0, y: 0 } };
}

// Solid shapes turn clockwise on screen; holes turn the other way, so a
// hole cuts its shape under either fill rule.
function rect(x: number, y: number, w: number, h: number): Els {
  return [mv(x, y), ln(x + w, y), ln(x + w, y + h), ln(x, y + h), cl()];
}
function hole(x: number, y: number, w: number, h: number): Els {
  return [mv(x, y), ln(x, y + h), ln(x + w, y + h), ln(x + w, y), cl()];
}
const K = 0.5523; // a cubic's control distance for a quarter circle
function oval(cx: number, cy: number, rx: number, ry: number): Els {
  const kx = rx * K;
  const ky = ry * K;
  return [
    mv(cx + rx, cy),
    cu(cx + rx, cy + ky, cx + kx, cy + ry, cx, cy + ry),
    cu(cx - kx, cy + ry, cx - rx, cy + ky, cx - rx, cy),
    cu(cx - rx, cy - ky, cx - kx, cy - ry, cx, cy - ry),
    cu(cx + kx, cy - ry, cx + rx, cy - ky, cx + rx, cy),
    cl(),
  ];
}
function ovalHole(cx: number, cy: number, rx: number, ry: number): Els {
  const kx = rx * K;
  const ky = ry * K;
  return [
    mv(cx + rx, cy),
    cu(cx + rx, cy - ky, cx + kx, cy - ry, cx, cy - ry),
    cu(cx - kx, cy - ry, cx - rx, cy - ky, cx - rx, cy),
    cu(cx - rx, cy + ky, cx - kx, cy + ry, cx, cy + ry),
    cu(cx + kx, cy + ry, cx + rx, cy + ky, cx + rx, cy),
    cl(),
  ];
}
/** A solid polygon from x,y pairs, turned clockwise whatever the order. */
function poly(pts: readonly number[]): Els {
  let area = 0;
  const n = pts.length >> 1;
  for (let i = 0; i < n; i++) {
    const j = i + 1 < n ? i + 1 : 0;
    area += (pts[i * 2] ?? 0) * (pts[j * 2 + 1] ?? 0) - (pts[j * 2] ?? 0) * (pts[i * 2 + 1] ?? 0);
  }
  const out: El[] = [];
  for (let k = 0; k < n; k++) {
    const i = area >= 0 ? k : n - 1 - k;
    const x = pts[i * 2] ?? 0;
    const y = pts[i * 2 + 1] ?? 0;
    out.push(k === 0 ? mv(x, y) : ln(x, y));
  }
  out.push(cl());
  return out;
}
function flat(parts: readonly Els[]): El[] {
  const out: El[] = [];
  for (const p of parts) for (const e of p) out.push(e);
  return out;
}
// Native code types whole numbers and fractions apart and never mixes them
// (SDK rule NS1016), so all geometry is fractional: loops step a fractional
// x, and a fractional counter feeds jit.

/** A fixed spread over 0 .. m-1 in whole steps, for a fractional counter i >= 0. */
function jit(i: number, m: number): number {
  return (((i * 7919 + 13.5 - 0.5) % 997) + i * 31) % m;
}

// --- Colours --------------------------------------------------------------------

function rgb(hex: number, a: number): CanvasColor {
  const r = Math.floor(hex / 65536) % 256;
  const g = Math.floor(hex / 256) % 256;
  const b = hex % 256;
  return { r: r / 255, g: g / 255, b: b / 255, a };
}
/** Pale grey on a dark theme, slate on a light one. */
function ink(dark: boolean, a: number): CanvasColor {
  return dark ? rgb(0xd5dbe8, a) : rgb(0x2a3242, a);
}

// --- Icons ----------------------------------------------------------------------

interface Paint {
  readonly name: string;
  readonly color: CanvasColor;
  readonly els: Els;
}

function paint(name: string, color: CanvasColor, els: Els): Paint {
  return { name, color, els };
}

/** Short dashes `len` long, one every `period`, across the row and one period past it. */
function dashes(w: number, y: number, len: number, period: number): Els {
  const parts: Els[] = [];
  for (let x = -period; x < w + period; x += period) parts.push(rect(x, y, len, 1));
  return flat(parts);
}

/** A skyline tile repeated across the row: building widths and heights, bottom at the row's foot. */
function skyline(w: number, widths: readonly number[], heights: readonly number[], period: number): Els {
  const out: El[] = [mv(-period, FLAIR_H)];
  let x = -period;
  while (x < w + period) {
    for (let b = 0; b < widths.length; b++) {
      const bw = widths[b] ?? 8;
      const h = heights[b] ?? 4;
      out.push(ln(x, FLAIR_H - h));
      out.push(ln(x + bw, FLAIR_H - h));
      x += bw;
    }
  }
  out.push(ln(x, FLAIR_H));
  out.push(cl());
  return out;
}

/** A zigzag wave band, crests at `top`, from `base` down to the row's foot. */
function waves(w: number, period: number, top: number, base: number): Els {
  const out: El[] = [mv(-period, base)];
  let x = -period;
  while (x < w + period) {
    out.push(ln(x + period / 2, top));
    out.push(ln(x + period, base));
    x += period;
  }
  out.push(ln(x, FLAIR_H));
  out.push(ln(-period, FLAIR_H));
  out.push(cl());
  return out;
}

// The noon wordmark: rounded n and o letters, 21 points high.
function letterN(ox: number, oy: number): Els {
  const arch: Els = [
    mv(ox, oy + 7.7),
    cu(ox, oy + 3.45, ox + 3.45, oy, ox + 7.7, oy),
    cu(ox + 11.95, oy, ox + 15.4, oy + 3.45, ox + 15.4, oy + 7.7),
    ln(ox + 11.2, oy + 7.7),
    cu(ox + 11.2, oy + 5.77, ox + 9.63, oy + 4.2, ox + 7.7, oy + 4.2),
    cu(ox + 5.77, oy + 4.2, ox + 4.2, oy + 5.77, ox + 4.2, oy + 7.7),
    cl(),
  ];
  return flat([arch, rect(ox, oy + 7, 4.2, 14), rect(ox + 11.2, oy + 7, 4.2, 14)]);
}
function letterO(ox: number, oy: number): Els {
  const outer: Els = [
    mv(ox + 7.7, oy),
    cu(ox + 11.95, oy, ox + 15.4, oy + 3.45, ox + 15.4, oy + 7.7),
    ln(ox + 15.4, oy + 13.3),
    cu(ox + 15.4, oy + 17.55, ox + 11.95, oy + 21, ox + 7.7, oy + 21),
    cu(ox + 3.45, oy + 21, ox, oy + 17.55, ox, oy + 13.3),
    ln(ox, oy + 7.7),
    cu(ox, oy + 3.45, ox + 3.45, oy, ox + 7.7, oy),
    cl(),
  ];
  const inner: Els = [
    mv(ox + 7.7, oy + 4.2),
    cu(ox + 5.77, oy + 4.2, ox + 4.2, oy + 5.77, ox + 4.2, oy + 7.7),
    ln(ox + 4.2, oy + 13.3),
    cu(ox + 4.2, oy + 15.23, ox + 5.77, oy + 16.8, ox + 7.7, oy + 16.8),
    cu(ox + 9.63, oy + 16.8, ox + 11.2, oy + 15.23, ox + 11.2, oy + 13.3),
    ln(ox + 11.2, oy + 7.7),
    cu(ox + 11.2, oy + 5.77, ox + 9.63, oy + 4.2, ox + 7.7, oy + 4.2),
    cl(),
  ];
  return flat([outer, inner]);
}

const NOON = 0xd2451a;

/** Every flair icon for a `w`-wide row. Each is one colour (see the top of the file). */
function paints(w: number, dark: boolean): Paint[] {
  const out: Paint[] = [];

  // rain
  out.push(paint("f-rain-a", ink(dark, 0.22), dashes(w, 8, 7, 36)));
  out.push(paint("f-rain-b", ink(dark, 0.16), dashes(w, 16, 5, 28)));

  // scan
  const lines: Els[] = [];
  for (let y = -3; y < 28.5; y += 3) lines.push(rect(0, y, w + 16, 1));
  out.push(paint("f-scan-lines", ink(dark, 0.1), flat(lines)));
  out.push(paint("f-scan-halo", ink(dark, 0.07), rect(0, 0, w + 16, 12)));
  out.push(paint("f-scan-core", ink(dark, 0.14), rect(0, 4, w + 16, 4)));

  // nyan: a comet with a rainbow trail, over drifting stars
  const stars: Els[] = [];
  let k = 0.5 - 0.5;
  for (let x = 0; x < w + 80; x += 80) {
    k += 1;
    const sx = x + 13 + jit(k, 50);
    const sy = 4 + jit(k + 5, 18);
    stars.push(rect(sx - 1.5, sy - 0.5, 3, 1));
    stars.push(rect(sx - 0.5, sy - 1.5, 1, 3));
  }
  out.push(paint("f-stars", ink(dark, 0.55), flat(stars)));
  const trail = (y: number): Els => flat([rect(0, y, 32, 3), rect(30, y - 1, 32, 3), rect(60, y, 32, 3)]);
  out.push(paint("f-trail-1", rgb(0xff6fae, 0.62), trail(10)));
  out.push(paint("f-trail-2", rgb(0xffd84a, 0.62), trail(13)));
  out.push(paint("f-trail-3", rgb(0x4ad8ff, 0.62), trail(16)));
  out.push(paint("f-comet", dark ? rgb(0xfff3c4, 0.95) : rgb(0xe8a200, 0.95), oval(95, 14.5, 5.5, 5.5)));

  // naruto: a runner with a scarf, over speed lines
  const streaks: Els[] = [];
  k = 0;
  for (let x = -48; x < w + 48; x += 48) {
    k += 1;
    streaks.push(rect(x + jit(k, 20), 4 + jit(k + 3, 5) * 4.5, 10 + jit(k + 2, 12), 1));
  }
  out.push(paint("f-streak", ink(dark, 0.22), flat(streaks)));
  out.push(
    paint(
      "f-runner",
      dark ? rgb(0xdfe4ee, 0.9) : rgb(0x2d3446, 0.9),
      flat([
        oval(22.5, 7.5, 2.6, 2.6),
        poly([17, 10.5, 22, 10.5, 19.5, 18, 14.5, 18]),
        poly([15.5, 17, 18.5, 17.5, 24.5, 24, 22.5, 25.5]),
        poly([15, 17.5, 18, 17, 11.5, 24.5, 9.5, 23.5]),
        poly([20.5, 11, 22, 10.5, 26, 14, 25, 15]),
        poly([18.5, 11.5, 19.5, 12.5, 14, 15, 13, 14]),
      ]),
    ),
  );
  out.push(paint("f-scarf", rgb(0xff7f27, 0.95), poly([19.5, 9.5, 21.5, 11, 12, 12.8, 5, 11.5, 12, 10])));

  // onepiece: a sailing ship on two bands of waves
  out.push(paint("f-wave-a", rgb(0x4aa3df, 0.35), waves(w, 16, 24.5, 27)));
  out.push(paint("f-wave-b", rgb(0x2b7bb9, 0.28), waves(w, 24, 21.5, 25.5)));
  out.push(paint("f-hull", rgb(0x9a6a46, 0.95), poly([2, 19.5, 32, 19.5, 27.5, 24.5, 7, 24.5])));
  out.push(paint("f-sail", rgb(0xeee7d6, 0.95), flat([rect(16.2, 4, 1.2, 15.5), poly([18, 5.5, 29, 17, 18, 18])])));
  out.push(paint("f-flag", rgb(0xd64545, 0.95), poly([16.2, 1.5, 16.2, 5, 11.5, 3.2])));

  // pacman: a snake after pellets
  out.push(paint("f-snake", rgb(0x3ccf6e, 0.95), flat([rect(0, 13, 3, 3), rect(4, 13, 3, 3), rect(8, 13, 3, 3), rect(12, 13, 3, 3), rect(16, 13, 3, 3)])));
  out.push(paint("f-snake-h", rgb(0x8df0a8, 0.95), flat([rect(20, 12.5, 4.5, 4.5), hole(22.6, 13.3, 1.1, 1.1)])));
  out.push(paint("f-pellet", dark ? rgb(0xf0e6c8, 0.85) : rgb(0xa07830, 0.85), flat([rect(31, 14, 2, 2), rect(43, 14, 2, 2), rect(55, 14, 2, 2)])));

  // matrix: two sets of falling glyph columns (bright heads, dim tails), and a far set
  const headA: Els[] = [];
  const tailA: Els[] = [];
  const headB: Els[] = [];
  const tailB: Els[] = [];
  const far: Els[] = [];
  k = 0;
  let even = true;
  for (let x = 6; x < w + 8; x += 40) {
    k += 1;
    even = !even;
    const cx = x + jit(k, 14);
    const y0 = -4 - jit(k + 1, 9);
    if (even) {
      headA.push(rect(cx, y0, 2, 3));
      tailA.push(rect(cx, y0 - 8, 2, 7));
    } else {
      headB.push(rect(cx, y0, 2, 3));
      tailB.push(rect(cx, y0 - 8, 2, 7));
    }
    far.push(rect(x + 20 + jit(k + 3, 10), -3 - jit(k, 5), 1, 3));
  }
  out.push(paint("f-mx-a", rgb(0xa8ffc0, 0.8), flat(headA)));
  out.push(paint("f-mx-at", rgb(0x22c55e, 0.45), flat(tailA)));
  out.push(paint("f-mx-b", rgb(0xa8ffc0, 0.8), flat(headB)));
  out.push(paint("f-mx-bt", rgb(0x22c55e, 0.45), flat(tailB)));
  out.push(paint("f-mx-c", rgb(0x8fffb0, 0.28), flat(far)));

  // aquarium: bubbles, weed and two fish
  const bubbles: Els[] = [];
  k = 0;
  for (let x = 24; x < w; x += 64) {
    k += 1;
    bubbles.push(oval(x + jit(k, 20), 31 + jit(k + 4, 9), 1.6, 1.6));
  }
  out.push(paint("f-bubble", rgb(0xcfe8ff, 0.35), flat(bubbles)));
  out.push(
    paint(
      "f-weed",
      rgb(0x3f9f5f, 0.8),
      flat([poly([4, 28, 6, 28, 7.5, 19, 6, 13, 5, 19]), poly([8, 28, 10, 28, 12, 20, 13, 15, 10.5, 20]), poly([12, 28, 14, 28, 13.5, 21, 11.5, 17.5, 12.5, 21])]),
    ),
  );
  out.push(paint("f-fish-o", rgb(0xe88f35, 0.95), flat([oval(11, 14, 6.5, 4), poly([5.5, 14, 0.5, 10, 0.5, 18]), hole(14.5, 12.4, 1.4, 1.4)])));
  out.push(paint("f-fish-b", rgb(0x4a7ac0, 0.95), flat([oval(8, 16, 5.5, 3.5), hole(4.2, 14.8, 1.2, 1.2)])));
  out.push(paint("f-fin-b", rgb(0xf2c94c, 0.95), poly([12.5, 16, 17, 12.5, 17, 19.5])));

  // nemo: reef fish (the bubbles and weed are aquarium's)
  out.push(paint("f-fish-y", rgb(0xf5c542, 0.95), flat([poly([4, 14, 10, 7.5, 16, 14, 10, 20.5]), poly([4.5, 14, 0.5, 10.5, 0.5, 17.5]), hole(12.5, 12.6, 1.2, 1.2)])));
  out.push(paint("f-stripe-y", rgb(0x2b2b40, 0.75), rect(8.5, 9, 2, 10)));
  out.push(paint("f-fish-r", rgb(0xe05a5a, 0.95), flat([oval(6.5, 13, 4.5, 2.8), poly([10.5, 13, 14, 10.5, 14, 15.5]), hole(3.2, 12, 1, 1)])));

  // roadrunner: a fast bird (the speed lines are naruto's)
  out.push(
    paint(
      "f-bird",
      rgb(0x9b7653, 0.95),
      flat([
        poly([0, 9.5, 2, 8, 14, 13, 12.5, 15]),
        oval(18, 15.5, 6, 3.6),
        poly([21.5, 13.5, 25.5, 8, 30, 8, 29.5, 12, 24, 16]),
        poly([25.5, 8.5, 24.5, 4.5, 28.5, 7.5]),
        poly([29.5, 9, 35, 10.2, 29.5, 11.2]),
        hole(27.3, 9.3, 1, 1),
      ]),
    ),
  );
  out.push(paint("f-legs", dark ? rgb(0xc9b18e, 0.9) : rgb(0x5a4632, 0.9), flat([poly([16.5, 18.5, 18, 18.5, 21, 26, 19.5, 26]), poly([18.5, 18.5, 20, 18.5, 15.5, 26, 14, 26])])));

  // invaders: three saucers
  out.push(paint("f-saucer", rgb(0xb9f6ca, 0.9), flat([oval(7, 16, 6, 2), oval(22, 16, 6, 2), oval(37, 16, 6, 2)])));
  out.push(paint("f-dome", rgb(0x7fd6ff, 0.9), flat([oval(7, 13.8, 3, 2.3), oval(22, 13.8, 3, 2.3), oval(37, 13.8, 3, 2.3)])));

  // cube: a wireframe cube (front and back squares, four edges)
  const edges: Els[] = [rect(2, 9, 12, 12), hole(3, 10, 10, 10), rect(6, 5, 12, 12), hole(7, 6, 10, 10)];
  const corners: readonly number[] = [2.5, 9.5, 13.5, 9.5, 13.5, 20.5, 2.5, 20.5];
  for (let c = 0; c < 4; c++) {
    const ax = corners[c * 2] ?? 0;
    const ay = corners[c * 2 + 1] ?? 0;
    edges.push(poly([ax - 0.4, ay - 0.4, ax + 3.6, ay - 4.4, ax + 4.4, ay - 3.6, ax + 0.4, ay + 0.4]));
  }
  out.push(paint("f-cube", rgb(0x22c55e, 0.6), flat(edges)));

  // warp: three planes of stars around the row's middle
  let pf = 0.5 - 0.5;
  for (let p = 1; p <= 3; p++) {
    pf += 1;
    const dots: Els[] = [];
    let fi = 0.5 - 0.5;
    for (let i = 0; i < 8; i++) {
      fi += 1;
      const dx = ((jit(fi * 3 + pf * 11, 81) - 40) / 40) * (w / 6);
      const dy = jit(fi * 5 + pf * 7, 13) - 6;
      dots.push(rect(w / 2 + dx - 0.6, 14 + dy - 0.6, 1.2, 1.2));
    }
    out.push(paint(`f-warp-${p}`, dark ? rgb(0xffffff, 0.9) : rgb(0x1e2533, 0.8), flat(dots)));
  }

  // spidey: a spider on a thread, over a city
  out.push(paint("f-city", ink(dark, 0.16), skyline(w, [10, 14, 9, 12, 15, 12], [6, 10, 4, 8, 12, 5], 72)));
  out.push(paint("f-thread", ink(dark, 0.5), rect(16.1, 0, 0.8, 12.5)));
  const legs: Els[] = [oval(16.5, 15.6, 2.8, 3.2), oval(16.5, 12, 1.7, 1.5)];
  const leg: readonly (readonly number[])[] = [
    [14.5, 14, 9.5, 11.5, 9.5, 12.5, 14.5, 15],
    [14.2, 15.6, 9, 15.6, 9, 16.6, 14.2, 16.6],
    [14.5, 17, 10, 20.5, 10.5, 21.3, 14.8, 17.8],
  ];
  for (const l of leg) {
    legs.push(poly(l));
    const m: number[] = [];
    for (let i = 0; i < l.length; i++) m.push(i % 2 === 0 ? 33 - (l[i] ?? 0) : (l[i] ?? 0));
    legs.push(poly(m));
  }
  out.push(paint("f-spider", rgb(0xd23c3c, 0.95), flat(legs)));

  // ironman: a rocket over two city layers (the near one is spidey's)
  out.push(paint("f-city-far", ink(dark, 0.09), skyline(w, [12, 14, 10, 16, 12], [4, 7, 3, 6, 5], 64)));
  out.push(
    paint(
      "f-rocket",
      rgb(0xcfd6e2, 0.95),
      flat([poly([6, 12, 20, 12, 26, 14.5, 20, 17, 6, 17]), poly([6, 12, 3, 8.5, 10, 12]), poly([6, 17, 3, 20.5, 10, 17]), ovalHole(18, 14.5, 1.4, 1.4)]),
    ),
  );
  out.push(paint("f-flame", rgb(0xff9a3c, 0.95), poly([6, 13, 0, 14.5, 6, 16])));

  // noon: the wordmark, over drifting dust
  const dust: Els[] = [];
  k = 0;
  for (let x = -30; x < w + 30; x += 30) {
    k += 1;
    dust.push(rect(x + 4 + jit(k, 22), 4 + jit(k * 7 + 1, 15), 1.2, 1.2));
  }
  out.push(paint("f-dust", rgb(NOON, 0.3), flat(dust)));
  out.push(paint("f-noon", rgb(NOON, 0.95), flat([letterN(0, 3.5), letterO(17.5, 3.5), letterO(35, 3.5), letterN(52.5, 3.5)])));
  return out;
}

function iconDef(p: Paint): CanvasIconDefinition {
  const n = p.els.length;
  const count = n >= 0 && n <= 512 ? Math.trunc(n) : 0;
  return {
    name: asciiBytes(p.name),
    viewBox: { x: 0, y: 0, width: FLAIR_BOX, height: FLAIR_H },
    elements: count > 0 ? p.els : [],
    shapes: [{ start: 0, count, fill: { kind: "color", color: p.color }, stroke: { kind: "none" }, strokeWidth: 0, linecap: "butt", linejoin: "miter" }],
  };
}

// --- Layers -----------------------------------------------------------------------

/** One layer of a flair: an icon and how it moves (ms 0: it stays still). */
export interface FlairLayer {
  readonly icon: string;
  readonly label: string; // the icon's label: the animation finds the icon by it
  readonly ms: number;
  readonly loop: CanvasAnimationLoop;
  readonly easing: LayoutTweenEasing;
  readonly op0: number;
  readonly op1: number;
  readonly t0: CanvasTransform;
  readonly t1: CanvasTransform;
}

function tr(x: number, y: number): CanvasTransform {
  return { a: 1, b: 0, c: 0, d: 1, tx: x, ty: y };
}

/** Move from (x0, y0) to (x1, y1), then start again. */
function slide(icon: string, label: string, ms: number, x0: number, y0: number, x1: number, y1: number): FlairLayer {
  return { icon, label, ms, loop: "wrap", easing: "linear", op0: 1, op1: 1, t0: tr(x0, y0), t1: tr(x1, y1) };
}

/** Lean left and right about the row's foot (a skew), back and forth. */
function sway(icon: string, label: string, ms: number, k: number): FlairLayer {
  const t0: CanvasTransform = { a: 1, b: 0, c: -k, d: 1, tx: k * FLAIR_H, ty: 0 };
  const t1: CanvasTransform = { a: 1, b: 0, c: k, d: 1, tx: -k * FLAIR_H, ty: 0 };
  return { icon, label, ms, loop: "ping_pong", easing: "standard", op0: 1, op1: 1, t0, t1 };
}

/** Grow from scale s0 to s1 about (cx, cy) while the opacity goes op0 to op1. */
function zoom(icon: string, label: string, ms: number, s0: number, s1: number, cx: number, cy: number, op0: number, op1: number): FlairLayer {
  const t0: CanvasTransform = { a: s0, b: 0, c: 0, d: s0, tx: cx * (1 - s0), ty: cy * (1 - s0) };
  const t1: CanvasTransform = { a: s1, b: 0, c: 0, d: s1, tx: cx * (1 - s1), ty: cy * (1 - s1) };
  return { icon, label, ms, loop: "wrap", easing: "linear", op0, op1, t0, t1 };
}

/** The layers of flair `f` on a `w`-wide row, bottom first. */
export function flairLayers(f: number, w: number): FlairLayer[] {
  switch (f) {
    case 0: // rain: HexoKit's two lanes of dashes, drifting right
      return [slide("f-rain-a", "flair rain 1", 1400, 0, 0, 36, 0), slide("f-rain-b", "flair rain 2", 1400, 0, 0, 28, 0)];
    case 1: // scan: crawling scan lines; a band that sweeps down, then waits
      return [
        slide("f-scan-lines", "flair scan 1", 2400, 0, 0, 0, 3),
        slide("f-scan-halo", "flair scan 2", 7000, 0, -12, 0, 100),
        slide("f-scan-core", "flair scan 3", 7000, 0, -12, 0, 100),
      ];
    case 2: // nyan
      return [
        slide("f-stars", "flair nyan 1", 2400, 0, 0, -80, 0),
        slide("f-trail-1", "flair nyan 2", 9000, -100, 0, w, 0),
        slide("f-trail-2", "flair nyan 3", 9000, -100, 0, w, 0),
        slide("f-trail-3", "flair nyan 4", 9000, -100, 0, w, 0),
        slide("f-comet", "flair nyan 5", 9000, -100, 0, w, 0),
      ];
    case 3: // naruto
      return [
        slide("f-streak", "flair naruto 1", 1400, 0, 0, -48, 0),
        slide("f-scarf", "flair naruto 2", 6000, -30, 0, w + 4, 0),
        slide("f-runner", "flair naruto 3", 6000, -30, 0, w + 4, 0),
      ];
    case 4: // onepiece
      return [
        slide("f-wave-b", "flair onepiece 1", 1333, 0, 0, -24, 0),
        slide("f-hull", "flair onepiece 2", 14000, -34, 0, w, 0),
        slide("f-sail", "flair onepiece 3", 14000, -34, 0, w, 0),
        slide("f-flag", "flair onepiece 4", 14000, -34, 0, w, 0),
        slide("f-wave-a", "flair onepiece 5", 1333, 0, 0, -16, 0),
      ];
    case 5: // pacman
      return [
        slide("f-pellet", "flair pacman 1", 7000, -60, 0, w, 0),
        slide("f-snake", "flair pacman 2", 7000, -60, 0, w, 0),
        slide("f-snake-h", "flair pacman 3", 7000, -60, 0, w, 0),
      ];
    case 6: // matrix
      return [
        slide("f-mx-c", "flair matrix 1", 6000, 0, 0, 0, 36),
        slide("f-mx-at", "flair matrix 2", 4000, 0, 0, 0, 48),
        slide("f-mx-a", "flair matrix 3", 4000, 0, 0, 0, 48),
        slide("f-mx-bt", "flair matrix 4", 5200, 0, 0, 0, 48),
        slide("f-mx-b", "flair matrix 5", 5200, 0, 0, 0, 48),
      ];
    case 7: // aquarium
      return [
        slide("f-bubble", "flair aquarium 1", 5000, 0, 0, 0, -44),
        sway("f-weed", "flair aquarium 2", 4000, 0.12),
        slide("f-fish-o", "flair aquarium 3", 22000, -22, 0, w + 2, 0),
        slide("f-fish-b", "flair aquarium 4", 17000, w + 2, 0, -18, 0),
        slide("f-fin-b", "flair aquarium 5", 17000, w + 2, 0, -18, 0),
      ];
    case 8: // nemo
      return [
        slide("f-bubble", "flair nemo 1", 4000, 0, 0, 0, -44),
        sway("f-weed", "flair nemo 2", 2600, 0.18),
        slide("f-fish-y", "flair nemo 3", 26000, -20, 0, w + 2, 0),
        slide("f-stripe-y", "flair nemo 4", 26000, -20, 0, w + 2, 0),
        slide("f-fish-r", "flair nemo 5", 15000, w + 2, 0, -16, 0),
      ];
    case 9: // roadrunner
      return [
        slide("f-streak", "flair roadrunner 1", 1000, 0, 0, -48, 0),
        slide("f-legs", "flair roadrunner 2", 3000, -36, 0, w + 4, 0),
        slide("f-bird", "flair roadrunner 3", 3000, -36, 0, w + 4, 0),
      ];
    case 10: {
      // invaders: the saucers wander from side to side
      const far = w - 48 > 4 ? w - 48 : 4;
      const t0 = tr(4, 0);
      const t1 = tr(far, 0);
      return [
        { icon: "f-saucer", label: "flair invaders 1", ms: 13000, loop: "ping_pong", easing: "standard", op0: 1, op1: 1, t0, t1 },
        { icon: "f-dome", label: "flair invaders 2", ms: 13000, loop: "ping_pong", easing: "standard", op0: 1, op1: 1, t0, t1 },
      ];
    }
    case 11: {
      // cube: turns about its middle (x 10) while it slides across and back
      const t0: CanvasTransform = { a: 1, b: 0, c: 0, d: 1, tx: 4, ty: -2 };
      const t1: CanvasTransform = { a: -1, b: 0, c: 0, d: 1, tx: w - 10, ty: 2 };
      return [{ icon: "f-cube", label: "flair cube 1", ms: 8000, loop: "ping_pong", easing: "standard", op0: 1, op1: 1, t0, t1 }];
    }
    case 12: // warp
      return [
        zoom("f-warp-1", "flair warp 1", 3600, 0.3, 3, w / 2, 14, 0, 0.9),
        zoom("f-warp-2", "flair warp 2", 4700, 0.3, 3, w / 2, 14, 0, 0.9),
        zoom("f-warp-3", "flair warp 3", 5900, 0.3, 3, w / 2, 14, 0, 0.9),
      ];
    case 13: // spidey
      return [
        slide("f-city", "flair spidey 1", 18000, 0, 0, -72, 0),
        slide("f-thread", "flair spidey 2", 9000, -32, 0, w, 0),
        slide("f-spider", "flair spidey 3", 9000, -32, 0, w, 0),
      ];
    case 14: // ironman: the rocket climbs a little as it crosses
      return [
        slide("f-city-far", "flair ironman 1", 16000, 0, 0, -64, 0),
        slide("f-city", "flair ironman 2", 6000, 0, 0, -72, 0),
        slide("f-flame", "flair ironman 3", 16000, -28, 4, w + 4, -4),
        slide("f-rocket", "flair ironman 4", 16000, -28, 4, w + 4, -4),
      ];
    case 15: // noon
      return [slide("f-dust", "flair noon 1", 11000, 0, 0, 30, 0), slide("f-noon", "flair noon 2", 7000, -70, 0, w, 0)];
  }
  return [];
}

/** The icons that the flairs marked in `used` (FLAIRS order) need, each once, for a `w`-wide row. */
export function flairIcons(used: readonly boolean[], w: number, dark: boolean): CanvasIconDefinition[] {
  const names: string[] = [];
  for (let f = 0; f < used.length; f++) {
    if (used[f] !== true) continue;
    for (const l of flairLayers(f, w)) if (!names.includes(l.icon)) names.push(l.icon);
  }
  const out: CanvasIconDefinition[] = [];
  if (names.length === 0) return out;
  for (const p of paints(w, dark)) if (names.includes(p.name)) out.push(iconDef(p));
  return out;
}

/** The path elements each flair draws on one row (FLAIRS order). */
export function flairCosts(w: number): number[] {
  const all = paints(w, true);
  const out: number[] = [];
  for (let f = 0; f < FLAIRS.length; f++) {
    let n = 0;
    for (const l of flairLayers(f, w)) {
      const p = all.find((q: Paint): boolean => q.name === l.icon);
      if (p !== undefined) for (const _e of p.els) n += 1;
    }
    out.push(n);
  }
  return out;
}

/** The render animation for `layer` on the `index`-th row that shows its label. */
export function flairAnimation(layer: FlairLayer, index: number): CanvasAnimation {
  const i = index >= 0 && index <= 100000 ? Math.trunc(index) : 0;
  const ms = layer.ms >= 1 && layer.ms <= 600000 ? Math.trunc(layer.ms) : 1000;
  return {
    label: asciiBytes(layer.label),
    index: i,
    part: "fill",
    durationMs: ms,
    easing: layer.easing,
    loop: layer.loop,
    fromOpacity: layer.op0,
    toOpacity: layer.op1,
    fromTransform: layer.t0,
    toTransform: layer.t1,
  };
}
