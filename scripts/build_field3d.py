#!/usr/bin/env python3
"""Build data/field3d/scene.json - the static scene for field3d.html.

An 8 km square around the field, in metres east / north of the tracker's
field point (SITE.tracker lat/lon - the same origin patternwx's tracks.json
uses, so flown tracks drop straight in):

  grid      401 x 401 vertices, 20 m apart, row 0 = north edge
            elev    int16 decimetres, base64 (tidal water carved to -1.5 m)
            canopy  uint8 percent tree canopy, base64
  roads     [class, flags, [dx, dy, ...]]   class = ROAD_CLASSES index,
            flags bit 0 = bridge
  areas     [class, [dx, dy, ...]]          class = AREA_CLASSES index
  bnear     [kind, height_dm, [dx, dy, ...]]  footprints within NEAR_M
  bfar      flat ints, 6 per building: cx, cy, w, d (Q units), angle deg,
            height dm - the minimum-area rectangle of the footprint
  taxiways  [[dx, dy, ...]] centrelines     apron  [[dx, dy, ...]]
  holds     [x, y, ...] holding positions (Q units)
  piers     [closed, [dx, dy, ...]]
  masts     [x_m, y_m, height_m]            only those OSM gives a height
  labels    [kind, name, x_m, y_m]
  airport   FAA runway ends, displaced thresholds, PAPI sides, obstructions

Every polyline is delta-coded ints in Q (0.25 m) units: first pair absolute,
then differences.

Sources, all public, fetched once and cached in the system temp dir
(field3d-cache/, delete it to refetch):
  - OpenStreetMap via Overpass (ODbL) - roads, buildings, taxiways, apron,
    hangars, land use, piers, place names.
  - USGS 3DEP 1/3 arc-second through the AWS Terrain Tiles (terrarium PNG,
    zoom 14). Hydro-flattened: tidal water sits at 0, which is the water
    mask - unioned with OSM's South River relation.
  - NLCD 2021 tree canopy cover through the MRLC WMS (30 m). The page
    scatters trees from it; bare-earth DEMs carry none.
  - Runway ends, displaced thresholds, PAPI, obstructions: FAA NASR as
    published by AirNav, effective 2026-12-24 (AIRPORT below). Hand-kept.

The output is committed. Rerun to refresh OSM or after re-siting (edit
ORIGIN / AIRPORT here and SITE in js/site-config.js together). Stdlib only.
"""

import base64
import hashlib
import json
import math
import struct
import sys
import tempfile
import time
import urllib.parse
import urllib.request
import zlib
from pathlib import Path

ORIGIN = (38.9422, -76.5684)        # SITE.tracker.lat / lon
R_M = 3440.065 * 1852.0             # build_patternwx's earth radius
HALF = 4000.0                       # half the box, metres
STEP = 20.0
N = int(2 * HALF / STEP) + 1        # 401
Q = 0.25                            # polyline unit, metres
NEAR_M = 1300.0                     # full footprints inside this radius
SERVICE_M = 1600.0                  # driveways / aisles only inside this
FT = 0.3048
UA = 'jesselevine.net field3d scene build (one-time, stdlib urllib)'

AIRPORT = {
    'id': 'KANP', 'source': 'FAA NASR via AirNav, effective 2026-12-24',
    'elev_ft': 34.2, 'width_ft': 48, 'length_ft': 2505,
    'ends': [
        {'name': '12', 'lat': 38 + 56.634667 / 60, 'lon': -(76 + 34.355333 / 60),
         'elev_ft': 30.6, 'displaced_ft': 476, 'papi_side': 'L', 'papi_deg': 5.75,
         'marking': 'basic',
         'obstructions': [{'what': 'trees', 'height_ft': 105, 'dist_ft': 1873,
                           'offset_ft': 32, 'side': 'L'}]},
        {'name': '30', 'lat': 38 + 56.510482 / 60, 'lon': -(76 + 33.851480 / 60),
         'elev_ft': 31.3, 'displaced_ft': 326, 'papi_side': 'R', 'papi_deg': 4.25,
         'marking': 'nonprecision',
         'obstructions': [{'what': 'trees', 'height_ft': 63, 'dist_ft': 803,
                           'offset_ft': 84, 'side': 'R'}]},
    ],
}

ROAD_CLASSES = ['motorway', 'trunk', 'primary', 'secondary', 'tertiary',
                'residential', 'service', 'link']
AREA_CLASSES = ['grass', 'pitch', 'farmland', 'wetland', 'sand', 'paved',
                'wood', 'airfield', 'water', 'golf']

