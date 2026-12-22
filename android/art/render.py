#!/usr/bin/env python3
"""Draws the Android icons from the logo files beside this script. Needs Inkscape.

    python3 android/art/render.py

color.svg and grayscale.svg are the full logo; grayscale_small.svg is for sizes under 32px.
"""
import math, os, random, shutil, struct, subprocess, tempfile, zlib

ART = os.path.dirname(os.path.abspath(__file__))
RES = os.path.join(ART, "..", "app", "src", "main", "res")
INKSCAPE = shutil.which("inkscape") or "/Applications/Inkscape.app/Contents/MacOS/inkscape"
DENSITIES = {"mdpi": 1, "hdpi": 1.5, "xhdpi": 2, "xxhdpi": 3, "xxxhdpi": 4}
DOCUMENT = 655.36  # the width and height of every logo file
MEASURE = 1024


def export(source, target, size, area=None):
    command = [INKSCAPE, os.path.join(ART, source), "--export-type=png",
               f"--export-filename={target}", f"--export-width={size}", f"--export-height={size}"]
    if area:
        command.append("--export-area=" + ":".join(f"{v:.4f}" for v in area))
    subprocess.run(command, check=True, capture_output=True)


def read_png(path):
    """Rows of RGBA bytes, from the 8-bit RGBA files Inkscape writes."""
    data = open(path, "rb").read()
    at, packed, header = 8, b"", None
    while at < len(data):
        length, kind = struct.unpack(">I4s", data[at:at + 8])
        body = data[at + 8:at + 8 + length]
        if kind == b"IHDR":
            header = struct.unpack(">IIBBBBB", body)
        elif kind == b"IDAT":
            packed += body
        at += 12 + length
    width, height, depth, colour = header[:4]
    assert (depth, colour) == (8, 6), header
    raw, stride, rows = zlib.decompress(packed), width * 4, []
    previous = bytearray(stride)
    for y in range(height):
        start = y * (stride + 1)
        kind, line = raw[start], bytearray(raw[start + 1:start + 1 + stride])
        for x in range(stride):
            left = line[x - 4] if x >= 4 else 0
            up = previous[x]
            corner = previous[x - 4] if x >= 4 else 0
            if kind == 1:
                line[x] = (line[x] + left) & 255
            elif kind == 2:
                line[x] = (line[x] + up) & 255
            elif kind == 3:
                line[x] = (line[x] + (left + up) // 2) & 255
            elif kind == 4:
                guess = left + up - corner
                nearest = min((left, up, corner), key=lambda v: abs(guess - v))
                line[x] = (line[x] + nearest) & 255
        rows.append(line)
        previous = line
    return rows


def write_png(path, rows):
    def chunk(kind, body):
        return struct.pack(">I", len(body)) + kind + body + struct.pack(">I", zlib.crc32(kind + body))

    size = len(rows)
    packed = zlib.compress(b"".join(b"\0" + bytes(row) for row in rows), 9)
    with open(path, "wb") as out:
        out.write(b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", size, size, 8, 6, 0, 0, 0))
                  + chunk(b"IDAT", packed) + chunk(b"IEND", b""))


def ink(source, scratch):
    """The outermost points of the drawing, in document units."""
    path = os.path.join(scratch, "measure.png")
    export(source, path, MEASURE)
    scale, points = DOCUMENT / MEASURE, []
    for y, row in enumerate(read_png(path)):
        xs = [x for x in range(MEASURE) if row[x * 4 + 3] > 8]
        if xs:
            for x in (xs[0], xs[-1] + 1):
                points += [(x * scale, y * scale), (x * scale, (y + 1) * scale)]
    return points


def enclosing_circle(points):
    """The smallest circle around all the points (Welzl)."""
    def holds(c, p):
        return c is not None and math.dist(c[:2], p) <= c[2] + 1e-7

    def two(a, b):
        return ((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, math.dist(a, b) / 2)

    def three(a, b, c):
        d = 2 * (a[0] * (b[1] - c[1]) + b[0] * (c[1] - a[1]) + c[0] * (a[1] - b[1]))
        if abs(d) < 1e-9:
            return max((two(a, b), two(a, c), two(b, c)), key=lambda k: k[2])
        sa, sb, sc = (p[0] ** 2 + p[1] ** 2 for p in (a, b, c))
        x = (sa * (b[1] - c[1]) + sb * (c[1] - a[1]) + sc * (a[1] - b[1])) / d
        y = (sa * (c[0] - b[0]) + sb * (a[0] - c[0]) + sc * (b[0] - a[0])) / d
        return (x, y, math.dist((x, y), a))

    points = points[:]
    random.Random(1).shuffle(points)
    circle = None
    for i, p in enumerate(points):
        if holds(circle, p):
            continue
        circle = (p[0], p[1], 0)
        for j, q in enumerate(points[:i]):
            if holds(circle, q):
                continue
            circle = two(p, q)
            for r in points[:j]:
                if not holds(circle, r):
                    circle = three(p, q, r)
    return circle


def square(x, y, side):
    return (x - side / 2, y - side / 2, x + side / 2, y + side / 2)


def one_colour(path):
    """White, with the drawing's tones as alpha: black solid, gray half, white a hole."""
    rows = read_png(path)
    for row in rows:
        for x in range(0, len(row), 4):
            tone = row[x]
            solid = 1 - 0.5 * tone / 179 if tone <= 179 else 0.5 * (255 - tone) / 76
            row[x:x + 4] = bytes((255, 255, 255, round(row[x + 3] * solid)))
    write_png(path, rows)


def main():
    with tempfile.TemporaryDirectory() as scratch:
        # A launcher may cut anything outside the middle 66 of the 108dp canvas.
        x, y, radius = enclosing_circle(ink("color.svg", scratch))
        launcher = square(x, y, 2 * radius * 108 / 66)
        # A notification icon is 24dp with 1dp to spare on each side.
        points = ink("grayscale_small.svg", scratch)
        low = [min(p[i] for p in points) for i in (0, 1)]
        high = [max(p[i] for p in points) for i in (0, 1)]
        side = max(high[0] - low[0], high[1] - low[1]) * 24 / 22
        notification = square((low[0] + high[0]) / 2, (low[1] + high[1]) / 2, side)

    for name, scale in DENSITIES.items():
        folder = os.path.join(RES, f"drawable-{name}")
        os.makedirs(folder, exist_ok=True)
        export("color.svg", os.path.join(folder, "icon_foreground.png"), round(108 * scale), launcher)
        themed = os.path.join(folder, "icon_monochrome.png")
        export("grayscale.svg", themed, round(108 * scale), launcher)
        one_colour(themed)
        small = os.path.join(folder, "notification.png")
        export("grayscale_small.svg", small, round(24 * scale), notification)
        one_colour(small)


if __name__ == "__main__":
    main()
