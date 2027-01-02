#!/usr/bin/env python3
"""Build data/me/ - the elevation sheets me.html shades in the browser.

One PNG per chart sheet, a Web Mercator crop of the bounds in SHEETS:

  R, G   elevation in whole metres + 32768, big-endian (terrarium without
         the fraction byte)
  B      water cover 0-255 (share of the source pixels under the cell that
         are sea level or hydro-flattened)

plus sheets.json: {id: {w, h, west, east, north, south}} so the page can
place lat/lon on a sheet without repeating the bounds.

Source: AWS Terrain Tiles (terrarium PNG; USGS 3DEP over the US), public,
cached in the system temp dir (me-cache/, delete it to refetch).

The output is committed. Rerun after changing SHEETS. Stdlib only.
"""
import json
import math
import os
import struct
import tempfile
import urllib.request
import zlib

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, 'data', 'me')
CACHE = os.path.join(tempfile.gettempdir(), 'me-cache')

# id: (west, east, south, north, zoom, output width)
SHEETS = {
    'vt': (-73.35, -71.15, 43.00, 44.15, 10, 700),
    'co': (-106.02, -104.20, 39.20, 40.20, 10, 700),
    'md': (-77.35, -75.85, 38.55, 39.38, 10, 700),
    'anp': (-76.6184, -76.5184, 38.9040, 38.9818, 13, 320),
}


def fetch(name, url):
    os.makedirs(CACHE, exist_ok=True)
    path = os.path.join(CACHE, name)
    if not os.path.exists(path):
        req = urllib.request.Request(url, headers={'User-Agent': 'build_me.py'})
        with urllib.request.urlopen(req, timeout=60) as r:
            raw = r.read()
        with open(path, 'wb') as f:
            f.write(raw)
    with open(path, 'rb') as f:
        return f.read()


def png_rgb(raw):
    """Decode a non-interlaced 8-bit RGB PNG -> (w, h, bytearray of rgb)."""
    assert raw[:8] == b'\x89PNG\r\n\x1a\n'
    pos, idat = 8, b''
    while pos < len(raw):
        ln, typ = struct.unpack('>I4s', raw[pos:pos + 8])
        chunk = raw[pos + 8:pos + 8 + ln]
        pos += 12 + ln
        if typ == b'IHDR':
            w, h, depth, ctype, _, _, inter = struct.unpack('>IIBBBBB', chunk)
            assert depth == 8 and ctype == 2 and inter == 0, 'unsupported PNG'
        elif typ == b'IDAT':
            idat += chunk
    data = zlib.decompress(idat)
    stride = w * 3
    out, prev = bytearray(), bytearray(stride)
    for y in range(h):
        f = data[y * (stride + 1)]
        line = bytearray(data[y * (stride + 1) + 1:(y + 1) * (stride + 1)])
        if f == 1:
            for i in range(3, stride):
                line[i] = (line[i] + line[i - 3]) & 255
        elif f == 2:
            for i in range(stride):
                line[i] = (line[i] + prev[i]) & 255
        elif f == 3:
            for i in range(stride):
                a = line[i - 3] if i >= 3 else 0
                line[i] = (line[i] + ((a + prev[i]) >> 1)) & 255
        elif f == 4:
            for i in range(stride):
                a = line[i - 3] if i >= 3 else 0
                b = prev[i]
                c = prev[i - 3] if i >= 3 else 0
                p = a + b - c
                pa, pb, pc = abs(p - a), abs(p - b), abs(p - c)
                line[i] = (line[i] + (a if pa <= pb and pa <= pc else b if pb <= pc else c)) & 255
        out += line
        prev = line
    return w, h, out


def png_write(path, w, h, rgb):
    """8-bit RGB PNG, each row on whichever filter leaves the smallest residue."""
    def chunk(typ, body):
        return struct.pack('>I', len(body)) + typ + body + struct.pack('>I', zlib.crc32(typ + body))

    def cost(line):
        return sum(v if v < 128 else 256 - v for v in line)

    stride = w * 3
    raw, prev = bytearray(), bytes(stride)
    for y in range(h):
        cur = bytes(rgb[y * stride:(y + 1) * stride])
        left = bytes(3) + cur[:-3]
        upleft = bytes(3) + prev[:-3]
        paeth = bytearray(stride)
        for i in range(stride):
            a, b, c = left[i], prev[i], upleft[i]
            p = a + b - c
            pa, pb, pc = abs(p - a), abs(p - b), abs(p - c)
            paeth[i] = (cur[i] - (a if pa <= pb and pa <= pc else b if pb <= pc else c)) & 255
        cands = [
            (0, cur),
            (1, bytes((cur[i] - left[i]) & 255 for i in range(stride))),
            (2, bytes((cur[i] - prev[i]) & 255 for i in range(stride))),
            (3, bytes((cur[i] - ((left[i] + prev[i]) >> 1)) & 255 for i in range(stride))),
            (4, bytes(paeth)),
        ]
        f, line = min(cands, key=lambda c: cost(c[1]))
        raw.append(f)
        raw += line
        prev = cur
    with open(path, 'wb') as f:
        f.write(b'\x89PNG\r\n\x1a\n'
                + chunk(b'IHDR', struct.pack('>IIBBBBB', w, h, 8, 2, 0, 0, 0))
                + chunk(b'IDAT', zlib.compress(bytes(raw), 9))
                + chunk(b'IEND', b''))