OVERPASS = 'https://overpass-api.de/api/interpreter'
CACHE = Path(tempfile.gettempdir()) / 'field3d-cache'
OUT = Path(__file__).resolve().parent.parent / 'data' / 'field3d' / 'scene.json'

COS0 = math.cos(math.radians(ORIGIN[0]))
DLAT = math.degrees(HALF / R_M)
DLON = DLAT / COS0


def to_xy(lat, lon):
    return (math.radians(lon - ORIGIN[1]) * COS0 * R_M,
            math.radians(lat - ORIGIN[0]) * R_M)


def to_ll(x, y):
    return (ORIGIN[0] + math.degrees(y / R_M),
            ORIGIN[1] + math.degrees(x / (R_M * COS0)))


# ------------------------------------------------------------------ fetching
def fetch(name, url, data=None):
    CACHE.mkdir(parents=True, exist_ok=True)
    p = CACHE / name
    if p.exists() and p.stat().st_size:
        return p.read_bytes()
    req = urllib.request.Request(url, data=data, headers={'User-Agent': UA})
    for attempt in range(4):
        try:
            with urllib.request.urlopen(req, timeout=180) as r:
                body = r.read()
            p.write_bytes(body)
            print('  fetched', name, len(body), file=sys.stderr)
            return body
        except Exception as e:                      # noqa: BLE001
            print('  retry', name, e, file=sys.stderr)
            time.sleep(5 * (attempt + 1))
    raise SystemExit('could not fetch ' + url)


def overpass(name, body):
    s, w = ORIGIN[0] - DLAT * 1.05, ORIGIN[1] - DLON * 1.05
    n, e = ORIGIN[0] + DLAT * 1.05, ORIGIN[1] + DLON * 1.05
    q = '[out:json][timeout:120][bbox:%.4f,%.4f,%.4f,%.4f];(%s);out body geom;' % (s, w, n, e, body)
    key = hashlib.sha1(q.encode()).hexdigest()[:10]
    raw = fetch('%s-%s.json' % (name, key), OVERPASS,
                urllib.parse.urlencode({'data': q}).encode())
    return json.loads(raw.decode('utf-8'))['elements']


def png_rgb(raw):
    """Decode a non-interlaced 8-bit PNG (RGB, RGBA or palette) -> (w, h, rows of (r, g, b))."""
    assert raw[:8] == b'\x89PNG\r\n\x1a\n'
    pos, idat, plte = 8, b'', None
    while pos < len(raw):
        ln, typ = struct.unpack('>I4s', raw[pos:pos + 8])
        chunk = raw[pos + 8:pos + 8 + ln]
        pos += 12 + ln
        if typ == b'IHDR':
            w, h, depth, ctype, _, _, inter = struct.unpack('>IIBBBBB', chunk)
            assert depth == 8 and inter == 0, 'unsupported PNG'
        elif typ == b'PLTE':
            plte = chunk
        elif typ == b'IDAT':
            idat += chunk
    bpp = {2: 3, 6: 4, 3: 1, 0: 1}[ctype]
    data = zlib.decompress(idat)
    stride = w * bpp
    rows, prev = [], bytearray(stride)
    for y in range(h):
        f = data[y * (stride + 1)]
        line = bytearray(data[y * (stride + 1) + 1:(y + 1) * (stride + 1)])
        for i in range(stride):
            a = line[i - bpp] if i >= bpp else 0
            b = prev[i]
            c = prev[i - bpp] if i >= bpp else 0
            if f == 1:
                line[i] = (line[i] + a) & 255
            elif f == 2:
                line[i] = (line[i] + b) & 255
            elif f == 3:
                line[i] = (line[i] + ((a + b) >> 1)) & 255
            elif f == 4:
                p = a + b - c
                pa, pb, pc = abs(p - a), abs(p - b), abs(p - c)
                line[i] = (line[i] + (a if pa <= pb and pa <= pc else b if pb <= pc else c)) & 255
        prev = line
        if ctype == 3:
            rows.append([(plte[v * 3], plte[v * 3 + 1], plte[v * 3 + 2]) for v in line])
        elif ctype == 0:
            rows.append([(v, v, v) for v in line])
        else:
            rows.append([(line[i], line[i + 1], line[i + 2]) for i in range(0, stride, bpp)])
    return w, h, rows


# ----------------------------------------------------------------- elevation
Z = 14
_tiles = {}


