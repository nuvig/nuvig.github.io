#!/usr/bin/env python3
"""Pattern vs Weather compile — KANP traffic per hour beside the KNAK METAR
for that hour (patternwx.html).

Reads the Pi exporter's per-day snapshots on the `traffic-data` branch
(v2/summary.json + v2/days/YYYY-MM-DD.json) and the weather archive's KNAK
day files (data/wx/fieldobs/ on main), and publishes one small tree to the
`patternwx-data` branch via .github/workflows/patternwx.yml (one
force-pushed commit, like rush-data: the tree is the state).

    python3 scripts/build_patternwx.py --out patternwx            # incremental
    python3 scripts/build_patternwx.py --out patternwx --force    # recompile all
    python3 scripts/build_patternwx.py --out x --local DIR        # DIR/days/*.json
    python3 scripts/build_patternwx.py --selftest

Stdlib only; shares fetching and day classes with build_rush.py. Source base:
PATTERNWX_SRC (default the traffic-data raw URL). --wx DIR points at the
weather archive (default data/wx beside this script).

Field contacts are kanp-ops.js's (KANPOps.analyze), ported: contiguous fixes
inside OPS_NEAR_NM on the ground or at/below OPS_LOW_FT (≤ GAP_S apart), kind
from airborne context CONTEXT_S either side (arr / dep / go-around — KANP has
no touch-and-gos, so an airborne-both-sides contact is a go-around, 2 ops by
FAA counting), runway from the mean course through the contact against
RWY_AXIS. A contact with no airborne context and no airborne fix (a parked or
taxiing transponder) is not an op. Three deliberate differences from
kanp-ops.js, each found in the archive:
  · an at-field fix must also sit within XT_NM of the runway centreline
    (extended). ADS-B altitude is pressure altitude, so on a 30.2 inHg
    morning (2026-08-29) a ~900 ft MSL downwind 0.7 nm abeam reads 600 ft
    and passed the gates as a "go-around" on the opposite runway, between
    every real lap;
  · contacts under MERGE_S apart are one (a stray fix just past 0.8 nm
    split a landing roll into two go-arounds 9 s apart);
  · the context scan stops at the neighbouring contact. kanp-ops.js looks
    past it, so a parked transponder whose next ground fix comes > GAP_S
    after the landing roll reads there as a second arrival.

Laps are build_notables.py's: a contact ≤ LAP_GAP_S after the same
aircraft's previous one, with every fix between
inside LAP_NM / LAP_FT and no stop at the field longer than LAP_STOP_S — one
closed circuit, counted in the hour of the contact that ends it — plus one
condition notables doesn't have: some fix between the two must be airborne
away from the field. A full-stop taxi-back (no touch-and-gos at KANP) shows
as an arrival and a departure minutes apart with only ground time between,
which the plain rule counted as a lap.

A day file (days/YYYY-MM-DD.json):

  date, v, gen (the snapshot's generated time), src {aircraft, points}
  h [24] per local hour (America/New_York, the day files' own cut):
      [cov, arr, dep, ga, unk, laps, ac, r12, r30]
      cov   distinct aircraft seen anywhere in the hour (fewer than COV_MIN
            = outage, left out of patternwx.json)
      ac    distinct aircraft with a field contact in the hour
      r12/r30  ops (FAA count) attributed to each runway
  done  hours the snapshot had fully covered when it was written (24 for a
        finished day)
  ac    [[reg, type], …] the aircraft its pieces point at
  p     [piece, …] (below)

Pieces — the track cut into what was flown around the field, for the map
and the per-lap measurements. A session is a run of fixes inside the
pattern area (BOX_NM, BOX_FT pressure altitude, ground included; gaps up to
SESS_GAP_S) holding at least one contact; it is cut at the fix of each
contact nearest the field:
  in    box entry → first contact (an arrival or go-around)
  lap   contact → next contact, when that contact closes a lap
  x     contact → next contact, airborne between but not a lap (longer
        than LAP_GAP_S, or a stop over LAP_STOP_S before it)
  out   last contact → box exit (a departure or go-around)
A piece: [t, kind, rwy, ck, ac, dur, dw, tpa, fin, gsf, ext, geom]
  t     the contact the piece is measured against: its first fix for
        in / lap / x (the approach), its last for out (the climb-out)
  rwy   that contact's runway · ck its kind (arr / ga / dep) · ac index
        into ac · dur s, lap / x only
  dw    downwind offset, nm left of the centreline (median over the abeam
        window, |along| ≤ ABEAM, heading for the approach end); null when
        the piece has no left downwind (straight-in, right base)
  tpa   highest pressure altitude on that downwind, ft — the page corrects
        it with the hour's altimeter
  fin   final length, nm: how far out the aircraft was aligned (|cross| ≤
        FIN_XT) before the contact · gsf median ground speed on final
        (0.2–1.0 nm out, fixes under 30 kt left out: a squat switch that
        never reports ground), kt
  ext   upwind length, nm past the field before the first turn off the
        centreline (|cross| > UP_XT), lap / x / out only
  geom  flat ints [x, y, a, dx, dy, da, …]: nm east / north of the field in
        Q_NM steps and pressure altitude in 20 ft steps (ground 0), delta
        coded after a SIMPL_NM Douglas-Peucker pass — the map's copy; the
        measurements above come from every fix
The runway frame is kanp-pattern.js's: along = nm along the extended
centreline, + on the approach side; cross = nm, + left of the landing
direction, so KANP's left traffic sits at cross > 0 on either runway.
Helicopters are left out of pieces.

patternwx.json (what the page reads):

  generated, v, tz, station, rwy {axis, names}, cov_min,
  cols  the row slots, in order:
        t    hour start, epoch s
        o    ops, FAA count (arr + dep + 2 × go-around + unclassified)
        a d g u  arrivals · departures · go-arounds · unclassified contacts
        l    pattern laps · n aircraft with a field contact
        r12 r30  ops by runway
        wd   wind °true, null when calm or VRB · ws kt · wg gust kt or null
        vis  SM · cig ceiling ft AGL (lowest BKN/OVC/VV), null = none
        tf dp  temperature / dew point °F
        wx   present-weather groups ("-RA BR"), "" none
        sun  sun elevation at mid-hour, degrees
        mt   the METAR's time, epoch s
        alt  altimeter, hundredths of inHg
  rows [[…], …]   every covered hour that has a METAR, oldest first
  days {date: wk|sat|sun|hol}
  skip {outage, nometar, partial}   hours left out, and why

tracks.json (the map): generated, v, ref [lat, lon] (the field point x / y
are measured from), r_nm (earth radius the offsets use), q (Q_NM), aq (20
ft), cols (piece slots), ac [[reg, type], …], p [piece, …] oldest first, ac
re-indexed; only pieces in hours patternwx.json kept.

The METAR for an hour is the newest KNAK report at or before half past
(the :54 routine of the hour before, or a SPECI inside the first half),
no older than MT_MAX_AGE_S.
"""
import argparse
import datetime as dt
import json
import math
import os
import re
import sys
import urllib.error

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import build_rush as BR  # noqa: E402
from build_notables import HELI_TYPES  # noqa: E402