def merc_px(lat, lon, z):
    n = 256 * 2 ** z
    s = math.sin(math.radians(lat))
    return (lon + 180) / 360 * n, (0.5 - math.log((1 + s) / (1 - s)) / (4 * math.pi)) * n


def build(sid, west, east, south, north, z, ow):
    x0, y0 = merc_px(north, west, z)
    x1, y1 = merc_px(south, east, z)
    oh = round(ow * (y1 - y0) / (x1 - x0))
    tx0, ty0 = int(x0) >> 8, int(y0) >> 8
    tx1, ty1 = int(x1) >> 8, int(y1) >> 8
    mw, mh = (tx1 - tx0 + 1) * 256, (ty1 - ty0 + 1) * 256
    # Mosaic of source elevation, metres.
    el = [0.0] * (mw * mh)
    for ty in range(ty0, ty1 + 1):
        for tx in range(tx0, tx1 + 1):
            raw = fetch('terrarium-%d-%d-%d.png' % (z, tx, ty),
                        'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/%d/%d/%d.png' % (z, tx, ty))
            _, _, px = png_rgb(raw)
            ox, oy = (tx - tx0) * 256, (ty - ty0) * 256
            for y in range(256):
                row = (oy + y) * mw + ox
                i = y * 768
                for x in range(256):
                    el[row + x] = px[i] * 256 + px[i + 1] + px[i + 2] / 256 - 32768
                    i += 3
    # Water: at or below sea level, or flat against all four neighbours
    # (3DEP hydro-flattens lakes and wide rivers).
    wat = bytearray(mw * mh)
    for y in range(1, mh - 1):
        for x in range(1, mw - 1):
            i = y * mw + x
            e = el[i]
            if e <= 0.0 or (abs(el[i - 1] - e) < 0.02 and abs(el[i + 1] - e) < 0.02
                            and abs(el[i - mw] - e) < 0.02 and abs(el[i + mw] - e) < 0.02):
                wat[i] = 1
    # Drop flat specks (a lone flat cell on a plain is not a lake): keep a
    # cell only if at least 5 of its 8 neighbours are water too.
    keep = bytearray(mw * mh)
    for y in range(1, mh - 1):
        for x in range(1, mw - 1):
            i = y * mw + x
            if wat[i] and (wat[i - 1] + wat[i + 1] + wat[i - mw] + wat[i + mw]
                           + wat[i - mw - 1] + wat[i - mw + 1] + wat[i + mw - 1] + wat[i + mw + 1]) >= 5:
                keep[i] = 1
    # Area-average down to the output grid.
    fx0, fy0 = x0 - tx0 * 256, y0 - ty0 * 256
    sx, sy = (x1 - x0) / ow, (y1 - y0) / oh
    out = bytearray(ow * oh * 3)
    for oy in range(oh):
        ya, yb = fy0 + oy * sy, fy0 + (oy + 1) * sy
        ys = range(int(ya), min(mh - 1, int(yb)) + 1)
        for ox in range(ow):
            xa, xb = fx0 + ox * sx, fx0 + (ox + 1) * sx
            se = sw = n = 0
            for yy in ys:
                row = yy * mw
                for xx in range(int(xa), min(mw - 1, int(xb)) + 1):
                    se += el[row + xx]
                    sw += keep[row + xx]
                    n += 1
            v = max(0, min(65535, round(se / n) + 32768))
            o = (oy * ow + ox) * 3
            out[o], out[o + 1], out[o + 2] = v >> 8, v & 255, round(255 * sw / n)
    png_write(os.path.join(OUT, sid + '.png'), ow, oh, out)
    print('%-4s %dx%d  %d tiles  %d bytes' % (
        sid, ow, oh, (tx1 - tx0 + 1) * (ty1 - ty0 + 1), os.path.getsize(os.path.join(OUT, sid + '.png'))))
    return {'w': ow, 'h': oh, 'west': west, 'east': east, 'north': north, 'south': south}


def main():
    os.makedirs(OUT, exist_ok=True)
    meta = {sid: build(sid, *s) for sid, s in SHEETS.items()}
    with open(os.path.join(OUT, 'sheets.json'), 'w', newline='\n') as f:
        json.dump(meta, f, separators=(',', ':'))
        f.write('\n')


if __name__ == '__main__':
    main()