def tile(tx, ty):
    if (tx, ty) not in _tiles:
        raw = fetch('terrarium-%d-%d-%d.png' % (Z, tx, ty),
                    'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/%d/%d/%d.png' % (Z, tx, ty))
        _, _, rows = png_rgb(raw)
        _tiles[(tx, ty)] = [[r * 256 + g + b / 256 - 32768 for r, g, b in row] for row in rows]
    return _tiles[(tx, ty)]


def elev_px(px, py):
    return tile(px >> 8, py >> 8)[py & 255][px & 255]


def elev_at(lat, lon):
    n = 256 * 2 ** Z
    fx = (lon + 180) / 360 * n - 0.5
    s = math.sin(math.radians(lat))
    fy = (0.5 - math.log((1 + s) / (1 - s)) / (4 * math.pi)) * n - 0.5
    x0, y0 = math.floor(fx), math.floor(fy)
    u, v = fx - x0, fy - y0
    return ((elev_px(x0, y0) * (1 - u) + elev_px(x0 + 1, y0) * u) * (1 - v)
            + (elev_px(x0, y0 + 1) * (1 - u) + elev_px(x0 + 1, y0 + 1) * u) * v)


# ------------------------------------------------------------------ geometry
def geom_xy(e):
    return [to_xy(p['lat'], p['lon']) for p in e['geometry']]


def dp(pts, tol):
    """Douglas-Peucker, iterative."""
    if len(pts) < 3:
        return pts
    keep = [False] * len(pts)
    keep[0] = keep[-1] = True
    stack = [(0, len(pts) - 1)]
    while stack:
        a, b = stack.pop()
        ax, ay = pts[a]
        bx, by = pts[b]
        dx, dy = bx - ax, by - ay
        L = math.hypot(dx, dy) or 1e-9
        best, bi = tol, -1
        for i in range(a + 1, b):
            d = abs((pts[i][0] - ax) * dy - (pts[i][1] - ay) * dx) / L
            if d > best:
                best, bi = d, i
        if bi >= 0:
            keep[bi] = True
            stack += [(a, bi), (bi, b)]
    return [p for p, k in zip(pts, keep) if k]


def dp_any(pts, tol):
    """dp() for open lines; closed rings are split at the vertex farthest from the start."""
    if len(pts) > 3 and pts[0] == pts[-1]:
        m = max(range(len(pts)), key=lambda i: (pts[i][0] - pts[0][0]) ** 2 + (pts[i][1] - pts[0][1]) ** 2)
        return dp(pts[:m + 1], tol) + dp(pts[m:], tol)[1:]
    return dp(pts, tol)


def enc(pts):
    out, px, py = [], 0, 0
    for x, y in pts:
        qx, qy = round(x / Q), round(y / Q)
        if out and qx == px and qy == py:
            continue
        out += [qx - px, qy - py]
        px, py = qx, qy
    return out


def inside_box(pts, pad=0.0):
    return any(abs(x) <= HALF + pad and abs(y) <= HALF + pad for x, y in pts)


def area_of(pts):
    return 0.5 * sum(pts[i][0] * pts[i + 1][1] - pts[i + 1][0] * pts[i][1]
                     for i in range(len(pts) - 1))


def min_rect(pts):
    """Minimum-area bounding rectangle -> cx, cy, w (long side), d, angle of the long side (rad)."""
    best = None
    for i in range(len(pts) - 1):
        ex, ey = pts[i + 1][0] - pts[i][0], pts[i + 1][1] - pts[i][1]
        L = math.hypot(ex, ey)
        if L < 0.3:
            continue
        ux, uy = ex / L, ey / L
        us = [p[0] * ux + p[1] * uy for p in pts]
        vs = [-p[0] * uy + p[1] * ux for p in pts]
        w, d = max(us) - min(us), max(vs) - min(vs)
        if best is None or w * d < best[0]:
            cu, cv = (max(us) + min(us)) / 2, (max(vs) + min(vs)) / 2
            best = (w * d, cu * ux - cv * uy, cu * uy + cv * ux, w, d, math.atan2(uy, ux))
    if best is None:
        return None
    _, cx, cy, w, d, a = best
    if d > w:
        w, d, a = d, w, a + math.pi / 2
    return cx, cy, w, d, a