SRC = os.environ.get(
    "PATTERNWX_SRC", "https://raw.githubusercontent.com/nuvig/nuvig.github.io/traffic-data/v2")
WX_DIR = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "data", "wx")
VERSION = 2
KANP_LAT, KANP_LON = BR.KANP_LAT, BR.KANP_LON
STATION = "KNAK"

# Mirrors of SITE.tracker (js/site-config.js) and kanp-ops.js.
OPS_NEAR_NM, OPS_LOW_FT = 0.8, 600
XT_NM = 0.3                  # at-field fixes must also sit this close to the centreline
MERGE_S = 60                 # contacts closer than this are one (a KANP lap takes 1–5 min)
GAP_S = 300
CONTEXT_S = 900
RWY_AXIS = 107               # landing direction on RWY 12, °true
RWY_NAMES = ("12", "30")
# Mirrors of build_notables.py's lap rule.
LAP_GAP_S = 480
LAP_NM, LAP_FT = 3.0, 1800
LAP_STOP_S = 600
COV_MIN = BR.COV_MIN
MT_MAX_AGE_S = 5400          # a METAR older than this at half past doesn't speak for the hour
# Pieces (the map and the per-lap measurements).
BOX_NM, BOX_FT = 3.0, 2500   # the pattern area a session is cut from
SESS_GAP_S = 180             # in-box fixes further apart than this end a session
SIMPL_NM = 0.004             # map geometry: Douglas-Peucker tolerance (~7 m)
Q_NM = 0.002                 # map geometry: position step (~4 m)
AQ_FT = 20                   # map geometry: altitude step
DW_MIN, DW_MAX = 0.25, 2.0   # downwind |cross| band, nm (kanp-pattern.js)
ABEAM = 0.8                  # downwind measured over |along| ≤ this
FIN_XT = 0.2                 # final: aligned while |cross| ≤ this
UP_XT = 0.25                 # upwind: ends at the first fix with |cross| over this

R_EARTH_NM = 3440.065
COS_LAT = math.cos(math.radians(KANP_LAT))


def xy(lat, lon):
    """nm east / north of the field (local tangent plane)."""
    r = math.pi / 180
    return ((lon - KANP_LON) * r * R_EARTH_NM * COS_LAT, (lat - KANP_LAT) * r * R_EARTH_NM)


# ---------------------------------------------------------------------------
# traffic
# ---------------------------------------------------------------------------
def contacts_of(pts):
    """Field contacts in one track, as kanp-ops.js analyze() finds them.
    Returns [{i0, i1, kind, rwy}] in time order."""
    P = [xy(p[1], p[2]) for p in pts]
    D = [math.hypot(*q) for q in P]
    ux, uy = math.sin(math.radians(RWY_AXIS)), math.cos(math.radians(RWY_AXIS))
    at = [(p[5] == 1 or (p[3] is not None and p[3] <= OPS_LOW_FT)) and D[i] <= OPS_NEAR_NM
          and abs(P[i][1] * ux - P[i][0] * uy) <= XT_NM
          for i, p in enumerate(pts)]
    segs = []
    for i in range(len(pts)):
        if not at[i]:
            continue
        if segs and segs[-1][1] == i - 1 and pts[i][0] - pts[segs[-1][1]][0] <= GAP_S:
            segs[-1][1] = i
        elif segs and pts[i][0] - pts[segs[-1][1]][0] < MERGE_S:
            segs[-1][1] = i                   # one stray fix outside the gates
        else:
            segs.append([i, i])

    def away(k):
        p = pts[k]
        if p[5] == 1:
            return False
        return D[k] > OPS_NEAR_NM or (p[3] is not None and p[3] > OPS_LOW_FT + 200)

    out = []
    for j, (i0, i1) in enumerate(segs):
        t0, t1 = pts[i0][0], pts[i1][0]
        lo = segs[j - 1][1] if j else -1            # context stops at the neighbouring
        hi = segs[j + 1][0] if j + 1 < len(segs) else len(pts)   # contact (see docstring)
        prev_air = next_air = False
        k = i0 - 1
        while k > lo and pts[k][0] >= t0 - CONTEXT_S:
            if away(k):
                prev_air = True
                break
            k -= 1
        k = i1 + 1
        while k < hi and pts[k][0] <= t1 + CONTEXT_S:
            if away(k):
                next_air = True
                break
            k += 1
        kind = ("ga" if prev_air and next_air else "arr" if prev_air
                else "dep" if next_air else "unk")
        if kind == "unk" and not any(pts[k][5] != 1 and pts[k][3] is not None
                                     for k in range(i0, i1 + 1)):
            continue                      # taxiing / parked transponder
        sx = sy = 0.0
        c0, c1 = max(0, i0 - 1), min(len(pts) - 1, i1 + 1)
        for k in range(c0, c1):
            dx, dy = P[k + 1][0] - P[k][0], P[k + 1][1] - P[k][1]
            if math.hypot(dx, dy) < 0.02:
                continue
            c = math.atan2(dx, dy)
            sx += math.sin(c)
            sy += math.cos(c)
        rwy = None
        if sx or sy:
            mean = math.degrees(math.atan2(sx, sy))
            rwy = RWY_NAMES[0] if math.cos(math.radians(mean - RWY_AXIS)) >= 0 else RWY_NAMES[1]
        out.append({"i0": i0, "i1": i1, "kind": kind, "rwy": rwy, "D": D})
    return out


