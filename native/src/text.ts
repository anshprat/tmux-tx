// Byte-text helpers for the core. Text in a Native SDK core is UTF-8 bytes
// (Uint8Array), and the core has no string building, regexes or JSON, so
// the small things tmux output needs live here.

export type Bytes = Uint8Array;

export function eq(a: Bytes, b: Bytes): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

export function concat(parts: readonly Bytes[]): Bytes {
  let size = 0;
  for (const p of parts) size += p.length;
  const out = new Uint8Array(size);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/** A non-negative decimal number, or -1 when the bytes are not one. */
export function parseNat(b: Bytes): number {
  if (b.length === 0 || b.length > 15) return -1;
  let n = 0;
  for (let i = 0; i < b.length; i++) {
    const c = b[i] ?? 0;
    if (c < 48 || c > 57) return -1;
    n = n * 10 + (c - 48);
  }
  return n;
}

/** The number after a one-byte sigil, as in "@12" or "$3"; -1 if none. */
export function idNumber(b: Bytes): number {
  return b.length < 2 ? -1 : parseNat(b.subarray(1));
}

export function startsWith(b: Bytes, prefix: Bytes): boolean {
  if (prefix.length > b.length) return false;
  for (let i = 0; i < prefix.length; i++) if (b[i] !== prefix[i]) return false;
  return true;
}

/** Split on one byte (String.split shapes: empty parts are kept). */
export function splitOn(b: Bytes, sep: number): Bytes[] {
  const out: Bytes[] = [];
  let from = 0;
  for (let i = 0; i < b.length; i++) {
    if (b[i] === sep) {
      out.push(b.subarray(from, i));
      from = i + 1;
    }
  }
  out.push(b.subarray(from));
  return out;
}

/** "~" for the home folder prefix. */
export function tilde(path: Bytes, home: Bytes): Bytes {
  if (home.length === 0 || !startsWith(path, home)) return path;
  const rest = path.subarray(home.length);
  if (rest.length > 0 && rest[0] !== 47) return path;
  return concat([new Uint8Array([126]), rest]);
}