def fill_mask(rings, mask, value=1):
    """Even-odd scanline fill of closed rings onto the vertex grid."""
    edges = []
    for r in rings:
        for (x0, y0), (x1, y1) in zip(r, r[1:]):
            if y0 != y1:
                edges.append((x0, y0, x1, y1) if y0 < y1 else (x1, y1, x0, y0))
    if not edges:
        return
    for j in range(N):
        y = HALF - j * STEP
        xs = sorted(x0 + (y - y0) * (x1 - x0) / (y1 - y0)
                    for x0, y0, x1, y1 in edges if y0 <= y < y1)
        for a, b in zip(xs[0::2], xs[1::2]):
            i0 = max(0, math.ceil((a + HALF) / STEP))
            i1 = min(N - 1, math.floor((b + HALF) / STEP))
            for i in range(i0, i1 + 1):
                mask[j * N + i] = value


def stitch(ways):
    """Join open member ways end to end into closed rings."""
    ways = [list(w) for w in ways if len(w) > 1]
    rings = []
    while ways:
        cur = ways.pop()
        grew = True
        while cur[0] != cur[-1] and grew:
            grew = False
            for k, w in enumerate(ways):
                if w[0] == cur[-1]:
                    cur += w[1:]
                elif w[-1] == cur[-1]:
                    cur += w[-2::-1]
                else:
                    continue
                ways.pop(k)
                grew = True
                break
        if cur[0] != cur[-1]:
            cur.append(cur[0])
        rings.append(cur)
    return rings