def laps_of(pts, cons):
    """Indices into cons of contacts that close a pattern lap."""
    out = []
    for j in range(1, len(cons)):
        a, b = cons[j - 1], cons[j]
        if pts[a["i1"]][0] - pts[a["i0"]][0] > LAP_STOP_S:
            continue
        if pts[b["i0"]][0] - pts[a["i1"]][0] > LAP_GAP_S:
            continue
        D = b["D"]
        between = range(a["i1"] + 1, b["i0"])
        if not any(pts[k][5] != 1 and (D[k] > OPS_NEAR_NM or (pts[k][3] or 0) > OPS_LOW_FT + 200)
                   for k in between):
            continue                          # a taxi-back, not a circuit
        if all(D[k] <= LAP_NM and (pts[k][3] is None or pts[k][3] <= LAP_FT) for k in between):
            out.append(j)
    return out


def rframe(x, y, rwy):
    """(along, cross) in the runway frame of rwy (see the module docstring)."""
    h = math.radians(RWY_AXIS if rwy == RWY_NAMES[0] else RWY_AXIS + 180)
    ux, uy = math.sin(h), math.cos(h)
    return -(x * ux + y * uy), -x * uy + y * ux


def dp_keep(P, eps):
    """Indices Douglas-Peucker keeps at tolerance eps (nm)."""
    n = len(P)
    if n < 3:
        return list(range(n))
    keep = [False] * n
    keep[0] = keep[-1] = True
    stack = [(0, n - 1)]
    while stack:
        a, b = stack.pop()
        ax, ay = P[a]
        dx, dy = P[b][0] - ax, P[b][1] - ay
        L = math.hypot(dx, dy)
        best, bi = -1.0, -1
        for i in range(a + 1, b):
            px, py = P[i][0] - ax, P[i][1] - ay
            d = abs(dy * px - dx * py) / L if L > 1e-9 else math.hypot(px, py)
            if d > best:
                best, bi = d, i
        if best > eps:
            keep[bi] = True
            stack.append((a, bi))
            stack.append((bi, b))
    return [i for i in range(n) if keep[i]]


