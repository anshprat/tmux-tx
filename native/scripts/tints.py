#!/usr/bin/env python3
"""Write assets/tint-*.png: the window colour swatches txn paints under rows.

HexoKit colours a window row with the tmux option @rk_win_color. Its value
is a colour family (red, orange, amber, olive, green, teal, blue, violet,
purple, magenta, slate), optionally with -light or -dark, or an old ANSI
value ("1", "1+3", ..., "8"). HexoKit turns a family into an OKLCH colour:
the family's hue, the theme's mean ANSI lightness and chroma, and +-0.14
lightness for -light/-dark. txn cannot read a terminal theme, so it uses a
fixed lightness and chroma close to common dark themes.

Native SDK markup takes colours only as theme token names, so txn draws
the tint as an image: one small see-through swatch per family, so the tint
works on light and dark themes and over the selected row. A TypeScript
view cannot crop an image (no `source-x`) and an app has 16 image slots,
so there is one image per family and -light/-dark show as the family
colour. app.zon registers tint-<family>.png as image id 1..11 in FAMILIES
order and tint-grey.png as id 12; keep TINT_FAMILIES in src/core.ts in
the same order.

Run: python3 scripts/tints.py   (from native/)
"""
import math
import os
import struct
import zlib

# name, OKLCH hue (degrees), neutral. The order is the atlas order.
FAMILIES = [
    ("red", 25, False),
    ("orange", 55, False),
    ("amber", 90, False),
    ("olive", 120, False),
    ("green", 150, False),
    ("teal", 185, False),
    ("blue", 250, False),
    ("violet", 270, False),
    ("purple", 290, False),
    ("magenta", 330, False),
    ("slate", 250, True),
]
LIGHTNESS = 0.70  # HexoKit: the theme's mean ANSI 1-6 lightness
CHROMA = 0.13  # HexoKit: the theme's mean ANSI 1-6 chroma
ALPHA = 0.26  # how strongly a row shows its colour
TILE = 4


def oklab_to_linear(L, a, b):
    l_ = L + 0.3963377774 * a + 0.2158037573 * b
    m_ = L - 0.1055613458 * a - 0.0638541728 * b
    s_ = L - 0.0894841775 * a - 1.291485548 * b
    l, m, s = l_ ** 3, m_ ** 3, s_ ** 3
    return (
        4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
        -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
        -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
    )


def in_gamut(L, C, hue):
    r = math.radians(hue)
    return all(-1e-4 <= v <= 1.0001 for v in oklab_to_linear(L, C * math.cos(r), C * math.sin(r)))


def srgb8(v):
    v = max(0.0, min(1.0, v))
    v = 12.92 * v if v <= 0.0031308 else 1.055 * v ** (1 / 2.4) - 0.055
    return max(0, min(255, round(v * 255)))


def oklch(L, C, hue):
    # Like HexoKit: lower the chroma until the colour fits in sRGB.
    for _ in range(20):
        if in_gamut(L, C, hue):
            break
        C *= 0.92
    r = math.radians(hue)
    return tuple(srgb8(v) for v in oklab_to_linear(L, C * math.cos(r), C * math.sin(r)))


def swatches():
    out = []
    for name, hue, neutral in FAMILIES:
        chroma = min(CHROMA * 0.2, 0.025) if neutral else CHROMA
        out.append((name, oklch(LIGHTNESS, chroma, hue)))
    out.append(("grey", oklch(0.55, 0.0, 0)))  # "8": HexoKit's grey (ANSI bright black)
    return out


def png(width, height, rgba_rows):
    def chunk(kind, data):
        body = kind + data
        return struct.pack(">I", len(data)) + body + struct.pack(">I", zlib.crc32(body) & 0xFFFFFFFF)

    raw = b"".join(b"\x00" + bytes(row) for row in rgba_rows)
    ihdr = struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IDAT", zlib.compress(raw, 9)) + chunk(b"IEND", b"")


def main():
    alpha = round(ALPHA * 255)
    here = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    for name, rgb in swatches():
        flat = (list(rgb) + [alpha]) * TILE
        path = os.path.join(here, "assets", f"tint-{name}.png")
        with open(path, "wb") as f:
            f.write(png(TILE, TILE, [flat] * TILE))
        print(f"wrote {path}: #{rgb[0]:02x}{rgb[1]:02x}{rgb[2]:02x} alpha {alpha}")


if __name__ == "__main__":
    main()
