// field3d.js — KANP in 3D (field3d.html). The app: camera, the traffic
// pattern, flown tracks, the little aeroplane, labels, HUD, render loop.
// Geometry comes from field3d-scene.js, GL plumbing from field3d-gl.js.
//
// World frame: x east, y north, z up, metres about SITE.tracker's field
// point; z is MSL. Every heading and wind direction is °true.
//
// What is data and what is drawn-to-suit:
//  · terrain, water, canopy, roads, buildings, taxiways — scene.json
//    (scripts/build_field3d.py: OSM, USGS 3DEP, NLCD).
//  · runway ends, displaced thresholds, PAPI side, obstructions — FAA NASR.
//  · the pattern's downwind offset, final length and upwind length — medians
//    of the laps in patternwx's tracks.json for that runway (fallbacks below
//    when it can't be read). Left traffic and the PAPI angle come from SITE.
//  · TPA_FT, the climb gradient, turn radius, leg speeds and the PAPI /
//    aim-point position are nominal — constants right here.

(function () {
  'use strict';

  const G = window.F3DGL, M = G.M, SC = window.F3DScene;
  const $ = (id) => document.getElementById(id);
  const FT = 0.3048, NM = 1852, KT = 0.514444, D2R = Math.PI / 180, TAU = Math.PI * 2;
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const lerp = (a, b, t) => a + (b - a) * t;
  const smooth = (t) => { t = clamp(t, 0, 1); return t * t * (3 - 2 * t); };
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const norm = (a) => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
  const fmt = (n) => Math.round(n).toLocaleString('en-US');

  const RWY = SITE.tracker.runway;
  const TPA_FT = 1000;                 // MSL
  const CLIMB = 500 * FT / NM;         // 500 ft per nm
  const TURN_R = 330;                  // m
  const TOUCH_M = 60;                  // touchdown this far past the threshold
  const PAPI_TAN = Math.tan(RWY.papiDeg * D2R);
  const DIMS_DEFAULT = { dw: 0.7, fin: 0.85, ext: 1.25, n: 0 };   // nm
  const SPEED = { roll: 65, upwind: 75, crosswind: 80, downwind: 90, base: 75, final: 65 };  // kt
  const TRACK_COL = { '12': [74, 158, 255], '30': [255, 158, 64] };   // patternwx's runway colours
  const WX_BASE = SITE.tracker.patternwxBase;

  // fewer trees, smaller textures and shadow map on phones; ?lite=0 / ?lite=1 overrides
  const qLite = new URLSearchParams(location.search).get('lite');
  const LITE = qLite != null ? qLite === '1'
    : matchMedia('(pointer: coarse)').matches || Math.min(screen.width, screen.height) < 700;
  const SUN = norm([-0.54, -0.54, 0.64]);
  const FOG = [0.72, 0.80, 0.88], ZENITH = [0.25, 0.47, 0.80];
  const NEAR_HALF = 700;

  const status = (t) => { $('status').textContent = t; };
  const canvas = $('scene');
  const gl = canvas.getContext('webgl2', { antialias: true, alpha: false, powerPreference: 'high-performance' });
  if (!gl) { status('needs WebGL2'); return; }

  // ------------------------------------------------------------- UI state
  const UI_KEY = 'field3d_ui';
  const ui = { rwy: null, view: 'orbit', pattern: true, trees: true, bldg: true, labels: true,
               laps: true, arr: false, dep: false, speed: 4 };
  try {
    const s = JSON.parse(localStorage.getItem(UI_KEY));
    if (s) for (const k in ui) if (k !== 'view' && typeof s[k] === typeof ui[k]) ui[k] = s[k];
    if (s && RWY.names.includes(s.rwy)) ui.rwy = s.rwy;
  } catch (e) { /* first visit */ }
  const save = () => { try { localStorage.setItem(UI_KEY, JSON.stringify(ui)); } catch (e) { /* private mode */ } };
  let rwyName = ui.rwy || RWY.names[1];

  // ---------------------------------------------------------------- state
  let T = null;                        // prepared scene (F3DScene.prepare)
  const P = {};                        // programs
  const R = {};                        // GL resources
  const dims = {};                     // per runway: { dw, fin, ext, n }
  let pattern = null;                  // current runway's path
  let flown = null;                    // { groups: {lap12: {vao, count, pieces}, …} }
  let metar = null;
  const labels = [];
  const ac = { s: 0, v: 0, bank: 0, wait: 0, pos: [0, 0, 0], f: [1, 0, 0], left: [0, 1, 0], up: [0, 0, 1], leg: '', hdg: 0 };
  const cam = { tx: 0, ty: 0, tz: 10, yaw: 0.35, pitch: 0.5, dist: 3600, fov: 45 * D2R,
                offYaw: 0, offPitch: 0.2, offDist: 70, lookYaw: 0, lookPitch: 0, fly: null };
  let view = { eye: [0, 0, 1], at: [0, 0, 0], up: [0, 0, 1], vp: M.ident(), yaw: 0 };

  // ------------------------------------------------------------ the pattern
  function buildPattern(name) {
    const e = T.ends[name], d = dims[name] || DIMS_DEFAULT, u = e.u, l = e.l;
    const o = -(e.app[0] * u[0] + e.app[1] * u[1]);      // field point, metres along from the approach end
    const O = [e.app[0] + u[0] * o, e.app[1] + u[1] * o];
    const W = (a, c) => [O[0] + u[0] * a + l[0] * c, O[1] + u[1] * a + l[1] * c];
    const aStart = -o, aThr = aStart + e.disp, aFar = aStart + T.rw.len;
    const aX = d.ext * NM, cD = d.dw * NM, aB = -d.fin * NM, Rt = Math.min(TURN_R, cD * 0.45);
    const corners = [[aStart, 0], [aX, 0], [aX, cD], [aB, cD], [aB, 0], [aFar, 0]];
    const legName = ['upwind', 'crosswind', 'downwind', 'base', 'final'];
    const pts = [];
    const add = (a, c, leg, turn) => {
      const w = W(a, c), last = pts[pts.length - 1];
      const s = last ? last.s + Math.hypot(w[0] - last.x, w[1] - last.y) : 0;
      if (last && s - last.s < 0.01) return;
      pts.push({ x: w[0], y: w[1], z: 0, s, a, c, leg, turn });
    };
    for (let i = 0; i < 5; i++) {
      const A = corners[i], B = corners[i + 1];
      const L = Math.hypot(B[0] - A[0], B[1] - A[1]), dx = (B[0] - A[0]) / L, dy = (B[1] - A[1]) / L;
      const t0 = i ? Rt : 0, t1 = i < 4 ? L - Rt : L;
      const stops = [];
      for (let t = t0; t < t1; t += 40) stops.push(t);
      stops.push(t1);
      if (i === 0) stops.push(300);                              // liftoff
      if (i === 2) stops.push(Math.abs(aThr - A[0]));            // abeam the threshold
      if (i === 4) stops.push(aThr + TOUCH_M - A[0]);            // touchdown
      stops.sort((p, q) => p - q);
      for (const t of stops) if (t >= t0 && t <= t1) add(A[0] + dx * t, A[1] + dy * t, legName[i], false);
      if (i < 4) {                                               // the turn onto the next leg
        const C = corners[i + 2], M2 = Math.hypot(C[0] - B[0], C[1] - B[1]);
        const ex = (C[0] - B[0]) / M2, ey = (C[1] - B[1]) / M2;
        const cx = B[0] - dx * Rt + ex * Rt, cy = B[1] - dy * Rt + ey * Rt;
        for (let k = 1; k < 12; k++) {
          const ph = k / 12 * Math.PI / 2, co = Math.cos(ph), si = Math.sin(ph);
          add(cx - ex * Rt * co + dx * Rt * si, cy - ey * Rt * co + dy * Rt * si, legName[k < 6 ? i : i + 1], true);
        }
      }
    }
    // altitude along the path
    const zG = (p) => T.rw.z(p.x, p.y) + 0.1;
    const sLift = 300;
    const iAbeam = pts.findIndex((p) => p.leg === 'downwind' && !p.turn && p.a <= aThr + 0.5);
    const iFinal = pts.findIndex((p) => p.leg === 'final' && !p.turn);
    const iTd = pts.findIndex((p, k) => k >= iFinal && p.a >= aThr + TOUCH_M - 0.5);
    const sAbeam = pts[iAbeam].s, sFinal = pts[iFinal].s, sTd = pts[iTd].s;
    const zTpa = TPA_FT * FT, zFin = e.zThr + PAPI_TAN * (sTd - sFinal);
    const zTop = Math.min(zTpa, T.rw.za + (sAbeam - sLift) * CLIMB);
    for (const p of pts) {
      if (p.s <= sLift) { p.z = zG(p); p.leg = 'takeoff roll'; }
      else if (p.s <= sAbeam) p.z = Math.min(zTpa, zG(pts[0]) + (p.s - sLift) * CLIMB);
      else if (p.s <= sFinal) p.z = lerp(zTop, zFin, (p.s - sAbeam) / (sFinal - sAbeam));
      else if (p.s <= sTd) p.z = e.zThr + 0.1 + PAPI_TAN * (sTd - p.s);
      else { p.z = zG(p); p.leg = 'rollout'; }
    }
    // the 45 to midfield downwind, and the PAPI path
    const entry = [], glide = [];
    for (let t = 1; t >= 0; t -= 0.02) {
      const w = W(t * NM * Math.SQRT1_2, cD + t * NM * Math.SQRT1_2);
      entry.push([w[0], w[1], zTpa]);
    }
    for (let dd = 0; dd <= 1.3 * NM; dd += 50) {
      glide.push([e.aim[0] - u[0] * dd, e.aim[1] - u[1] * dd, e.aim[2] + dd * PAPI_TAN]);
    }
    // where each leg's label sits
    const mids = {};
    for (const nm of ['upwind', 'crosswind', 'downwind', 'base', 'final']) {
      const idx = [];
      pts.forEach((p, k) => {
        if (p.leg === nm && !p.turn && !(nm === 'upwind' && p.a < aFar) && !(nm === 'final' && p.a > aThr)) idx.push(k);
      });
      if (idx.length) mids[nm] = pts[idx[idx.length >> 1]];
    }
    return { name, e, pts, entry, glide, mids, len: pts[pts.length - 1].s, d, zTpa, sTd,
             entryMid: entry[Math.round(entry.length * 0.45)] };
  }

  function samplePath(s) {
    const p = pattern.pts;
    let lo = 0, hi = p.length - 1;
    s = clamp(s, 0, pattern.len);
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (p[m].s <= s) lo = m; else hi = m; }
    const a = p[lo], b = p[hi], t = (s - a.s) / Math.max(b.s - a.s, 1e-6);
    return { x: lerp(a.x, b.x, t), y: lerp(a.y, b.y, t), z: lerp(a.z, b.z, t), leg: a.leg, turn: a.turn || b.turn,
             f: norm([b.x - a.x, b.y - a.y, b.z - a.z]) };
  }

  // -------------------------------------------------------------- GL lines
  const SEG = 28;                      // bytes per instance: A xyz, B xyz, rgba
  function LineBuf() {
    const a = [];
    return {
      seg(p, q, c) { a.push(p[0], p[1], p[2], q[0], q[1], q[2], c[0], c[1], c[2], c.length > 3 ? c[3] : 255); },
      path(pts, c, dash) { for (let i = 0; i + 1 < pts.length; i++) if (!dash || i % 2 === 0) this.seg(pts[i], pts[i + 1], c); },
      get count() { return a.length / 10; },
      bytes() {
        const n = a.length / 10, buf = new ArrayBuffer(n * SEG), f = new Float32Array(buf), u = new Uint8Array(buf);
        for (let i = 0; i < n; i++) {
          for (let k = 0; k < 6; k++) f[i * 7 + k] = a[i * 10 + k];
          for (let k = 0; k < 4; k++) u[i * SEG + 24 + k] = a[i * 10 + 6 + k];
        }
        return buf;
      },
    };
  }
  function lineVAO(buf, first) {
    const vao = gl.createVertexArray(), off = (first || 0) * SEG;
    gl.bindVertexArray(vao);
    G.attribs(gl, R.quad, [[P.line.a.aQuad, 2, gl.FLOAT]]);
    G.attribs(gl, buf, [[P.line.a.iA, 3, gl.FLOAT, false, SEG, off, 1], [P.line.a.iB, 3, gl.FLOAT, false, SEG, off + 12, 1],
                        [P.line.a.iCol, 4, gl.UNSIGNED_BYTE, true, SEG, off + 24, 1]]);
    gl.bindVertexArray(null);
    return vao;
  }
  function lineSet(lb, usage) {
    const buf = G.buffer(gl, lb.bytes(), gl.ARRAY_BUFFER, usage);
    return { buf, vao: lineVAO(buf, 0), count: lb.count };
  }
  function freeSet(s) { if (s) { gl.deleteVertexArray(s.vao); gl.deleteBuffer(s.buf); } }

  function uploadPattern() {
    freeSet(R.patLine); freeSet(R.patDash);
    if (R.curtain) { gl.deleteVertexArray(R.curtain.vao); gl.deleteBuffer(R.curtain.bp); gl.deleteBuffer(R.curtain.bn); gl.deleteBuffer(R.curtain.bc); }
    const solid = LineBuf(), dash = LineBuf(), white = [248, 248, 244];
    solid.path(pattern.pts.map((p) => [p.x, p.y, p.z + 0.4]), white);
    dash.path(pattern.entry, white, true);
    dash.path(pattern.glide, [255, 120, 200], true);
    R.patLine = lineSet(solid);
    R.patDash = lineSet(dash);
    const mb = G.MeshBuilder(), c = [255, 255, 255, 255];
    for (let i = 0; i + 1 < pattern.pts.length; i++) {
      const a = pattern.pts[i], b = pattern.pts[i + 1], ga = T.gnd(a.x, a.y), gb = T.gnd(b.x, b.y);
      if (a.z < ga + 4 && b.z < gb + 4) continue;
      mb.quad([a.x, a.y, ga], [b.x, b.y, gb], [b.x, b.y, b.z], [a.x, a.y, a.z], c);
    }
    R.curtain = G.meshVAO(gl, P.flat, mb);
  }

  // ----------------------------------------------------------- flown tracks
  const median = (v) => { v.sort((a, b) => a - b); const n = v.length; return n ? (n % 2 ? v[n >> 1] : (v[n / 2 - 1] + v[n / 2]) / 2) : null; };

  function buildFlown(tr, wx) {
    const altim = new Map();           // hour -> altimeter, inHg
    if (wx && wx.rows) {
      const ti = wx.cols.indexOf('t'), ai = wx.cols.indexOf('alt');
      if (ai >= 0) for (const r of wx.rows) if (r[ai]) altim.set(Math.floor(r[ti] / 3600), r[ai] / 100);
    }
    const C = {};
    tr.cols.forEach((c, i) => { C[c] = i; });
    // the tracks' own origin, in this scene's frame (the same point today)
    const o = T.data.origin, cos0 = Math.cos(o[0] * D2R), rm = T.data.r_m;
    const ox = (tr.ref[1] - o[1]) * D2R * cos0 * rm, oy = (tr.ref[0] - o[0]) * D2R * rm;
    const q = tr.q * NM, aq = tr.aq;
    const keys = [], segs = {}, stat = {};
    for (const k of ['lap', 'in', 'out']) for (const r of RWY.names) { keys.push(k + r); segs[k + r] = LineBuf(); segs[k + r].pieces = 0; }
    for (const r of RWY.names) stat[r] = { dw: [], fin: [], ext: [] };
    for (const p of tr.p) {
      const key = p[C.k] + p[C.rwy];
      if (p[C.k] === 'lap' && stat[p[C.rwy]]) {
        for (const m of ['dw', 'fin', 'ext']) if (p[C[m]] != null) stat[p[C.rwy]][m].push(p[C[m]]);
      }
      const lb = segs[key];
      if (!lb) continue;
      const alt = altim.get(Math.floor(p[C.t] / 3600));
      const corr = alt ? (alt - 29.92) * 1000 : 0;      // pressure altitude -> MSL, ft (as patternwx)
      const g = p[C.g], col = TRACK_COL[p[C.rwy]], n = g.length / 3;
      // altitude 0 is "on the ground" or "no altitude in this fix": a run of
      // zeros with flight on both sides is the latter, so carry the height across
      const A = new Array(n);
      for (let i = 0, a = 0; i < n; i++) { a += g[i * 3 + 2]; A[i] = a; }
      for (let i = 0; i < n;) {
        if (A[i] > 0) { i++; continue; }
        let j = i;
        while (j < n && A[j] === 0) j++;
        if (i > 0 && j < n && Math.min(A[i - 1], A[j]) >= 8) {
          for (let k = i; k < j; k++) A[k] = lerp(A[i - 1], A[j], (k - i + 1) / (j - i + 1));
        }
        i = j;
      }
      // what is left at 0 is the ground only near the pavement; anywhere else the
      // height is unknown (no altitude in the whole run), so the line breaks there
      const rw = T.rw;
      let x = 0, y = 0, prev = null;
      for (let i = 0; i < n; i++) {
        x += g[i * 3]; y += g[i * 3 + 1];
        const wx_ = ox + x * q, wy = oy + y * q, gz = T.gnd(wx_, wy);
        let cur = null;
        if (A[i] > 0) cur = [wx_, wy, Math.max((A[i] * aq + corr) * FT, gz + 2)];
        else {
          const t = clamp((wx_ - rw.a[0]) * rw.ux + (wy - rw.a[1]) * rw.uy, 0, rw.len);
          if (Math.hypot(wx_ - rw.a[0] - rw.ux * t, wy - rw.a[1] - rw.uy * t) < 450) cur = [wx_, wy, gz + 1.5];
        }
        if (prev && cur && Math.max(Math.abs(wx_), Math.abs(wy)) < T.HALF * 1.6) lb.seg(prev, cur, col);
        prev = cur;
      }
      lb.pieces++;
    }
    for (const r of RWY.names) {
      const s = stat[r], dw = median(s.dw), fin = median(s.fin), ext = median(s.ext);
      if (dw && fin && ext && s.dw.length >= 20) dims[r] = { dw, fin, ext, n: s.dw.length };
    }
    // one buffer, a VAO per group
    let total = 0;
    for (const k of keys) total += segs[k].count;
    const all = new Uint8Array(total * SEG);
    const groups = {};
    let first = 0;
    for (const k of keys) {
      all.set(new Uint8Array(segs[k].bytes()), first * SEG);
      groups[k] = { first, count: segs[k].count, pieces: segs[k].pieces };
      first += segs[k].count;
    }
    const buf = G.buffer(gl, all);
    for (const k of keys) groups[k].vao = lineVAO(buf, groups[k].first);
    return { groups, total };
  }

  async function loadFlown() {
    try {
      const [tr, wx] = await Promise.all([
        fetch(WX_BASE + '/tracks.json').then((r) => { if (!r.ok) throw new Error(r.status); return r.json(); }),
        fetch(WX_BASE + '/patternwx.json').then((r) => (r.ok ? r.json() : null)).catch(() => null),
      ]);
      flown = buildFlown(tr, wx);
      setRunway(rwyName, true);        // the medians reshape the pattern
    } catch (e) {
      console.warn('field3d: flown tracks unavailable', e);
      hud();
    }
  }

  // ------------------------------------------------------------------ METAR
  async function loadMetar() {
    try {
      const st = SITE.airport.metarStation;
      const r = await fetch('https://api.weather.gov/stations/' + st + '/observations?limit=4',
        { headers: { Accept: 'application/geo+json' } });
      if (!r.ok) return;
      const f = (await r.json()).features.find((x) => x.properties && x.properties.rawMessage);
      if (!f) return;
      const p = f.properties, kt = (v) => (v && v.value != null ? v.value / 1.852 : null);
      metar = { st, time: new Date(p.timestamp), dir: p.windDirection && p.windDirection.value,
                spd: kt(p.windSpeed) || 0, gust: kt(p.windGust) };
      if (!ui.rwy && metar.dir != null && metar.spd >= 3) {      // no choice made: the end the wind favours
        let best = rwyName, bh = -1e9;
        for (const nm of RWY.names) {
          const h = Math.cos((metar.dir - T.ends[nm].hdg) * D2R);
          if (h > bh) { bh = h; best = nm; }
        }
        if (best !== rwyName) setRunway(best, true);
      }
      hud();
    } catch (e) { /* no wind line */ }
  }

  // ----------------------------------------------------------------- labels
  function addLabel(cls, text, pos, maxDist, pri, group) {
    const el = document.createElement('div');
    el.className = 'lbl ' + cls;
    el.textContent = text;
    $('labels').appendChild(el);
    const L = { el, pos, maxDist, pri, group, w: el.offsetWidth, h: el.offsetHeight, on: false, tf: '' };
    labels.push(L);
    return L;
  }
  function dropLabels(group) {
    for (let i = labels.length - 1; i >= 0; i--) {
      if (labels[i].group === group) { labels[i].el.remove(); labels.splice(i, 1); }
    }
  }
  function staticLabels() {
    const kindPri = { water: 3, road: 4, place: 5 };
    for (const [kind, name, x, y] of T.data.labels) {
      const big = name === 'South River' || name === 'Edgewater';
      addLabel(kind, name, [x, y, T.gnd(x, y) + (kind === 'water' ? 2 : 14)], big ? 12000 : kind === 'place' ? 2400 : 5200,
        big ? 2 : kindPri[kind], 'geo');
    }
    for (const nm of RWY.names) {
      const e = T.ends[nm];
      for (const o of e.obst) addLabel('obst', o.text, [o.x, o.y, o.z + 2], 3200, 2, 'geo');
      addLabel('rwy', nm, [e.app[0] - e.u[0] * 40, e.app[1] - e.u[1] * 40, T.rw.za + 6], 9000, 0, 'geo');
    }
    for (const m of T.masts) addLabel('obst', m.text, [m.x, m.y, m.z + 2], 5000, 2, 'geo');
  }
  function patternLabels() {
    dropLabels('pat');
    for (const nm in pattern.mids) {
      const p = pattern.mids[nm];
      addLabel('leg', nm, [p.x, p.y, p.z + 12], 1e9, 1, 'pat');
    }
    const m = pattern.entryMid;
    addLabel('leg', '45°', [m[0], m[1], m[2] + 12], 1e9, 1, 'pat');
    const g = pattern.glide[Math.round(pattern.glide.length * 0.55)];
    addLabel('leg', 'PAPI ' + RWY.papiDeg + '°', [g[0], g[1], g[2] + 10], 5000, 2, 'pat');
    labels.sort((a, b) => a.pri - b.pri);
  }
  function layoutLabels(W, H) {
    const placed = [];
    for (const L of labels) {
      let show = ui.labels && (L.group !== 'pat' || ui.pattern);
      let x = 0, y = 0;
      if (show) {
        const c = M.project(view.vp, L.pos);
        show = c[3] > 1 && c[3] < L.maxDist;
        if (show) {
          x = (c[0] / c[3] * 0.5 + 0.5) * W - L.w / 2;
          y = (0.5 - c[1] / c[3] * 0.5) * H - L.h - 5;
          show = x > -L.w && y > -L.h && x < W && y < H;
        }
        if (show) {
          for (const b of placed) {
            if (x < b[0] + b[2] + 6 && x + L.w + 6 > b[0] && y < b[1] + b[3] + 3 && y + L.h + 3 > b[1]) { show = false; break; }
          }
        }
        if (show) placed.push([x, y, L.w, L.h]);
      }
      if (show !== L.on) { L.on = show; L.el.style.visibility = show ? 'visible' : 'hidden'; }
      if (show) {
        const tf = 'translate(' + x.toFixed(1) + 'px,' + y.toFixed(1) + 'px)';
        if (tf !== L.tf) { L.tf = tf; L.el.style.transform = tf; }
      }
    }
  }

  // -------------------------------------------------------------------- HUD
  let hudAcText = '';
  function hud() {
    if (!pattern) return;
    const d = pattern.d;
    $('hud-pat').innerHTML = 'RWY ' + rwyName + ' left traffic · ' + (d.n ? d.n + ' laps, median · ' : '') +
      'downwind ' + d.dw.toFixed(2) + ' nm · final ' + d.fin.toFixed(2) + ' nm · TPA ' + fmt(TPA_FT) + ' ft MSL';
    let t = '';
    if (metar) {
      const z = metar.time.toISOString();
      t = metar.st + ' ' + z.slice(11, 13) + z.slice(14, 16) + 'Z · ';
      if (metar.spd < 1) t += 'calm';
      else {
        t += (metar.dir == null ? 'VRB' : String(Math.round(metar.dir)).padStart(3, '0') + '°') + ' ' + Math.round(metar.spd) +
          (metar.gust ? ' G' + Math.round(metar.gust) : '') + ' kt';
        if (metar.dir != null) {
          const a = (metar.dir - pattern.e.hdg) * D2R, hw = metar.spd * Math.cos(a), xw = metar.spd * Math.sin(a);
          t += ' · ' + (hw >= 0 ? 'hw ' : 'tw ') + Math.round(Math.abs(hw)) + ' · xw ' + Math.round(Math.abs(xw)) +
            (Math.round(Math.abs(xw)) ? (xw > 0 ? ' R' : ' L') : '');
        }
      }
    }
    $('hud-wx').textContent = t;
    $('hud-wx').style.display = t ? '' : 'none';
    compassKey = '';
  }
  function hudAircraft() {
    let t = ac.leg + ' · ' + fmt(Math.round(ac.pos[2] / FT / 10) * 10) + ' ft MSL · ' + Math.round(ac.v) + ' kt · ' +
      String(Math.round(ac.hdg) % 360).padStart(3, '0') + '°';
    let papi = '';
    if (ac.leg === 'final' || ac.leg === 'base') {
      const c = papiState([ac.pos[0], ac.pos[1], ac.pos[2] + 1.7]);
      if (c) papi = ' · <span class="papi">PAPI<i style="background:' + c[0] + '"></i><i style="background:' + c[1] + '"></i></span>';
    }
    t += papi;
    if (t !== hudAcText) { hudAcText = t; $('hud-ac').innerHTML = t; }
  }

  // two-light PAPI as seen from p: [near-runway light, outer light] css colours, or null behind it
  function papiState(p) {
    const e = pattern.e, L = e.papi[0];
    const dx = p[0] - L[0], dy = p[1] - L[1];
    const along = -(dx * e.u[0] + dy * e.u[1]);
    if (along < 5) return null;
    const ang = Math.atan2(p[2] - L[2], Math.hypot(dx, dy)) / D2R, d = ang - RWY.papiDeg;
    const W = '#ffffff', Rd = '#ff3b30';
    return d > 0.25 ? [W, W] : d < -0.25 ? [Rd, Rd] : [Rd, W];
  }

  let compassKey = '';
  function compass() {
    const key = view.yaw.toFixed(2) + rwyName + (metar ? metar.dir + '|' + Math.round(metar.spd) : '');
    if (key === compassKey) return;
    compassKey = key;
    const cv = $('compass'), c = cv.getContext('2d'), S = cv.width, r = S / 2 - 6;
    c.clearRect(0, 0, S, S);
    c.save();
    c.translate(S / 2, S / 2);
    c.fillStyle = 'rgba(10,14,24,0.6)'; c.strokeStyle = 'rgba(255,255,255,0.25)'; c.lineWidth = 2;
    c.beginPath(); c.arc(0, 0, r, 0, TAU); c.fill(); c.stroke();
    c.rotate(-view.yaw);                                  // bearing 0 now points where north is on screen
    c.strokeStyle = 'rgba(255,255,255,0.35)';
    for (let b = 0; b < 360; b += 30) {
      c.save(); c.rotate(b * D2R); c.beginPath(); c.moveTo(0, -r); c.lineTo(0, -r + (b % 90 ? 6 : 11)); c.stroke(); c.restore();
    }
    c.fillStyle = '#ff5a4a'; c.font = '700 22px system-ui, sans-serif'; c.textAlign = 'center'; c.textBaseline = 'middle';
    c.fillText('N', 0, -r + 24);
    c.save();                                             // the runway
    c.rotate(T.ends[RWY.names[0]].hdg * D2R);
    c.fillStyle = 'rgba(255,255,255,0.8)'; c.fillRect(-3, -r * 0.45, 6, r * 0.9);
    c.restore();
    if (metar && metar.dir != null && metar.spd >= 1) {   // wind, drawn blowing from its direction
      c.rotate(metar.dir * D2R);
      c.strokeStyle = c.fillStyle = '#6cc4ff'; c.lineWidth = 4;
      c.beginPath(); c.moveTo(0, -r + 4); c.lineTo(0, -r * 0.3); c.stroke();
      c.beginPath(); c.moveTo(0, -r * 0.18); c.lineTo(-8, -r * 0.42); c.lineTo(8, -r * 0.42); c.fill();
    }
    c.restore();
  }

  // ----------------------------------------------------------------- camera
  function flyTo(to, secs) {
    const from = { tx: cam.tx, ty: cam.ty, tz: cam.tz, yaw: cam.yaw, pitch: cam.pitch, dist: cam.dist };
    to.yaw = from.yaw + ((((to.yaw - from.yaw) % TAU) + TAU * 1.5) % TAU - Math.PI);
    cam.fly = { from, to, t: 0, dur: secs || 1.4 };
  }
  function eyeTo(eye, at) {            // orbit parameters that put the camera at eye looking at at
    const dx = at[0] - eye[0], dy = at[1] - eye[1], dz = at[2] - eye[2], h = Math.hypot(dx, dy);
    return { tx: at[0], ty: at[1], tz: at[2], yaw: Math.atan2(dx, dy), pitch: Math.atan2(-dz, h), dist: Math.hypot(h, dz) };
  }
  function go(where) {
    const e = pattern.e, zr = T.rw.za;
    setView('orbit');
    if (where === 'field') flyTo({ tx: 0, ty: 0, tz: 10, yaw: (e.hdg + 55) * D2R, pitch: 0.48, dist: 3600 });
    else if (where === 'top') flyTo({ tx: 0, ty: 0, tz: 0, yaw: 0, pitch: 89 * D2R, dist: 8200 });
    else if (where === 'final') {
      const d = 850;
      flyTo(eyeTo([e.aim[0] - e.u[0] * d, e.aim[1] - e.u[1] * d, e.aim[2] + d * PAPI_TAN + 1.7],
                  [e.aim[0] + e.u[0] * 150, e.aim[1] + e.u[1] * 150, zr]));
    } else if (where === 'downwind') {
      const c = pattern.d.dw * NM;
      flyTo(eyeTo([e.l[0] * c, e.l[1] * c, pattern.zTpa], [0, 0, zr]));
    } else if (where === 'ramp') {
      let x = 0, y = 0, n = 0;
      for (const a of T.apron) for (const p of a) { x += p[0]; y += p[1]; n++; }
      flyTo({ tx: n ? x / n : 0, ty: n ? y / n : 0, tz: zr, yaw: (T.ends[RWY.names[0]].hdg + 200) * D2R, pitch: 0.3, dist: 300 });
    }
  }
  function setView(v) {
    if (ui.view === v) return;
    ui.view = v;
    cam.lookYaw = cam.lookPitch = 0;
    if (v === 'orbit') {               // leave the camera where the ride left it
      const o = eyeTo(view.eye, [ac.pos[0], ac.pos[1], ac.pos[2]]);
      Object.assign(cam, { tx: o.tx, ty: o.ty, tz: o.tz, yaw: o.yaw, pitch: clamp(o.pitch, 0.05, 1.5), dist: clamp(o.dist, 120, 9000) });
    }
    chips();
  }

  function updateCamera(dt) {
    if (cam.fly) {
      const f = cam.fly;
      f.t = Math.min(1, f.t + dt / f.dur);
      const k = smooth(f.t);
      for (const q of ['tx', 'ty', 'tz', 'yaw', 'pitch']) cam[q] = lerp(f.from[q], f.to[q], k);
      cam.dist = Math.exp(lerp(Math.log(f.from.dist), Math.log(f.to.dist), k));
      if (f.t >= 1) cam.fly = null;
    }
    let eye, at, up = [0, 0, 1], fov = cam.fov, near, yaw;
    if (ui.view === 'cockpit') {
      const cy = Math.cos(cam.lookYaw), sy = Math.sin(cam.lookYaw), cp = Math.cos(cam.lookPitch), sp = Math.sin(cam.lookPitch);
      const d = [0, 1, 2].map((i) => ac.f[i] * cy * cp - ac.left[i] * sy * cp + ac.up[i] * sp);
      eye = [0, 1, 2].map((i) => ac.pos[i] + ac.up[i] * 1.75 + ac.f[i] * 0.4);
      at = [eye[0] + d[0], eye[1] + d[1], eye[2] + d[2]];
      up = ac.up; fov = 62 * D2R; near = 1;
      yaw = Math.atan2(d[0], d[1]);
    } else {
      let tx = cam.tx, ty = cam.ty, tz = cam.tz, dist = cam.dist, pitch = cam.pitch;
      yaw = cam.yaw;
      if (ui.view === 'chase') {
        tx = ac.pos[0]; ty = ac.pos[1]; tz = ac.pos[2] + 2;
        yaw = Math.atan2(ac.f[0], ac.f[1]) + cam.offYaw; pitch = cam.offPitch; dist = cam.offDist;
      }
      const cp = Math.cos(pitch);
      eye = [tx - Math.sin(yaw) * cp * dist, ty - Math.cos(yaw) * cp * dist, tz + Math.sin(pitch) * dist];
      eye[2] = Math.max(eye[2], T.gnd(eye[0], eye[1]) + 2.5);
      at = [tx, ty, tz];
      near = clamp(dist * 0.04, 0.5, 40);
    }
    const W = canvas.width, H = canvas.height;
    const proj = M.perspective(fov, W / H, near, 60000);
    view = { eye, at, up, yaw, fov, vp: M.mul(proj, M.lookAt(eye, at, up)) };
    view.F = norm([at[0] - eye[0], at[1] - eye[1], at[2] - eye[2]]);
    view.R = norm(cross(view.F, up));
    view.U = cross(view.R, view.F);
    view.tan = [Math.tan(fov / 2) * W / H, Math.tan(fov / 2)];
  }

  function bindInput() {
    const pts = new Map();
    let pinch = 0, mid = null;
    canvas.addEventListener('contextmenu', (e) => e.preventDefault());
    canvas.addEventListener('pointerdown', (e) => {
      try { canvas.setPointerCapture(e.pointerId); } catch (err) { /* synthetic pointer */ }
      pts.set(e.pointerId, { x: e.clientX, y: e.clientY, btn: e.button, shift: e.shiftKey });
      cam.fly = null;
      if (pts.size === 2) {
        const [a, b] = [...pts.values()];
        pinch = Math.hypot(a.x - b.x, a.y - b.y); mid = [(a.x + b.x) / 2, (a.y + b.y) / 2];
      }
    });
    const pan = (dx, dy) => {
      if (ui.view !== 'orbit') return;
      const sc = cam.dist * Math.tan(cam.fov / 2) * 2 / canvas.clientHeight;
      const rx = Math.cos(cam.yaw), ry = -Math.sin(cam.yaw), fx = Math.sin(cam.yaw), fy = Math.cos(cam.yaw);
      const k = 1 / Math.max(Math.sin(cam.pitch), 0.25);
      cam.tx = clamp(cam.tx - rx * dx * sc + fx * dy * sc * k, -T.HALF, T.HALF);
      cam.ty = clamp(cam.ty - ry * dx * sc + fy * dy * sc * k, -T.HALF, T.HALF);
      cam.tz = T.gnd(cam.tx, cam.ty);
    };
    const rotate = (dx, dy) => {
      if (ui.view === 'cockpit') {
        cam.lookYaw = clamp(cam.lookYaw + dx * 0.004, -2.4, 2.4); cam.lookPitch = clamp(cam.lookPitch - dy * 0.004, -0.9, 0.9);
      } else if (ui.view === 'chase') {
        cam.offYaw += dx * 0.005; cam.offPitch = clamp(cam.offPitch + dy * 0.005, -0.1, 1.5);
      } else {
        cam.yaw += dx * 0.005; cam.pitch = clamp(cam.pitch + dy * 0.005, 0.03, 1.555);
      }
    };
    const zoom = (k) => {
      if (ui.view === 'chase') cam.offDist = clamp(cam.offDist * k, 18, 1500);
      else if (ui.view === 'orbit') cam.dist = clamp(cam.dist * k, 25, 14000);
    };
    canvas.addEventListener('pointermove', (e) => {
      const p = pts.get(e.pointerId);
      if (!p) return;
      const dx = e.clientX - p.x, dy = e.clientY - p.y;
      p.x = e.clientX; p.y = e.clientY;
      if (pts.size === 2) {
        const [a, b] = [...pts.values()];
        const d = Math.hypot(a.x - b.x, a.y - b.y), m = [(a.x + b.x) / 2, (a.y + b.y) / 2];
        if (pinch > 0 && d > 0) zoom(pinch / d);
        pan(m[0] - mid[0], m[1] - mid[1]);
        pinch = d; mid = m;
      } else if (p.btn === 2 || p.btn === 1 || p.shift) pan(dx, dy);
      else rotate(dx, dy);
    });
    const up = (e) => { pts.delete(e.pointerId); pinch = 0; };
    canvas.addEventListener('pointerup', up);
    canvas.addEventListener('pointercancel', up);
    canvas.addEventListener('wheel', (e) => { e.preventDefault(); cam.fly = null; zoom(Math.exp(e.deltaY * 0.0012)); }, { passive: false });
    canvas.addEventListener('dblclick', () => go('field'));
  }

  // --------------------------------------------------------------- controls
  function chips() {
    document.querySelectorAll('[data-rwy]').forEach((b) => b.classList.toggle('on', b.dataset.rwy === rwyName));
    document.querySelectorAll('[data-view]').forEach((b) => b.classList.toggle('on', b.dataset.view === ui.view));
    document.querySelectorAll('[data-tog]').forEach((b) => b.classList.toggle('on', !!ui[b.dataset.tog]));
    $('speed').value = ui.speed;
    $('speed-label').textContent = ui.speed ? ui.speed + '×' : 'paused';
  }
  function setRunway(name, keepChoice) {
    rwyName = name;
    if (!keepChoice) { ui.rwy = name; save(); }
    pattern = buildPattern(name);
    uploadPattern();
    patternLabels();
    ac.s = 0; ac.v = 0; ac.wait = 0; ac.bank = 0;
    chips(); hud();
  }
  function bindControls() {
    document.querySelectorAll('[data-rwy]').forEach((b) => b.addEventListener('click', () => setRunway(b.dataset.rwy)));
    document.querySelectorAll('[data-view]').forEach((b) => b.addEventListener('click', () => { cam.fly = null; setView(b.dataset.view); }));
    document.querySelectorAll('[data-go]').forEach((b) => b.addEventListener('click', () => go(b.dataset.go)));
    document.querySelectorAll('[data-tog]').forEach((b) => b.addEventListener('click', () => {
      ui[b.dataset.tog] = !ui[b.dataset.tog]; save(); chips();
      if (b.dataset.tog === 'trees' || b.dataset.tog === 'bldg') castShadows();
    }));
    $('speed').addEventListener('input', () => { ui.speed = +$('speed').value; save(); chips(); });
    $('panel-toggle').addEventListener('click', () => $('panel').classList.toggle('closed'));
    if (innerWidth < 560) $('panel').classList.add('closed');
  }

  // ------------------------------------------------------------- simulation
  function stepAircraft(dt) {
    const sim = dt * ui.speed;
    if (ac.wait > 0) { ac.wait -= sim; if (ac.wait <= 0) { ac.s = 0; ac.v = 0; } }
    const p0 = samplePath(ac.s);
    let target;
    if (p0.leg === 'takeoff roll') target = Math.max(12, SPEED.roll * Math.sqrt(ac.s / 300));
    else if (p0.leg === 'rollout') target = Math.max(0, SPEED.final - (ac.s - pattern.sTd) * 0.16);
    else target = SPEED[p0.leg] || 75;
    ac.v += clamp(target - ac.v, -6 * sim, 6 * sim);
    if (ac.wait <= 0) {
      ac.s += ac.v * KT * sim;
      if (ac.s >= pattern.len - 1 || (p0.leg === 'rollout' && ac.v < 3)) { ac.wait = 4; ac.v = 0; }
    }
    const p = samplePath(ac.s);
    const airborne = p.leg !== 'takeoff roll' && p.leg !== 'rollout';
    const bankTo = p.turn && airborne ? 25 * D2R : 0;     // left turns, left wing down
    ac.bank += (bankTo - ac.bank) * Math.min(1, sim * 1.1 + 0.02);
    const f = p.f, l0 = norm(cross([0, 0, 1], f)), u0 = cross(f, l0);
    const cb = Math.cos(ac.bank), sb = Math.sin(ac.bank);
    ac.f = f;
    ac.left = [0, 1, 2].map((i) => l0[i] * cb - u0[i] * sb);
    ac.up = [0, 1, 2].map((i) => u0[i] * cb + l0[i] * sb);
    ac.pos = [p.x, p.y, p.z];
    ac.leg = p.leg;
    ac.hdg = (Math.atan2(f[0], f[1]) / D2R + 360) % 360;
  }

  // ------------------------------------------------------------------ build
  function build(data) {
    T = SC.prepare(data);
    for (const k of ['sky', 'terrain', 'mesh', 'tex', 'tree', 'water', 'line', 'flat', 'depthMesh', 'depthTree']) P[k] = G.program(gl, k);

    R.quad = G.buffer(gl, new Float32Array([0, -1, 1, -1, 1, 1, 0, -1, 1, 1, 0, 1]));
    R.tri = gl.createVertexArray();
    gl.bindVertexArray(R.tri);
    G.attribs(gl, G.buffer(gl, new Float32Array([-1, -1, 3, -1, -1, 3])), [[P.sky.a.aPos, 2, gl.FLOAT]]);

    R.terrain = SC.terrainMesh(gl, P.terrain, T);
    const maxTex = gl.getParameter(gl.MAX_TEXTURE_SIZE), big = Math.min(LITE ? 2048 : 4096, maxTex);
    R.texWide = G.canvasTexture(gl, SC.paintGround(T, big, T.HALF, false), 8);
    R.texNear = G.canvasTexture(gl, SC.paintGround(T, big, NEAR_HALF, true), 8);
    R.texRwy = G.canvasTexture(gl, SC.runwayCanvas(T), 16);
    R.runway = SC.runwayMesh(gl, P.tex, T);

    let mb = G.MeshBuilder();
    SC.buildings(mb, T);
    R.bldg = G.meshVAO(gl, P.mesh, mb);
    mb = G.MeshBuilder();
    SC.furniture(mb, T);
    R.furn = G.meshVAO(gl, P.mesh, mb);
    mb = G.MeshBuilder();
    SC.aircraft(mb);
    R.plane = G.meshVAO(gl, P.mesh, mb);

    const inst = SC.scatterTrees(T, SC.treeMask(T, LITE ? 1024 : 2048), LITE);
    const uTree = SC.treeUnit(true), uClump = SC.treeUnit(false);
    R.treesNear = { vao: SC.treeVAO(gl, P.tree, uTree, G.buffer(gl, inst.near)), n: inst.near.length / 9, idx: uTree.idx.length };
    R.treesFar = { vao: SC.treeVAO(gl, P.tree, uClump, G.buffer(gl, inst.far)), n: inst.far.length / 9, idx: uClump.idx.length };

    // water: one quad over the box; the ground blob under the aeroplane
    mb = G.MeshBuilder();
    const h = T.HALF;
    mb.quad([-h, -h, 0], [h, -h, 0], [h, h, 0], [-h, h, 0], [0, 0, 0]);
    R.water = G.meshVAO(gl, P.water, mb);
    mb = G.MeshBuilder();
    for (let k = 0; k < 20; k++) {
      const a = k / 20 * TAU, b = (k + 1) / 20 * TAU;
      mb.tri([0, 0, 0], [Math.cos(a), Math.sin(a), 0], [Math.cos(b), Math.sin(b), 0], [0, 0, 0, 255]);
    }
    R.blob = G.meshVAO(gl, P.flat, mb);

    // PAPI lights: two instances, recoloured every frame
    R.papiData = new ArrayBuffer(2 * SEG);
    R.papiBuf = G.buffer(gl, R.papiData, gl.ARRAY_BUFFER, gl.DYNAMIC_DRAW);
    R.papiVao = lineVAO(R.papiBuf, 0);

    const rad = LITE ? 700 : 950;
    const lv = M.lookAt([SUN[0] * 3000, SUN[1] * 3000, SUN[2] * 3000], [0, 0, 0], [0, 0, 1]);
    R.shadowVP = M.mul(M.ortho(-rad, rad, -rad, rad, 500, 5500), lv);
    R.shadow = G.shadowTarget(gl, LITE ? 2048 : 4096);
    castShadows();

    staticLabels();
    bindInput();
    bindControls();
    setRunway(rwyName, true);
    const e = pattern.e;
    Object.assign(cam, { yaw: (e.hdg + 55) * D2R, pitch: 0.48, dist: 3600 });
    $('status').classList.add('done');
    requestAnimationFrame(frame);
    loadFlown();
    loadMetar();
  }

  // Shadows are cast once per change of what is shown — nothing that casts one moves.
  function castShadows() {
    const sh = R.shadow;
    gl.bindFramebuffer(gl.FRAMEBUFFER, sh.fb);
    gl.viewport(0, 0, sh.size, sh.size);
    gl.enable(gl.DEPTH_TEST);
    gl.depthMask(true);
    gl.clear(gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.POLYGON_OFFSET_FILL);
    gl.polygonOffset(1.5, 3);
    gl.useProgram(P.depthMesh.prog);
    gl.uniformMatrix4fv(P.depthMesh.u.uVP, false, R.shadowVP);
    gl.uniformMatrix4fv(P.depthMesh.u.uModel, false, M.ident());
    for (const m of ui.bldg ? [R.bldg, R.furn] : [R.furn]) { gl.bindVertexArray(m.vao); gl.drawArrays(gl.TRIANGLES, 0, m.count); }
    if (ui.trees) {
      gl.useProgram(P.depthTree.prog);
      gl.uniformMatrix4fv(P.depthTree.u.uVP, false, R.shadowVP);
      gl.bindVertexArray(R.treesNear.vao);
      gl.drawElementsInstanced(gl.TRIANGLES, R.treesNear.idx, gl.UNSIGNED_SHORT, 0, R.treesNear.n);
    }
    gl.disable(gl.POLYGON_OFFSET_FILL);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.bindVertexArray(null);
  }

  // ------------------------------------------------------------------- draw
  function light(p) {
    gl.uniform3fv(p.u.uSun, SUN);
    gl.uniform3f(p.u.uSunCol, 0.86, 0.82, 0.74);
    gl.uniform3f(p.u.uSkyCol, 0.50, 0.56, 0.66);
    gl.uniform3f(p.u.uGndCol, 0.30, 0.29, 0.27);
    gl.uniform3fv(p.u.uFogCol, FOG);
    gl.uniform3fv(p.u.uEye, view.eye);
    gl.uniform1f(p.u.uFogD, 0.000045);
    gl.uniformMatrix4fv(p.u.uShadowVP, false, R.shadowVP);
    gl.uniform1i(p.u.uShadow, 7);
    gl.uniformMatrix4fv(p.u.uVP, false, view.vp);
  }

  function draw(time) {
    const W = canvas.width, H = canvas.height, dpr = W / canvas.clientWidth;
    gl.viewport(0, 0, W, H);
    gl.clearColor(FOG[0], FOG[1], FOG[2], 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.activeTexture(gl.TEXTURE7);
    gl.bindTexture(gl.TEXTURE_2D, R.shadow.tex);

    gl.disable(gl.DEPTH_TEST); gl.disable(gl.BLEND); gl.depthMask(false);
    gl.useProgram(P.sky.prog);
    gl.uniform3fv(P.sky.u.uR, view.R); gl.uniform3fv(P.sky.u.uU, view.U); gl.uniform3fv(P.sky.u.uF, view.F);
    gl.uniform2fv(P.sky.u.uTan, view.tan);
    gl.uniform3fv(P.sky.u.uSun, SUN); gl.uniform3fv(P.sky.u.uFogCol, FOG); gl.uniform3fv(P.sky.u.uZenith, ZENITH);
    gl.bindVertexArray(R.tri);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.depthMask(true); gl.enable(gl.DEPTH_TEST);

    // opaque
    gl.useProgram(P.terrain.prog);
    light(P.terrain);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, R.texWide);
    gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, R.texNear);
    gl.uniform1i(P.terrain.u.uWide, 0); gl.uniform1i(P.terrain.u.uNear, 1);
    gl.uniform1f(P.terrain.u.uHalf, T.HALF); gl.uniform1f(P.terrain.u.uNearHalf, NEAR_HALF);
    gl.uniform3f(P.terrain.u.uFarCol, T.FAR_COL[0] / 255, T.FAR_COL[1] / 255, T.FAR_COL[2] / 255);
    gl.bindVertexArray(R.terrain.vao);
    gl.drawElements(gl.TRIANGLES, R.terrain.count, gl.UNSIGNED_INT, 0);

    gl.enable(gl.POLYGON_OFFSET_FILL);
    gl.polygonOffset(-2, -4);
    gl.useProgram(P.tex.prog);
    light(P.tex);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, R.texRwy);
    gl.uniform1i(P.tex.u.uTex, 0);
    gl.bindVertexArray(R.runway.vao);
    gl.drawElements(gl.TRIANGLES, R.runway.count, gl.UNSIGNED_SHORT, 0);
    gl.disable(gl.POLYGON_OFFSET_FILL);

    gl.useProgram(P.mesh.prog);
    light(P.mesh);
    gl.uniformMatrix4fv(P.mesh.u.uModel, false, M.ident());
    gl.uniform4f(P.mesh.u.uTint, 1, 1, 1, 0);
    gl.bindVertexArray(R.furn.vao); gl.drawArrays(gl.TRIANGLES, 0, R.furn.count);
    if (ui.bldg) { gl.bindVertexArray(R.bldg.vao); gl.drawArrays(gl.TRIANGLES, 0, R.bldg.count); }
    const dAc = Math.hypot(view.eye[0] - ac.pos[0], view.eye[1] - ac.pos[1], view.eye[2] - ac.pos[2]);
    const scale = ui.view === 'orbit' ? clamp(dAc / 300, 1, 12) : 1;
    if (ui.view !== 'cockpit') {
      gl.uniformMatrix4fv(P.mesh.u.uModel, false, M.basis(ac.f, ac.left, ac.up, ac.pos, scale));
      gl.bindVertexArray(R.plane.vao); gl.drawArrays(gl.TRIANGLES, 0, R.plane.count);
    }

    if (ui.trees) {
      gl.useProgram(P.tree.prog);
      light(P.tree);
      for (const t of [R.treesNear, R.treesFar]) {
        gl.bindVertexArray(t.vao);
        gl.drawElementsInstanced(gl.TRIANGLES, t.idx, gl.UNSIGNED_SHORT, 0, t.n);
      }
    }

    // translucent, back to front by kind
    gl.enable(gl.BLEND);
    gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.depthMask(false);
    gl.useProgram(P.water.prog);
    gl.uniformMatrix4fv(P.water.u.uVP, false, view.vp);
    gl.uniform3fv(P.water.u.uEye, view.eye); gl.uniform3fv(P.water.u.uSun, SUN);
    gl.uniform3fv(P.water.u.uFogCol, FOG); gl.uniform3fv(P.water.u.uZenith, ZENITH);
    gl.uniform1f(P.water.u.uFogD, 0.000045); gl.uniform1f(P.water.u.uTime, time); gl.uniform1f(P.water.u.uHalf, T.HALF);
    gl.bindVertexArray(R.water.vao); gl.drawArrays(gl.TRIANGLES, 0, R.water.count);

    gl.useProgram(P.flat.prog);
    gl.uniformMatrix4fv(P.flat.u.uVP, false, view.vp);
    {                                   // the aeroplane's shadow, down the sun's ray
      let g = T.gnd(ac.pos[0], ac.pos[1]), sx = ac.pos[0], sy = ac.pos[1];
      for (let k = 0; k < 2; k++) {
        const t = Math.max(ac.pos[2] - g, 0) / SUN[2];
        sx = ac.pos[0] - SUN[0] * t; sy = ac.pos[1] - SUN[1] * t; g = T.gnd(sx, sy);
      }
      const r = 4.2 * scale;
      gl.uniformMatrix4fv(P.flat.u.uModel, false, M.basis([r, 0, 0], [0, r, 0], [0, 0, 1], [sx, sy, g + 0.35], 1));
      gl.uniform1f(P.flat.u.uAlpha, 0.3);
      gl.bindVertexArray(R.blob.vao); gl.drawArrays(gl.TRIANGLES, 0, R.blob.count);
    }
    if (ui.pattern) {
      gl.uniformMatrix4fv(P.flat.u.uModel, false, M.ident());
      gl.uniform1f(P.flat.u.uAlpha, 0.075);
      gl.bindVertexArray(R.curtain.vao); gl.drawArrays(gl.TRIANGLES, 0, R.curtain.count);
    }

    gl.useProgram(P.line.prog);
    gl.uniformMatrix4fv(P.line.u.uVP, false, view.vp);
    gl.uniform2f(P.line.u.uView, W, H);
    const lines = (vao, count, width, alpha, cap) => {
      if (!count) return;
      gl.uniform1f(P.line.u.uWidth, width * dpr); gl.uniform1f(P.line.u.uAlpha, alpha); gl.uniform1f(P.line.u.uCap, cap || 0);
      gl.bindVertexArray(vao);
      gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, count);
    };
    if (flown) {
      for (const [k, on] of [['lap', ui.laps], ['in', ui.arr], ['out', ui.dep]]) {
        const g = flown.groups[k + rwyName];
        if (on && g) lines(g.vao, g.count, 1.4, clamp(2.1 / Math.sqrt(g.pieces || 1), 0.05, 0.6));
      }
    }
    if (ui.pattern) {
      lines(R.patLine.vao, R.patLine.count, 2.6, 0.95, 0.5);
      lines(R.patDash.vao, R.patDash.count, 2, 0.8);
    }
    {                                   // PAPI: only from in front of the boxes
      const st = papiState(view.eye);
      if (st) {
        const f = new Float32Array(R.papiData), u = new Uint8Array(R.papiData);
        pattern.e.papi.forEach((p, i) => {
          f.set([p[0], p[1], p[2], p[0], p[1], p[2]], i * 7);
          const c = st[i];
          u.set([parseInt(c.slice(1, 3), 16), parseInt(c.slice(3, 5), 16), parseInt(c.slice(5, 7), 16), 255], i * SEG + 24);
        });
        gl.bindBuffer(gl.ARRAY_BUFFER, R.papiBuf);
        gl.bufferSubData(gl.ARRAY_BUFFER, 0, R.papiData);
        const d = Math.hypot(view.eye[0] - pattern.e.aim[0], view.eye[1] - pattern.e.aim[1]);
        lines(R.papiVao, 2, clamp(900 / d, 2.2, 7), 1, 1);
      }
    }
    gl.depthMask(true);
    gl.disable(gl.BLEND);
    gl.bindVertexArray(null);
  }

  let last = 0, clock = 0;
  function frame(now) {
    requestAnimationFrame(frame);
    const dt = Math.min(0.1, (now - last) / 1000 || 0);
    last = now;
    const dpr = Math.min(devicePixelRatio || 1, LITE ? 1.5 : 2);
    const w = Math.round(canvas.clientWidth * dpr), h = Math.round(canvas.clientHeight * dpr);
    if (!w || !h) return;               // a hidden pane reports 0 × 0
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
    clock += dt;
    stepAircraft(dt);
    updateCamera(dt);
    draw(clock);
    layoutLabels(canvas.clientWidth, canvas.clientHeight);
    hudAircraft();
    compass();
  }

  window.F3D_DEBUG = {
    get T() { return T; }, get pattern() { return pattern; }, get flown() { return flown; }, get metar() { return metar; },
    get view() { return view; }, get dims() { return dims; }, ui, cam, ac, R, go, setRunway, setView, chips, castShadows,
    counts: () => ({ treesNear: R.treesNear.n, treesFar: R.treesFar.n, bldgVerts: R.bldg.count, furnVerts: R.furn.count,
                     labels: labels.length, flownSegs: flown ? flown.total : 0 }),
  };

  fetch('data/field3d/scene.json?v=1')
    .then((r) => { if (!r.ok) throw new Error('scene ' + r.status); return r.json(); })
    .then((d) => { status('building…'); setTimeout(() => build(d), 30); })
    .catch((e) => { console.error(e); status('scene failed to load'); });
})();