# --------------------------------------------------------------------- build
def main():
    print('OSM', file=sys.stderr)
    els = overpass('osm', ''.join([
        'way[aeroway];node[aeroway];way[building];',
        'way[highway~"^(motorway|trunk|primary|secondary|tertiary|unclassified|residential|service'
        '|motorway_link|trunk_link|primary_link|secondary_link)$"];',
        'way[natural~"^(water|wood|wetland|scrub|beach)$"];relation[natural=water];',
        'way[landuse];way[leisure~"^(park|golf_course|pitch)$"];',
        'way[man_made=pier];node[man_made~"^(tower|mast)$"];',
    ]))
    places = overpass('places', ''.join([
        'node[place~"^(city|town|village|suburb|hamlet|neighbourhood|locality)$"];',
        'node[natural~"^(bay|cape|peninsula)$"][name];way[natural~"^(bay|water)$"][name];',
        'relation[natural~"^(bay|water)$"][name];',
    ]))

    # ---- elevation + water
    print('elevation', file=sys.stderr)
    elev = [0.0] * (N * N)
    for j in range(N):
        for i in range(N):
            lat, lon = to_ll(-HALF + i * STEP, HALF - j * STEP)
            elev[j * N + i] = elev_at(lat, lon)
    water = bytearray(N * N)
    for k, h in enumerate(elev):
        if h <= 0.02:
            water[k] = 1
    for e in els:
        if e['type'] == 'relation' and e.get('tags', {}).get('natural') == 'water':
            outer = [[to_xy(p['lat'], p['lon']) for p in m['geometry']]
                     for m in e['members'] if m['type'] == 'way' and m.get('geometry')]
            fill_mask(stitch(outer), water)
    # drop specks: a wet vertex with under 3 wet neighbours of 8 is DEM noise
    wet = bytearray(water)
    for j in range(1, N - 1):
        for i in range(1, N - 1):
            k = j * N + i
            if water[k]:
                n8 = sum(water[k + dj * N + di] for dj in (-1, 0, 1) for di in (-1, 0, 1)) - 1
                if n8 < 3:
                    wet[k] = 0
    water = wet
    for k in range(N * N):
        elev[k] = -1.5 if water[k] else max(elev[k], 0.4)
    print('  water vertices %d of %d, max elev %.1f m' % (sum(water), N * N, max(elev)), file=sys.stderr)

    # ---- canopy
    print('canopy', file=sys.stderr)
    hs_lat, hs_lon = DLAT / (N - 1), DLON / (N - 1)      # half a cell, degrees
    bbox = '%.6f,%.6f,%.6f,%.6f' % (ORIGIN[1] - DLON - hs_lon, ORIGIN[0] - DLAT - hs_lat,
                                    ORIGIN[1] + DLON + hs_lon, ORIGIN[0] + DLAT + hs_lat)
    raw = fetch('canopy-%d.png' % N,
                'https://www.mrlc.gov/geoserver/mrlc_display/wms?service=WMS&version=1.1.1'
                '&request=GetMap&layers=nlcd_tcc_conus_2021_v2021-4&styles=&srs=EPSG:4326'
                '&format=image/png&width=%d&height=%d&bbox=%s' % (N, N, bbox))
    w, h, rows = png_rgb(raw)
    assert (w, h) == (N, N)
    # the layer's ramp runs white (0 %) to dark green (100 %); red falls linearly
    canopy = bytearray(N * N)
    for j in range(N):
        for i in range(N):
            r, g, b = rows[j][i]
            canopy[j * N + i] = 0 if water[j * N + i] else max(0, min(100, round((255 - r) / 2.49)))

    # ---- OSM features
    print('features', file=sys.stderr)
    roads, areas, bnear, bfar, taxiways, apron, holds, piers, masts = [], [], [], [], [], [], [], [], []
    stats, road_refs = {}, {}
    for e in els:
        t = e.get('tags', {})
        if e['type'] == 'node':
            x, y = to_xy(e['lat'], e['lon'])
            if abs(x) > HALF or abs(y) > HALF:
                continue
            if t.get('aeroway') == 'holding_position':
                holds += [round(x / Q), round(y / Q)]
            elif t.get('man_made') in ('mast', 'tower') and t.get('height'):
                try:
                    masts.append([round(x), round(y), round(float(t['height'].split()[0]))])
                except ValueError:
                    pass
            continue
        if e['type'] != 'way' or not e.get('geometry'):
            continue
        pts = geom_xy(e)
        if not inside_box(pts):
            continue
        closed = len(pts) > 3 and pts[0] == pts[-1]
        dist = min(math.hypot(x, y) for x, y in pts)

        if 'building' in t and closed:
            a = abs(area_of(pts))
            if a < 14:
                continue
            kind = 1 if (t.get('aeroway') == 'hangar' or t['building'] == 'hangar') else 0
            if t.get('height'):
                try:
                    hgt = float(t['height'].split()[0])
                except ValueError:
                    hgt = 0
            else:
                hgt = 0
            if not hgt and t.get('building:levels'):
                try:
                    hgt = float(t['building:levels']) * 3.2 + 1.0
                except ValueError:
                    hgt = 0
            if not hgt:      # untagged: by footprint, with a stable per-building wobble
                wob = (e['id'] % 17) / 17.0
                hgt = (6.5 if kind else 3.2 + wob if a < 45 else 5.0 + 2.2 * wob if a < 380
                       else 6.5 + 1.5 * wob if a < 1500 else 8.5 + wob)
            if kind:
                hgt = max(hgt, 6.0)
            if dist <= NEAR_M:
                bnear.append([kind, round(hgt * 10), enc(dp_any(pts, 0.35))])
            else:
                if a < 40:
                    continue
                r = min_rect(pts)
                if r:
                    cx, cy, w_, d_, ang = r
                    bfar += [round(cx / Q), round(cy / Q), round(w_ / Q), round(d_ / Q),
                             round(math.degrees(ang)) % 180, round(hgt * 10)]
            stats['buildings'] = stats.get('buildings', 0) + 1
            continue

        aw = t.get('aeroway')
        if aw == 'taxiway':
            taxiways.append(enc(pts))
            continue
        if aw == 'apron' and closed:
            apron.append(enc(pts))
            continue
        if aw == 'aerodrome' and closed:
            areas.append([AREA_CLASSES.index('airfield'), enc(dp_any(pts, 1.0))])
            continue
        if aw:
            continue                      # runway comes from FAA data, not OSM

        hw = t.get('highway')
        if hw:
            if t.get('tunnel') in ('yes', 'building_passage'):
                continue
            cls = ('link' if hw.endswith('_link') else 'residential' if hw == 'unclassified' else hw)
            if cls not in ROAD_CLASSES:
                continue
            if cls == 'service' and dist > SERVICE_M:
                continue
            flags = 1 if t.get('bridge') not in (None, 'no') else 0
            ref = (t.get('ref') or '').split(';')[0]
            if ref and cls in ('motorway', 'trunk', 'primary', 'secondary'):
                # label each numbered road once, at its vertex nearest 1.7 km out
                for x, y in pts:
                    if abs(x) < HALF * 0.9 and abs(y) < HALF * 0.9:
                        score = abs(math.hypot(x, y) - 1700)
                        if ref not in road_refs or score < road_refs[ref][0]:
                            road_refs[ref] = (score, round(x), round(y))
            roads.append([ROAD_CLASSES.index(cls), flags, enc(dp_any(pts, 0.6))])
            continue

        if t.get('man_made') == 'pier':
            piers.append([1 if closed else 0, enc(dp_any(pts, 0.4))])
            continue

        if closed:
            cls = None
            nat, lu, le = t.get('natural'), t.get('landuse'), t.get('leisure')
            if nat == 'water':
                cls = None if t.get('water') == 'pool' else 'water'
            elif nat in ('wood', 'scrub') or lu == 'forest':
                cls = 'wood'
            elif nat == 'wetland':
                cls = 'wetland'
            elif nat == 'beach':
                cls = 'sand'
            elif le == 'pitch':
                cls = 'pitch'
            elif le == 'golf_course':
                cls = 'golf'
            elif le == 'park' or lu in ('grass', 'meadow', 'recreation_ground', 'cemetery', 'village_green'):
                cls = 'grass'
            elif lu in ('farmland', 'farmyard'):
                cls = 'farmland'
            elif lu in ('commercial', 'retail', 'industrial', 'construction'):
                cls = 'paved'
            if cls:
                areas.append([AREA_CLASSES.index(cls), enc(dp_any(pts, 1.2))])

    # painter's order for the page: big soft classes first, crisp ones last
    order = ['paved', 'wood', 'farmland', 'golf', 'airfield', 'grass', 'wetland', 'sand', 'pitch', 'water']
    areas.sort(key=lambda a: order.index(AREA_CLASSES[a[0]]))
    roads.sort(key=lambda r: -r[0])          # minor roads painted first

    # ---- labels
    labels, seen = [], set()
    for e in places:
        t = e.get('tags', {})
        name = t.get('name')
        if not name or name in seen:
            continue
        if e['type'] == 'node':
            x, y = to_xy(e['lat'], e['lon'])
            if 'place' in t and t['place'] not in ('city', 'town', 'village', 'suburb', 'hamlet'):
                continue                  # subdivisions: too many to label
            kind = 'place' if 'place' in t else 'water'
        else:
            g = e.get('geometry') or [p for m in e.get('members', []) for p in m.get('geometry', [])]
            if not g:
                continue
            ins = [to_xy(p['lat'], p['lon']) for p in g]
            ins = [p for p in ins if abs(p[0]) <= HALF and abs(p[1]) <= HALF]
            if len(ins) < 4:
                continue
            x, y = sum(p[0] for p in ins) / len(ins), sum(p[1] for p in ins) / len(ins)
            kind = 'water'
        if abs(x) > HALF * 0.96 or abs(y) > HALF * 0.96:
            continue
        seen.add(name)
        labels.append([kind, name, round(x), round(y)])

    for ref, (_, x, y) in sorted(road_refs.items()):
        labels.append(['road', ref, x, y])

    # ---- airport
    ap = dict(AIRPORT)
    ap['ends'] = []
    for end in AIRPORT['ends']:
        x, y = to_xy(end['lat'], end['lon'])
        d = dict(end)
        d.update(x=round(x, 2), y=round(y, 2), lat=round(end['lat'], 6), lon=round(end['lon'], 6))
        ap['ends'].append(d)
    (x0, y0), (x1, y1) = [(e['x'], e['y']) for e in ap['ends']]
    ap['axis_true'] = round(math.degrees(math.atan2(x1 - x0, y1 - y0)) % 360, 2)
    ap['length_m'] = round(math.hypot(x1 - x0, y1 - y0), 1)

    scene = {
        'generated': time.strftime('%Y-%m-%dT%H:%MZ', time.gmtime()),
        'origin': list(ORIGIN), 'r_m': R_M, 'half': HALF, 'step': STEP, 'n': N, 'q': Q,
        'elev': base64.b64encode(struct.pack('<%dh' % (N * N), *[round(v * 10) for v in elev])).decode(),
        'canopy': base64.b64encode(bytes(canopy)).decode(),
        'road_classes': ROAD_CLASSES, 'area_classes': AREA_CLASSES,
        'roads': roads, 'areas': areas, 'bnear': bnear, 'bfar': bfar,
        'taxiways': taxiways, 'apron': apron, 'holds': holds, 'piers': piers,
        'masts': masts, 'labels': labels, 'airport': ap,
    }
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(scene, separators=(',', ':')), encoding='utf-8')
    print('wrote %s  %.0f KB' % (OUT, OUT.stat().st_size / 1024), file=sys.stderr)
    print('  roads %d  areas %d  buildings near %d far %d  taxiways %d  piers %d  masts %d  labels %d'
          % (len(roads), len(areas), len(bnear), len(bfar) // 6, len(taxiways), len(piers),
             len(masts), len(labels)), file=sys.stderr)
    print('  runway axis %.2f true, %.1f m between FAA ends' % (ap['axis_true'], ap['length_m']),
          file=sys.stderr)


if __name__ == '__main__':
    main()