def _median(v):
    v = sorted(v)
    n = len(v)
    return None if not n else (v[n // 2] if n % 2 else (v[n // 2 - 1] + v[n // 2]) / 2)


def approach_metrics(pts, P, a, c):
    """Downwind offset, its peak altitude, final length and final GS for the
    approach into contact c, from fixes a.. (every fix, no thinning)."""
    rwy = c["rwy"]
    m = min(range(c["i0"], c["i1"] + 1), key=lambda k: c["D"][k])
    F = [rframe(*P[k], rwy) for k in range(a, m + 1)]
    dw, alts, span = [], [], []
    for j in range(1, len(F)):
        al, cr = F[j]
        if DW_MIN <= cr <= DW_MAX and abs(al) <= ABEAM and al > F[j - 1][0]:
            dw.append(cr)
            span.append(al)
            if pts[a + j][3] is not None and pts[a + j][3] >= 100 and pts[a + j][5] != 1:
                alts.append(pts[a + j][3])        # (a stuck encoder reads 0)
    ok = len(dw) >= 3 and max(span) - min(span) >= 0.5
    fin, gs = None, []
    j = len(F) - 1
    while j >= 0 and abs(F[j][1]) <= FIN_XT and F[j][0] >= -0.1:
        al = F[j][0]
        fin = al if fin is None else max(fin, al)
        g = pts[a + j][4]
        if 0.2 <= al <= 1.0 and g is not None and g >= 30 and pts[a + j][5] != 1:
            gs.append(g)
        j -= 1
    return {"dw": round(_median(dw), 3) if ok else None,
            "tpa": max(alts) if ok and alts else None,
            "fin": round(fin, 2) if fin is not None and fin > 0.1 else None,
            "gsf": round(_median(gs)) if len(gs) >= 3 else None}


def upwind_ext(pts, P, c, b):
    """nm past the field along the runway before the first turn off it."""
    rwy = c["rwy"]
    m = min(range(c["i0"], c["i1"] + 1), key=lambda k: c["D"][k])
    ext = None
    for k in range(m, b + 1):
        al, cr = rframe(*P[k], rwy)
        if abs(cr) > UP_XT:
            break
        ext = -al if ext is None else max(ext, -al)
    return round(ext, 2) if ext is not None and ext > 0.8 else None


def geom(pts, P, a, b):
    idx = list(range(a, b + 1))
    keep = dp_keep([P[k] for k in idx], SIMPL_NM)
    out, px, py, pa = [], 0, 0, 0
    for n, j in enumerate(keep):
        k = idx[j]
        x, y = round(P[k][0] / Q_NM), round(P[k][1] / Q_NM)
        al = 0 if pts[k][5] == 1 or pts[k][3] is None else max(0, round(pts[k][3] / AQ_FT))
        out += [x, y, al] if n == 0 else [x - px, y - py, al - pa]
        px, py, pa = x, y, al
    return out


def pieces_of(pts, cons, laps):
    """Cut one track's sessions around the field into pieces (docstring)."""
    if not cons:
        return []
    P = [xy(p[1], p[2]) for p in pts]
    D = cons[0]["D"]
    inbox = [D[i] <= BOX_NM and (p[3] is None or p[3] <= BOX_FT) for i, p in enumerate(pts)]
    sessions = []
    for i in range(len(pts)):
        if not inbox[i]:
            continue
        if sessions and pts[i][0] - pts[sessions[-1][1]][0] <= SESS_GAP_S:
            sessions[-1][1] = i
        else:
            sessions.append([i, i])
    lapset = set(laps)
    nearest = [min(range(c["i0"], c["i1"] + 1), key=lambda k: D[k]) for c in cons]
    air = [p[5] != 1 for p in pts]
    out = []
    for s0, s1 in sessions:
        js = [j for j in range(len(cons)) if s0 <= nearest[j] <= s1]
        if not js:
            continue
        j = js[0]
        c = cons[j]
        a = next((k for k in range(s0, c["i0"]) if air[k]), None)
        if c["kind"] in ("arr", "ga") and a is not None and c["rwy"]:
            out.append(("in", a, nearest[j], j, None))
        for j0, j1 in zip(js, js[1:]):
            a, b = nearest[j0], nearest[j1]
            if not any(air[k] and D[k] > OPS_NEAR_NM for k in range(a, b)):
                continue                          # taxi-back
            if cons[j1]["rwy"]:
                out.append(("lap" if j1 in lapset else "x", a, b, j1, j0))
        j = js[-1]
        c = cons[j]
        b = next((k for k in range(s1, c["i1"], -1) if air[k]), None)
        if c["kind"] in ("dep", "ga") and b is not None and c["rwy"]:
            out.append(("out", nearest[j], b, None, j))
    res = []
    for kind, a, b, je, js_ in out:
        if b - a < 2:
            continue
        rec = {"kind": kind, "a": a, "b": b}
        if je is not None:
            ce = cons[je]
            rec.update(approach_metrics(pts, P, a, ce), t=pts[ce["i0"]][0], rwy=ce["rwy"],
                       ck=ce["kind"])
        if js_ is not None:
            cs = cons[js_]
            rec["ext"] = upwind_ext(pts, P, cs, b)
            if je is None:
                rec.update(t=pts[cs["i1"]][0], rwy=cs["rwy"], ck=cs["kind"])
        rec["dur"] = pts[b][0] - pts[a][0] if kind in ("lap", "x") else None
        rec["geom"] = geom(pts, P, a, b)
        res.append(rec)
    return res


PIECE_COLS = ["t", "k", "rwy", "ck", "ac", "dur", "dw", "tpa", "fin", "gsf", "ext", "g"]


def compile_day(day):
    """Per-hour counts for one snapshot day (see the module docstring)."""
    cov = [set() for _ in range(24)]
    H = [[0] * 9 for _ in range(24)]     # cov arr dep ga unk laps ac r12 r30
    ac = [set() for _ in range(24)]
    slot = {"arr": 1, "dep": 2, "ga": 3, "unk": 4}
    acs, aci, pieces = [], {}, []
    for t in day.get("tracks", []):
        pts = t.get("points") or []
        if not pts:
            continue
        seen = set()
        for p in pts:
            seen.add(BR.local(p[0]).hour)
        for h in seen:
            cov[h].add(t["hex"])
        # only tracks that came near the field can hold a contact
        if not any(abs(p[1] - KANP_LAT) < 0.02 and abs(p[2] - KANP_LON) < 0.026 for p in pts):
            continue
        cons = contacts_of(pts)
        if not cons:
            continue
        for c in cons:
            h = BR.local(pts[c["i0"]][0]).hour
            H[h][slot[c["kind"]]] += 1
            ac[h].add(t["hex"])
            w = 2 if c["kind"] == "ga" else 1
            if c["rwy"] == RWY_NAMES[0]:
                H[h][7] += w
            elif c["rwy"] == RWY_NAMES[1]:
                H[h][8] += w
        laps = laps_of(pts, cons)
        for j in laps:
            H[BR.local(pts[cons[j]["i0"]][0]).hour][5] += 1
        ty = (t.get("type") or "").strip()
        if ty in HELI_TYPES:
            continue
        key = ((t.get("reg") or t["hex"]).strip(), ty)
        for pc in pieces_of(pts, cons, laps):
            if key not in aci:
                aci[key] = len(acs)
                acs.append(list(key))
            pieces.append([pc["t"], pc["kind"], pc["rwy"], pc["ck"], aci[key], pc["dur"], pc.get("dw"),
                           pc.get("tpa"), pc.get("fin"), pc.get("gsf"), pc.get("ext"), pc["geom"]])
    for h in range(24):
        H[h][0] = len(cov[h])
        H[h][6] = len(ac[h])
    gen = day.get("generated")
    done = 24
    if gen:
        g = BR.local(gen)
        if g.date().isoformat() == day.get("date"):
            done = g.hour                  # hours before the one in progress
    pieces.sort(key=lambda r: r[0])
    return {"date": day.get("date"), "gen": gen, "h": H, "done": done, "ac": acs, "p": pieces}


# ---------------------------------------------------------------------------
# METARs
# ---------------------------------------------------------------------------
WX_RE = re.compile(r"^(\+|-|VC)?(MI|PR|BC|DR|BL|SH|TS|FZ)?"
                   r"((DZ|RA|SN|SG|IC|PL|GR|GS|UP|BR|FG|FU|VA|DU|SA|HZ|PY|PO|SQ|FC|SS|DS)+)?$")
WIND_RE = re.compile(r"^(\d{3}|VRB)(\d{2,3})(?:G(\d{2,3}))?KT$")
SKY_RE = re.compile(r"^(FEW|SCT|BKN|OVC|VV)(\d{3})")
TEMP_RE = re.compile(r"^(M?\d{2})/(M?\d{2})?$")
TGRP_RE = re.compile(r"\bT([01])(\d{3})([01])(\d{3})\b")


def _c2f(c):
    return None if c is None else round(c * 9 / 5 + 32)


def parse_metar(raw):
    """Decode the parts the page uses. Winds are °true, as METARs report."""
    body, _, rmk = raw.partition(" RMK ")
    toks = body.split()
    out = {"wd": None, "ws": None, "wg": None, "vis": None, "cig": None,
           "tf": None, "dp": None, "wx": "", "alt": None}
    wx, sky_seen = [], False
    i = 0
    while i < len(toks):
        tok = toks[i]
        m = WIND_RE.match(tok)
        if m and out["ws"] is None:
            sp = int(m.group(2))
            out["ws"] = sp
            out["wd"] = None if (m.group(1) == "VRB" or sp == 0) else int(m.group(1)) % 360 or 360
            out["wg"] = int(m.group(3)) if m.group(3) else None
            i += 1
            continue
        if tok.endswith("SM") and out["vis"] is None:
            v = tok[:-2].lstrip("PM")
            whole = 0.0
            if i > 0 and toks[i - 1].isdigit() and "/" in v:
                whole = float(toks[i - 1])
            try:
                if "/" in v:
                    n, d = v.split("/")
                    out["vis"] = round(whole + float(n) / float(d), 2)
                else:
                    out["vis"] = float(v)
            except (ValueError, ZeroDivisionError):
                pass
            i += 1
            continue
        m = SKY_RE.match(tok)
        if m:
            sky_seen = True
            if m.group(1) in ("BKN", "OVC", "VV") and out["cig"] is None:
                out["cig"] = int(m.group(2)) * 100
            i += 1
            continue
        if tok in ("CLR", "SKC", "NCD", "NSC"):
            sky_seen = True
            i += 1
            continue
        if len(tok) == 5 and tok[0] == "A" and tok[1:].isdigit() and sky_seen:
            out["alt"] = int(tok[1:])
            i += 1
            continue
        m = TEMP_RE.match(tok)
        if m and sky_seen:
            def c(s):
                return None if not s else (-int(s[1:]) if s[0] == "M" else int(s))
            out["tf"], out["dp"] = _c2f(c(m.group(1))), _c2f(c(m.group(2)))
            i += 1
            continue
        if not sky_seen and out["ws"] is not None and len(tok) >= 2 and WX_RE.match(tok) \
                and tok not in ("+", "-", "VC") and not tok.isdigit():
            wx.append(tok)
        i += 1
    m = TGRP_RE.search(rmk)
    if m:
        t = int(m.group(2)) / 10 * (-1 if m.group(1) == "1" else 1)
        d = int(m.group(4)) / 10 * (-1 if m.group(3) == "1" else 1)
        out["tf"], out["dp"] = _c2f(t), _c2f(d)
    out["wx"] = " ".join(wx)
    return out


def load_metars(wx_dir, dates):
    """[(t, raw)] for the KNAK day files around the given dates."""
    want = set()
    for d in dates:
        day = dt.date.fromisoformat(d)
        for k in (-1, 0, 1):
            want.add((day + dt.timedelta(days=k)).isoformat())
    out = []
    base = os.path.join(wx_dir, "fieldobs")
    for d in sorted(want):
        p = os.path.join(base, f"{d}.json")
        if not os.path.exists(p):
            continue
        try:
            with open(p) as f:
                doc = json.load(f)
        except (OSError, ValueError):
            continue
        for m in doc.get("metars") or []:
            if isinstance(m, list) and len(m) >= 2 and m[1]:
                out.append((int(m[0]), m[1]))
    out.sort()
    dedup = []
    for m in out:
        if not dedup or dedup[-1][0] != m[0]:
            dedup.append(m)
    return dedup


# ---------------------------------------------------------------------------
# sun
# ---------------------------------------------------------------------------
def sun_elev(ts, lat=KANP_LAT, lon=KANP_LON):
    """Solar elevation, degrees (NOAA low-precision formulae, ±0.5°)."""
    d = ts / 86400.0 + 2440587.5 - 2451545.0
    g = math.radians((357.529 + 0.98560028 * d) % 360)
    q = (280.459 + 0.98564736 * d) % 360
    L = math.radians((q + 1.915 * math.sin(g) + 0.020 * math.sin(2 * g)) % 360)
    e = math.radians(23.439 - 0.00000036 * d)
    ra = math.atan2(math.cos(e) * math.sin(L), math.cos(L))
    dec = math.asin(math.sin(e) * math.sin(L))
    gmst = (18.697374558 + 24.06570982441908 * d) % 24
    ha = math.radians((gmst * 15 + lon) % 360) - ra
    la = math.radians(lat)
    s = math.sin(la) * math.sin(dec) + math.cos(la) * math.cos(dec) * math.cos(ha)
    return math.degrees(math.asin(max(-1.0, min(1.0, s))))


# ---------------------------------------------------------------------------
# aggregate
# ---------------------------------------------------------------------------
COLS = ["t", "o", "a", "d", "g", "u", "l", "n", "r12", "r30",
        "wd", "ws", "wg", "vis", "cig", "tf", "dp", "wx", "sun", "mt", "alt"]


def hour_start(date, h):
    """Epoch of local hour h on date — None for the hour a DST change skips."""
    d = dt.date.fromisoformat(date)
    loc = dt.datetime(d.year, d.month, d.day, h, tzinfo=BR.TZ)
    back = BR.local(int(loc.timestamp()))
    if back.hour != h:
        return None
    return int(loc.timestamp())


def aggregate(days, metars):
    import bisect
    times = [m[0] for m in metars]
    decoded = {}
    rows, skip = [], {"outage": 0, "nometar": 0, "partial": 0}
    classes = {}
    for rec in sorted(days, key=lambda r: r["date"]):
        date = rec["date"]
        classes[date] = BR.day_class(date)
        done = rec.get("done", 24)
        for h in range(24):
            t = hour_start(date, h)
            if t is None:
                continue
            if h >= done:
                skip["partial"] += 1
                continue
            c = rec["h"][h]
            if c[0] < COV_MIN:
                skip["outage"] += 1
                continue
            k = bisect.bisect_right(times, t + 1800) - 1
            if k < 0 or t + 1800 - times[k] > MT_MAX_AGE_S:
                skip["nometar"] += 1
                continue
            mt, raw = metars[k]
            w = decoded.get(mt)
            if w is None:
                w = decoded[mt] = parse_metar(raw)
            if w["ws"] is None:
                skip["nometar"] += 1
                continue
            arr, dep, ga, unk, laps, nac, r12, r30 = c[1:9]
            rows.append([t, arr + dep + 2 * ga + unk, arr, dep, ga, unk, laps, nac, r12, r30,
                         w["wd"], w["ws"], w["wg"], w["vis"], w["cig"], w["tf"], w["dp"],
                         w["wx"], round(sun_elev(t + 1800)), mt, w["alt"]])
    return {
        "generated": int(dt.datetime.now(dt.timezone.utc).timestamp()),
        "v": VERSION,
        "tz": str(BR.TZ),
        "station": STATION,
        "rwy": {"axis": RWY_AXIS, "names": list(RWY_NAMES)},
        "cov_min": COV_MIN,
        "cols": COLS,
        "rows": rows,
        "days": classes,
        "skip": skip,
    }


# ---------------------------------------------------------------------------
# run
# ---------------------------------------------------------------------------
def run(out, src, wx_dir, force=False, limit=None):
    days_dir = os.path.join(out, "days")
    os.makedirs(days_dir, exist_ok=True)
    summary = src.summary()
    today = dt.datetime.now(BR.TZ).date()
    hot = {today.isoformat(), (today - dt.timedelta(days=1)).isoformat()}
    listed = [d for d in summary.get("days", []) if d.get("date")]
    todo = []
    for entry in listed:
        date = entry["date"]
        path = os.path.join(days_dir, f"{date}.json")
        have = None
        if os.path.exists(path) and not force:
            try:
                with open(path) as f:
                    have = json.load(f)
            except (OSError, ValueError):
                have = None
        need = have is None or date in hot or have.get("v") != VERSION or have.get("done", 24) < 24
        if have is not None and not need and "aircraft" in entry:
            s = have.get("src") or {}
            need = (s.get("aircraft") != entry.get("aircraft")
                    or s.get("points") != entry.get("points"))
        if need:
            todo.append((date, entry))
    if limit:
        todo = todo[-limit:]
    BR.log(f"{len(listed)} days listed, {len(todo)} to compile")
    for date, entry in todo:
        try:
            day = src.day(date)
            rec = compile_day(day)
            del day
            rec["v"] = VERSION
            rec["src"] = {"aircraft": entry.get("aircraft"), "points": entry.get("points")}
            BR.write_json(os.path.join(days_dir, f"{date}.json"), rec)
            ops = sum(r[1] + r[2] + 2 * r[3] + r[4] for r in rec["h"])
            laps = sum(r[5] for r in rec["h"])
            BR.log(f"  {date}: {ops} ops · {laps} laps")
        except (urllib.error.HTTPError, urllib.error.URLError, BR.http.client.HTTPException,
                OSError, ValueError, KeyError) as e:
            BR.log(f"  {date}: failed — {e}")
    compiled = []
    for fname in sorted(os.listdir(days_dir)):
        if fname.endswith(".json"):
            try:
                with open(os.path.join(days_dir, fname)) as f:
                    compiled.append(json.load(f))
            except (OSError, ValueError):
                continue
    if not compiled:
        BR.log("nothing compiled")
        return 1
    metars = load_metars(wx_dir, [r["date"] for r in compiled])
    agg = aggregate(compiled, metars)
    BR.write_json(os.path.join(out, "patternwx.json"), agg)
    BR.log(f"patternwx.json: {len(compiled)} days, {len(agg['rows'])} hours, "
           f"{len(metars)} METARs, skipped {agg['skip']}")
    trk = tracks_file(compiled, agg)
    BR.write_json(os.path.join(out, "tracks.json"), trk)
    BR.log(f"tracks.json: {len(trk['p'])} pieces, {len(trk['ac'])} aircraft")
    return 0


def tracks_file(compiled, agg):
    """Every day's pieces in the hours patternwx.json kept, one aircraft table."""
    keep = {r[0] for r in agg["rows"]}
    acs, aci, out = [], {}, []
    for rec in sorted(compiled, key=lambda r: r["date"]):
        if rec.get("v") != VERSION:
            continue
        table = rec.get("ac") or []
        for pc in rec.get("p") or []:
            if pc[0] - pc[0] % 3600 not in keep:    # the zone's offsets are whole hours
                continue
            key = tuple(table[pc[4]])
            if key not in aci:
                aci[key] = len(acs)
                acs.append(list(key))
            out.append(pc[:4] + [aci[key]] + pc[5:])
    out.sort(key=lambda r: r[0])
    return {"generated": agg["generated"], "v": VERSION, "ref": [KANP_LAT, KANP_LON],
            "r_nm": R_EARTH_NM, "q": Q_NM, "aq": AQ_FT,
            "cols": PIECE_COLS, "ac": acs, "p": out}


# ---------------------------------------------------------------------------
# selftest
# ---------------------------------------------------------------------------
def selftest():
    # METAR decoding
    m = parse_metar("KNAK 190554Z AUTO 30007KT 10SM OVC065 05/M02 A3007 RMK AO2 SLP186 "
                    "T00501022 10078 20050 58003 $")
    assert m["wd"] == 300 and m["ws"] == 7 and m["wg"] is None and m["vis"] == 10, m
    assert m["cig"] == 6500 and m["tf"] == 41 and m["dp"] == 28 and m["wx"] == "", m
    assert m["alt"] == 3007, m
    m = parse_metar("KNAK 011954Z 29018G27KT 1 1/2SM -TSRA BR FEW008 BKN015 OVC030 "
                    "22/21 A2992 RMK AO2")
    assert m["wd"] == 290 and m["ws"] == 18 and m["wg"] == 27 and m["vis"] == 1.5, m
    assert m["cig"] == 1500 and m["wx"] == "-TSRA BR" and m["tf"] == 72, m
    assert m["alt"] == 2992, m
    m = parse_metar("KNAK 011954Z 00000KT M1/4SM FG VV002 M01/M01 A3001")
    assert m["wd"] is None and m["ws"] == 0 and m["vis"] == 0.25 and m["cig"] == 200, m
    assert m["wx"] == "FG" and m["tf"] == 30, m
    m = parse_metar("KNAK 011954Z VRB04KT P6SM CLR 10/M05 A3001")
    assert m["wd"] is None and m["ws"] == 4 and m["vis"] == 6 and m["cig"] is None, m

    # ops / laps: a C172 on a 3-lap session on RWY 30 (landing direction
    # 287° true), then a full stop; and a parked transponder
    t0 = int(dt.datetime(2026, 9, 29, 10, 50, tzinfo=BR.TZ).timestamp())
    r = math.radians(287)
    ux, uy = math.sin(r), math.cos(r)

    def at(x_nm, y_nm):
        return (round(KANP_LAT + y_nm / 60, 6), round(KANP_LON + x_nm / (60 * COS_LAT), 6))

    pts, t = [], t0
    for k, f in enumerate((3.4, 2.5, 1.8, 1.2)):    # straight-in, 3.4 nm out
        lat, lon = at(-ux * f, -uy * f)
        pts.append([t + 15 * k, lat, lon, 1700 - 250 * k, 90, 0])
    t += 60
    for lap in range(4):
        # final: 1 nm → threshold, descending
        for k in range(6):
            f = 1 - k / 5
            lat, lon = at(-ux * f * 0.6, -uy * f * 0.6)
            pts.append([t, lat, lon, 500 - 80 * k, 65, 0])
            t += 8
        # roll along the runway
        for k in range(3):
            lat, lon = at(ux * 0.1 * k, uy * 0.1 * k)
            pts.append([t, lat, lon, None if lap == 3 else 100, 55, 1 if lap == 3 else 0])
            t += 6
        if lap == 3:
            break
        # upwind / crosswind / downwind / base inside 1.5 nm, ~1,000 ft —
        # on the second lap the downwind reads 550 ft (pressure altitude on
        # a high-pressure day) 0.7 nm abeam: not a contact (XT_NM)
        for k in range(12):
            a = 2 * math.pi * (k + 1) / 13
            x = ux * math.cos(a) * 1.2 - uy * math.sin(a) * 0.7
            y = uy * math.cos(a) * 1.2 + ux * math.sin(a) * 0.7
            lat, lon = at(x, y)
            pts.append([t, lat, lon, 550 if lap == 1 else 1000, 80, 0])
            t += 25
    lat, lon = at(0.2, 0.0)
    pts.append([t + 300, lat, lon, None, 0, 1])    # parked
    # taxi back and depart RWY 30: an op, not a lap (nothing airborne between)
    t += 420
    for k in range(4):
        lat, lon = at(-ux * 0.3 + ux * 0.15 * k, -uy * 0.3 + uy * 0.15 * k)
        pts.append([t, lat, lon, None, 10 + 15 * k, 1])
        t += 8
    for k in range(1, 6):
        lat, lon = at(ux * 0.3 * k, uy * 0.3 * k)
        pts.append([t, lat, lon, 150 * k, 75, 0])
        t += 15
    parked = [[t0 + k * 600, KANP_LAT, KANP_LON + 0.001, None, 0, 1] for k in range(5)]
    day = {"date": "2026-09-29", "generated": t0 + 86400,
           "tracks": [{"hex": "a00001", "points": pts},
                      {"hex": "a00002", "points": parked},
                      {"hex": "a00003", "points": [[t0, 39.5, -76.0, 5000, 200, 0]]}]}
    rec = compile_day(day)
    hrs = rec["h"]
    tot = [sum(r[k] for r in hrs) for k in range(9)]
    # 3 go-arounds, an arrival, a taxi-back departure; 3 laps; all on RWY 30
    assert tot[1] == 1 and tot[3] == 3 and tot[2] == 1 and tot[4] == 0, tot
    assert tot[5] == 3, tot
    assert tot[8] == 8 and tot[7] == 0, tot
    assert hrs[10][0] == 3 and hrs[10][6] == 1, hrs[10]
    # pieces: the straight-in, three circuits, the climb-out after the
    # taxi-back; the taxi-back itself and the parked transponder are none
    P = rec["p"]
    C = {c: i for i, c in enumerate(PIECE_COLS)}
    assert [r[C["k"]] for r in P] == ["in", "lap", "lap", "lap", "out"], P
    assert [r[C["ck"]] for r in P] == ["ga", "ga", "ga", "arr", "dep"], P
    assert all(r[C["rwy"]] == "30" for r in P) and rec["ac"] == [["a00001", ""]], rec["ac"]
    pin, laps, pout = P[0], P[1:4], P[4]
    assert pin[C["dw"]] is None and pin[C["fin"]] == 2.5 and pin[C["gsf"]] == 65, pin[:10]
    for r in laps:
        assert r[C["dur"]] == 366 and r[C["fin"]] == 0.6 and r[C["gsf"]] == 65, r[:10]
        assert 0.6 <= r[C["dw"]] <= 0.7 and r[C["ext"]] is None, r[:10]
    assert [r[C["tpa"]] for r in laps] == [1000, 550, 1000], laps
    assert pout[C["ext"]] == 1.5 and pout[C["dur"]] is None, pout[:10]
    # geometry decodes back to the fixes it was cut between
    g = laps[0][C["g"]]
    x = sum(g[0::3]) * Q_NM
    y = sum(g[1::3]) * Q_NM
    assert math.hypot(x - 0, y - 0) < 0.01 and g[2] == 5, (x, y, g[:3])
    # a helicopter flies the same circuits: counted, but no pieces
    heli = compile_day({"date": "2026-09-29", "generated": t0 + 86400,
                        "tracks": [{"hex": "a00004", "type": "R44", "points": pts}]})
    assert sum(r[3] for r in heli["h"]) == 3 and heli["p"] == [] and heli["ac"] == [], heli["p"]

    # aggregate: METAR join at half past, outage and partial hours left out
    metars = [(t0 - 3600 * 2 + 240, "KNAK 291254Z 30005KT 10SM BKN030 17/09 A3001"),
              (t0 - 3600 + 240, "KNAK 291354Z 29012G20KT 10SM BKN030 18/09 A3001"),
              (t0 + 240, "KNAK 291454Z 28010KT 10SM SCT040 19/09 A3001")]
    rec["v"] = VERSION
    agg = aggregate([rec], metars)
    rows = {BR.local(r[0]).hour: r for r in agg["rows"]}
    # 10 local: three aircraft seen, the 09:54 report; 09 has one aircraft
    # (outage), 11 two; the rest of the day nothing
    assert set(rows) == {10}, sorted(rows)
    assert rows[10][COLS.index("ws")] == 12 and rows[10][COLS.index("wg")] == 20, rows[10]
    # laps run ~6 min, so contacts at 10:51 and 10:57 fall in hour 10, the
    # rest of the session after 11:00
    assert rows[10][COLS.index("o")] == 4 and rows[10][COLS.index("g")] == 2, rows[10]
    assert rows[10][COLS.index("l")] == 1 and rows[10][COLS.index("r30")] == 4, rows[10]
    assert agg["days"]["2026-09-29"] == "wk"
    assert -90 <= rows[10][COLS.index("sun")] <= 90
    # sun: local noon at the field near the equinox ~ 51°
    noon = int(dt.datetime(2026, 9, 22, 16, 55, tzinfo=dt.timezone.utc).timestamp())
    assert 48 <= sun_elev(noon) <= 53, sun_elev(noon)
    BR.log("selftest ok")
    return 0


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--out", help="patternwx-data tree to update")
    ap.add_argument("--local", help="read day files from DIR/days instead of the branch")
    ap.add_argument("--wx", default=WX_DIR, help="weather archive (data/wx)")
    ap.add_argument("--force", action="store_true", help="recompile every listed day")
    ap.add_argument("--limit", type=int, help="compile at most the newest N due days")
    ap.add_argument("--selftest", action="store_true")
    args = ap.parse_args()
    if args.selftest:
        return selftest()
    if not args.out:
        ap.error("--out is required")
    return run(args.out, BR.Source(base=SRC, local=args.local), args.wx,
               force=args.force, limit=args.limit)


if __name__ == "__main__":
    sys.exit(main())
