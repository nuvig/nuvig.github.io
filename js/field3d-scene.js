// field3d-scene.js — turns data/field3d/scene.json (scripts/build_field3d.py)
// into things to draw: the height grid, the painted ground textures, the
// runway, buildings, bridges, piers, trees. Pure geometry — no GL state here
// beyond what F3DGL's helpers allocate.
//
// World frame: x east, y north, z up, metres about SITE.tracker's field point.
// All headings °true.

window.F3DScene = (function () {
  'use strict';

  const G = window.F3DGL;
  const FT = 0.3048;
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const lerp = (a, b, t) => a + (b - a) * t;
  const smooth = (t) => { t = clamp(t, 0, 1); return t * t * (3 - 2 * t); };

  const FAR_Z = 8;                       // height the terrain settles to at the box edge
  const FAR_COL = [88, 110, 78];        // and its colour, carried out to the horizon
  // painted / modelled carriageway widths, metres, by ROAD_CLASSES index
  const ROAD_W = [11, 10, 9, 8, 7, 6, 3.4, 6];

  function rng(seed) {                   // mulberry32
    let a = seed >>> 0;
    return function () {
      a = (a + 0x6D2B79F5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function b64(s) {
    const bin = atob(s), u = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
    return u;
  }

  // delta-coded Q-unit ints -> [[x, y], …] metres
  function line(a, q) {
    const out = [];
    let x = 0, y = 0;
    for (let k = 0; k < a.length; k += 2) { x += a[k]; y += a[k + 1]; out.push([x * q, y * q]); }
    return out;
  }

  // ---------------------------------------------------------------- terrain
  function prepare(data) {
    const N = data.n, HALF = data.half, STEP = data.step, q = data.q;
    const raw = new Int16Array(b64(data.elev).buffer);
    const H = new Float32Array(N * N);
    for (let k = 0; k < N * N; k++) H[k] = raw[k] / 10;
    const canopy = b64(data.canopy);

    // runway, from the FAA ends
    const ap = data.airport;
    const e = {};
    for (const end of ap.ends) e[end.name] = end;
    const names = (window.SITE && SITE.tracker.runway.names) || ['12', '30'];
    const A = e[names[0]], B = e[names[1]];
    const len = Math.hypot(B.x - A.x, B.y - A.y);
    const ux = (B.x - A.x) / len, uy = (B.y - A.y) / len;
    const rw = {
      a: [A.x, A.y], b: [B.x, B.y], len, ux, uy,
      za: A.elev_ft * FT, zb: B.elev_ft * FT, halfW: ap.width_ft * FT / 2,
    };
    rw.z = (x, y) => lerp(rw.za, rw.zb, clamp(((x - A.x) * ux + (y - A.y) * uy) / len, 0, 1));

    // one entry per landing direction
    const ends = {};
    for (const nm of names) {
      const me = e[nm], other = e[nm === names[0] ? names[1] : names[0]];
      const dx = (other.x - me.x) / len, dy = (other.y - me.y) / len;
      const disp = me.displaced_ft * FT;
      ends[nm] = {
        name: nm, u: [dx, dy], l: [-dy, dx],
        hdg: (Math.atan2(dx, dy) * 180 / Math.PI + 360) % 360,
        app: [me.x, me.y], far: [other.x, other.y], disp,
        thr: [me.x + dx * disp, me.y + dy * disp],
        zThr: lerp(me.elev_ft, other.elev_ft, disp / len) * FT,
        papiSide: me.papi_side, faaPapiDeg: me.papi_deg, marking: me.marking,
        obstructions: me.obstructions || [],
      };
    }

    // flatten the DEM onto the runway plane, easing out over ~50 m
    for (let j = 0; j < N; j++) {
      const y = HALF - j * STEP;
      for (let i = 0; i < N; i++) {
        const x = -HALF + i * STEP, k = j * N + i;
        const t = clamp(((x - A.x) * ux + (y - A.y) * uy), -60, len + 60);
        const d = Math.hypot(x - (A.x + ux * t), y - (A.y + uy * t));
        if (d < 80 && H[k] > 0) H[k] = lerp(H[k], rw.z(x, y), 1 - smooth((d - 24) / 52));
        const m = Math.max(Math.abs(x), Math.abs(y));
        if (m > HALF - 520) H[k] = lerp(H[k], FAR_Z, smooth((m - (HALF - 520)) / 480));
      }
    }

    function hAt(x, y) {
      const fx = clamp((x + HALF) / STEP, 0, N - 1.001), fy = clamp((HALF - y) / STEP, 0, N - 1.001);
      const i = fx | 0, j = fy | 0, u = fx - i, v = fy - j, k = j * N + i;
      return (H[k] * (1 - u) + H[k + 1] * u) * (1 - v) + (H[k + N] * (1 - u) + H[k + N + 1] * u) * v;
    }
    function canopyAt(x, y) {
      const i = clamp(Math.round((x + HALF) / STEP), 0, N - 1), j = clamp(Math.round((HALF - y) / STEP), 0, N - 1);
      return canopy[j * N + i];
    }

    const T = {
      data, N, HALF, STEP, q, H, canopy, rw, ends, names, hAt, canopyAt,
      gnd: (x, y) => Math.max(hAt(x, y), 0),
      FAR_Z, FAR_COL,
      roads: data.roads.map((r) => ({ cls: r[0], bridge: r[1] & 1, pts: line(r[2], q) })),
      areas: data.areas.map((a) => ({ cls: data.area_classes[a[0]], pts: line(a[1], q) })),
      bnear: data.bnear.map((b) => ({ kind: b[0], h: b[1] / 10, pts: line(b[2], q) })),
      bfar: [],
      taxiways: data.taxiways.map((t) => line(t, q)),
      apron: data.apron.map((t) => line(t, q)),
      piers: data.piers.map((p) => ({ closed: p[0], pts: line(p[1], q) })),
      holds: [],
    };
    for (let k = 0; k < data.bfar.length; k += 6) {
      const b = data.bfar;
      T.bfar.push({ cx: b[k] * q, cy: b[k + 1] * q, w: b[k + 2] * q, d: b[k + 3] * q, ang: b[k + 4] * Math.PI / 180, h: b[k + 5] / 10 });
    }
    for (let k = 0; k < data.holds.length; k += 2) T.holds.push([data.holds[k] * q, data.holds[k + 1] * q]);
    return T;
  }

  function terrainMesh(gl, prog, T) {
    const { N, HALF, STEP, H } = T;
    const pos = new Float32Array(N * N * 3), nor = new Float32Array(N * N * 3);
    for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
      const k = j * N + i;
      pos[k * 3] = -HALF + i * STEP; pos[k * 3 + 1] = HALF - j * STEP; pos[k * 3 + 2] = H[k];
      const hl = H[j * N + Math.max(i - 1, 0)], hr = H[j * N + Math.min(i + 1, N - 1)];
      const hu = H[Math.max(j - 1, 0) * N + i], hd = H[Math.min(j + 1, N - 1) * N + i];
      // under water the carve is a cliff; keep the shore from lighting like one
      const damp = H[k] < 0.3 ? 0.25 : 1;
      let nx = (hl - hr) * damp, ny = (hd - hu) * damp, nz = 2 * STEP;
      const l = Math.hypot(nx, ny, nz);
      nor[k * 3] = nx / l; nor[k * 3 + 1] = ny / l; nor[k * 3 + 2] = nz / l;
    }
    const idx = new Uint32Array((N - 1) * (N - 1) * 6);
    let n = 0;
    for (let j = 0; j < N - 1; j++) for (let i = 0; i < N - 1; i++) {
      const a = j * N + i, b = a + 1, c = a + N, d = c + 1;
      idx[n++] = a; idx[n++] = c; idx[n++] = b; idx[n++] = b; idx[n++] = c; idx[n++] = d;
    }
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    G.attribs(gl, G.buffer(gl, pos), [[prog.a.aPos, 3, gl.FLOAT]]);
    G.attribs(gl, G.buffer(gl, nor), [[prog.a.aNor, 3, gl.FLOAT]]);
    G.buffer(gl, idx, gl.ELEMENT_ARRAY_BUFFER);
    gl.bindVertexArray(null);
    return { vao, count: n };
  }

  // ------------------------------------------------------- painted ground
  const AREA_FILL = {
    grass: 'rgba(131,158,90,0.85)', pitch: 'rgba(112,170,92,0.95)', farmland: 'rgba(168,160,104,0.8)',
    wetland: 'rgba(98,120,88,0.8)', sand: 'rgba(214,200,160,0.95)', paved: 'rgba(150,150,144,0.32)',
    wood: 'rgba(54,84,50,0.55)', airfield: 'rgba(128,156,86,0.92)', water: 'rgba(58,92,112,1)',
    golf: 'rgba(122,168,94,0.5)',
  };
  const ROAD_COL = ['#5a5c62', '#5a5c62', '#5e6066', '#62646a', '#66686c', '#6e6f70', '#7a7872', '#606268'];

  // Paint a north-up square of the world, `half` metres each way about the
  // origin, onto a size×size canvas. detail adds what only reads up close.
  function paintGround(T, size, half, detail) {
    const cv = document.createElement('canvas');
    cv.width = cv.height = size;
    const c = cv.getContext('2d');
    const s = size / (2 * half);
    const X = (x) => (x + half) * s, Y = (y) => (half - y) * s;
    const path = (pts, close) => {
      c.beginPath();
      for (let i = 0; i < pts.length; i++) {
        if (i) c.lineTo(X(pts[i][0]), Y(pts[i][1])); else c.moveTo(X(pts[i][0]), Y(pts[i][1]));
      }
      if (close) c.closePath();
    };

    // base: lawn -> forest floor by canopy, from a vertex-resolution image
    const { N, HALF, STEP, canopy, H } = T;
    const base = document.createElement('canvas');
    base.width = base.height = N;
    const bc = base.getContext('2d'), img = bc.createImageData(N, N), r = rng(7);
    for (let k = 0; k < N * N; k++) {
      const t = smooth(canopy[k] / 100 * 1.15), j = (r() - 0.5) * 9;
      img.data[k * 4] = lerp(122, 52, t) + j; img.data[k * 4 + 1] = lerp(144, 80, t) + j;
      img.data[k * 4 + 2] = lerp(84, 47, t) + j * 0.6; img.data[k * 4 + 3] = 255;
      if (H[k] < 0) { img.data[k * 4] = 60; img.data[k * 4 + 1] = 84; img.data[k * 4 + 2] = 86; }
    }
    bc.putImageData(img, 0, 0);
    c.imageSmoothingEnabled = true;
    c.imageSmoothingQuality = 'high';
    // vertex (i, j) is the centre of base pixel (i, j)
    const sx = (-half + HALF) / STEP + 0.5, sw = 2 * half / STEP;
    c.drawImage(base, sx, sx, sw, sw, 0, 0, size, size);

    for (const a of T.areas) { path(a.pts, true); c.fillStyle = AREA_FILL[a.cls]; c.fill(); }

    // pads under buildings, so a footprint on a slope never shows grass at its foot
    c.fillStyle = '#8a8680';
    for (const b of T.bnear) { path(b.pts, true); c.fill(); }
    for (const b of T.bfar) {
      c.save(); c.translate(X(b.cx), Y(b.cy)); c.rotate(-b.ang);
      c.fillRect(-b.w / 2 * s - 1, -b.d / 2 * s - 1, b.w * s + 2, b.d * s + 2); c.restore();
    }

    c.lineJoin = c.lineCap = 'round';
    for (const rd of T.roads) {
      path(rd.pts, false);
      c.strokeStyle = ROAD_COL[rd.cls];
      c.lineWidth = Math.max(ROAD_W[rd.cls] * s, 1.1);
      c.stroke();
    }
    if (detail) {                         // lane lines on the numbered roads
      c.lineCap = 'butt';
      c.strokeStyle = 'rgba(236,232,214,0.55)';
      c.lineWidth = Math.max(0.3 * s, 1);
      c.setLineDash([3 * s, 9 * s]);
      for (const rd of T.roads) if (rd.cls <= 4) { path(rd.pts, false); c.stroke(); }
      c.setLineDash([]);
      c.lineCap = 'round';
    }

    // the airfield's own pavement
    c.fillStyle = '#5c5e64';
    for (const a of T.apron) { path(a, true); c.fill(); }
    c.strokeStyle = '#5c5e64';
    c.lineWidth = Math.max(7.5 * s, 1.2);
    for (const t of T.taxiways) { path(t, false); c.stroke(); }
    const rw = T.rw, hw = rw.halfW + 0.8;
    path([[rw.a[0] - rw.uy * hw, rw.a[1] + rw.ux * hw], [rw.b[0] - rw.uy * hw, rw.b[1] + rw.ux * hw],
          [rw.b[0] + rw.uy * hw, rw.b[1] - rw.ux * hw], [rw.a[0] + rw.uy * hw, rw.a[1] - rw.ux * hw]], true);
    c.fillStyle = '#4a4c52'; c.fill();
    if (detail) {
      c.strokeStyle = '#d8b62c';
      c.lineWidth = Math.max(0.35 * s, 1);
      for (const t of T.taxiways) { path(t, false); c.stroke(); }
      c.lineWidth = Math.max(0.5 * s, 1.2);
      c.lineCap = 'butt';
      for (const h of T.holds) {          // hold bars lie parallel to the runway
        path([[h[0] - rw.ux * 5, h[1] - rw.uy * 5], [h[0] + rw.ux * 5, h[1] + rw.uy * 5]], false);
        c.stroke();
      }
    }

    // grain
    const nz = document.createElement('canvas');
    nz.width = nz.height = 256;
    const nc = nz.getContext('2d'), ni = nc.createImageData(256, 256), r2 = rng(11);
    for (let k = 0; k < 256 * 256; k++) {
      const v = 90 + r2() * 90;
      ni.data[k * 4] = ni.data[k * 4 + 1] = ni.data[k * 4 + 2] = v; ni.data[k * 4 + 3] = 255;
    }
    nc.putImageData(ni, 0, 0);
    c.globalCompositeOperation = 'overlay';
    c.globalAlpha = detail ? 0.28 : 0.2;
    c.fillStyle = c.createPattern(nz, 'repeat');
    c.fillRect(0, 0, size, size);
    c.globalAlpha = 1;
    c.globalCompositeOperation = 'source-over';
    return cv;
  }

  // Where no tree may stand: roads, buildings, pavement, open ground, the strip.
  function treeMask(T, size) {
    const cv = document.createElement('canvas');
    cv.width = cv.height = size;
    const c = cv.getContext('2d', { willReadFrequently: true });
    const half = T.HALF, s = size / (2 * half);
    const X = (x) => (x + half) * s, Y = (y) => (half - y) * s;
    const path = (pts, close) => {
      c.beginPath();
      for (let i = 0; i < pts.length; i++) {
        if (i) c.lineTo(X(pts[i][0]), Y(pts[i][1])); else c.moveTo(X(pts[i][0]), Y(pts[i][1]));
      }
      if (close) c.closePath();
    };
    c.fillStyle = '#000'; c.fillRect(0, 0, size, size);
    c.fillStyle = c.strokeStyle = '#fff';
    c.lineJoin = c.lineCap = 'round';
    const open = { grass: 1, pitch: 1, farmland: 1, sand: 1, water: 1 };
    for (const a of T.areas) if (open[a.cls]) { path(a.pts, true); c.fill(); }
    for (const rd of T.roads) {
      path(rd.pts, false);
      c.lineWidth = (ROAD_W[rd.cls] + (rd.cls === 6 ? 3 : 8)) * s;
      c.stroke();
    }
    c.lineWidth = 7 * s;
    for (const b of T.bnear) { path(b.pts, true); c.fill(); c.stroke(); }
    for (const b of T.bfar) {
      c.save(); c.translate(X(b.cx), Y(b.cy)); c.rotate(-b.ang);
      c.fillRect((-b.w / 2 - 4) * s, (-b.d / 2 - 4) * s, (b.w + 8) * s, (b.d + 8) * s); c.restore();
    }
    c.lineWidth = 12 * s;
    for (const a of T.apron) { path(a, true); c.fill(); c.stroke(); }
    c.lineWidth = 26 * s;
    for (const t of T.taxiways) { path(t, false); c.stroke(); }
    const rw = T.rw;                      // the strip: 32 m each side, 80 m past each end
    c.lineCap = 'butt';
    c.lineWidth = 64 * s;
    path([[rw.a[0] - rw.ux * 80, rw.a[1] - rw.uy * 80], [rw.b[0] + rw.ux * 80, rw.b[1] + rw.uy * 80]], false);
    c.stroke();
    const px = c.getImageData(0, 0, size, size).data;
    return (x, y) => {
      const i = (X(x) | 0), j = (Y(y) | 0);
      return i < 0 || j < 0 || i >= size || j >= size || px[(j * size + i) * 4] > 90;
    };
  }

  // ---------------------------------------------------------------- runway
  // Canvas x runs from the names[0] end to the names[1] end, y from the left
  // edge (landing names[0]) to the right.
  function runwayCanvas(T) {
    const W = 4096, Hh = 128;
    const cv = document.createElement('canvas');
    cv.width = W; cv.height = Hh;
    const c = cv.getContext('2d');
    const L = T.rw.len, wid = T.rw.halfW * 2;
    const sx = W / L, sy = Hh / wid;
    const r = rng(3);
    c.fillStyle = '#46484d'; c.fillRect(0, 0, W, Hh);
    const img = c.getImageData(0, 0, W, Hh);
    for (let k = 0; k < W * Hh; k++) {
      const j = (r() - 0.5) * 16;
      img.data[k * 4] += j; img.data[k * 4 + 1] += j; img.data[k * 4 + 2] += j;
    }
    c.putImageData(img, 0, 0);
    c.strokeStyle = 'rgba(24,24,26,0.5)';  // cracks
    c.lineWidth = 1;
    for (let k = 0; k < 90; k++) {
      let x = r() * W, y = r() * Hh;
      c.beginPath(); c.moveTo(x, y);
      for (let q = 0; q < 6; q++) { x += (r() - 0.3) * 50; y += (r() - 0.5) * 34; c.lineTo(x, y); }
      c.stroke();
    }
    c.fillStyle = 'rgba(238,238,232,0.92)';
    const rect = (x0, x1, y0, y1) => c.fillRect(Math.min(x0, x1) * sx, y0 * sy, Math.abs(x1 - x0) * sx, (y1 - y0) * sy);
    const mid = wid / 2;

    // one end: dir +1 draws the names[0] end (landing toward +x), -1 the other
    function end(e, dir) {
      const x = (d) => (dir > 0 ? d : L - d);          // metres from this end
      const thr = e.disp;
      // displaced portion: centreline arrows, then arrowheads, then the bar
      for (let d = 12; d + 30 < thr - 14; d += 42) {
        rect(x(d), x(d + 22), mid - 0.23, mid + 0.23);
        c.beginPath();
        c.moveTo(x(d + 30) * sx, mid * sy); c.lineTo(x(d + 21) * sx, (mid - 1.5) * sy); c.lineTo(x(d + 21) * sx, (mid + 1.5) * sy);
        c.fill();
      }
      for (const y of [wid * 0.2, wid * 0.5, wid * 0.8]) {
        c.beginPath();
        c.moveTo(x(thr - 2.2) * sx, y * sy); c.lineTo(x(thr - 9) * sx, (y - 1.6) * sy); c.lineTo(x(thr - 9) * sx, (y + 1.6) * sy);
        c.fill();
      }
      rect(x(thr - 1.5), x(thr + 1.5), 0, wid);
      let d = thr + 7;
      if (e.marking === 'nonprecision') {              // threshold stripes
        for (const y of [1.2, 4.0, wid - 5.5, wid - 2.7]) rect(x(d), x(d + 30), y, y + 1.5);
        d += 38;
      }
      // designation, read from the approach
      c.save();
      c.translate(x(d + 6.5) * sx, mid * sy);
      c.rotate(dir > 0 ? Math.PI / 2 : -Math.PI / 2);
      c.scale(sy, sx);                                  // glyph x is across, y along
      c.font = '700 13px "Arial Narrow", "Helvetica Neue", Arial, sans-serif';
      c.textAlign = 'center'; c.textBaseline = 'middle';
      c.fillText(e.name, 0, 0.6);
      c.restore();
      return d + 20;
    }
    const a0 = end(T.ends[T.names[0]], 1), a1 = L - end(T.ends[T.names[1]], -1);
    for (let d = a0; d + 36 < a1; d += 61) rect(d, d + 36.6, mid - 0.23, mid + 0.23);
    return cv;
  }

  function runwayMesh(gl, prog, T) {
    const rw = T.rw, SEG = 40;
    const pos = new Float32Array((SEG + 1) * 2 * 3), uv = new Float32Array((SEG + 1) * 2 * 2);
    const idx = new Uint16Array(SEG * 6);
    for (let k = 0; k <= SEG; k++) {
      const t = k / SEG, cx = lerp(rw.a[0], rw.b[0], t), cy = lerp(rw.a[1], rw.b[1], t);
      const z = lerp(rw.za, rw.zb, t) + 0.1;
      for (let side = 0; side < 2; side++) {
        const sgn = side ? -1 : 1, v = k * 2 + side;        // left edge first
        pos[v * 3] = cx - rw.uy * rw.halfW * sgn; pos[v * 3 + 1] = cy + rw.ux * rw.halfW * sgn; pos[v * 3 + 2] = z;
        uv[v * 2] = t; uv[v * 2 + 1] = side;
      }
      if (k < SEG) idx.set([k * 2, k * 2 + 1, k * 2 + 2, k * 2 + 2, k * 2 + 1, k * 2 + 3], k * 6);
    }
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    G.attribs(gl, G.buffer(gl, pos), [[prog.a.aPos, 3, gl.FLOAT]]);
    G.attribs(gl, G.buffer(gl, uv), [[prog.a.aUV, 2, gl.FLOAT]]);
    G.buffer(gl, idx, gl.ELEMENT_ARRAY_BUFFER);
    gl.bindVertexArray(null);
    return { vao, count: SEG * 6 };
  }

  // ------------------------------------------------------------- buildings
  const WALLS = [[228, 222, 210], [216, 208, 192], [200, 194, 186], [180, 164, 150], [164, 124, 104],
                 [234, 234, 230], [192, 200, 206], [156, 146, 136], [206, 190, 160]];
  const ROOFS = [[94, 90, 88], [72, 74, 80], [112, 86, 72], [86, 80, 74], [122, 118, 114], [64, 70, 66]];

  // rectangle centred (cx, cy), long side w along ang; gable ridge along the long side
  function house(mb, T, cx, cy, w, d, ang, h, seed, hangar, gable) {
    const ex = [Math.cos(ang), Math.sin(ang)], ey = [-ex[1], ex[0]];
    const hw = w / 2, hd = d / 2;
    let z0 = 1e9;
    for (const [a, b] of [[-hw, -hd], [hw, -hd], [hw, hd], [-hw, hd]]) {
      z0 = Math.min(z0, T.gnd(cx + ex[0] * a + ey[0] * b, cy + ex[1] * a + ey[1] * b));
    }
    const zt = z0 + h;
    z0 -= 0.5;
    const wall = hangar ? [206, 210, 212] : WALLS[seed % WALLS.length];
    const roof = hangar ? [168, 174, 178] : ROOFS[(seed >> 3) % ROOFS.length];
    const P = (a, b, z) => [cx + ex[0] * a + ey[0] * b, cy + ex[1] * a + ey[1] * b, z];
    if (!gable) {
      mb.box([cx, cy, 0], ex, ey, -hw, hw, -hd, hd, z0, zt, wall, roof);
      return;
    }
    const z1 = z0 + 0.5 + h * (hangar ? 0.74 : 0.66), z2 = zt;
    mb.quad(P(-hw, -hd, z0), P(hw, -hd, z0), P(hw, -hd, z1), P(-hw, -hd, z1), wall);
    mb.quad(P(hw, -hd, z0), P(hw, hd, z0), P(hw, hd, z1), P(hw, -hd, z1), wall);
    mb.quad(P(hw, hd, z0), P(-hw, hd, z0), P(-hw, hd, z1), P(hw, hd, z1), wall);
    mb.quad(P(-hw, hd, z0), P(-hw, -hd, z0), P(-hw, -hd, z1), P(-hw, hd, z1), wall);
    mb.quad(P(-hw, -hd, z1), P(hw, -hd, z1), P(hw, 0, z2), P(-hw, 0, z2), roof);
    mb.quad(P(hw, hd, z1), P(-hw, hd, z1), P(-hw, 0, z2), P(hw, 0, z2), roof);
    mb.tri(P(hw, -hd, z1), P(hw, hd, z1), P(hw, 0, z2), wall);
    mb.tri(P(-hw, hd, z1), P(-hw, -hd, z1), P(-hw, 0, z2), wall);
  }

  function buildings(mb, T) {
    let seed = 1;
    for (const b of T.bnear) {
      seed = (seed * 1103515245 + 12345) >>> 0;
      let p = b.pts.slice();
      if (p.length > 1 && p[0][0] === p[p.length - 1][0] && p[0][1] === p[p.length - 1][1]) p.pop();
      if (p.length < 3) continue;
      let area = 0;
      for (let i = 0; i < p.length; i++) { const a = p[i], c = p[(i + 1) % p.length]; area += a[0] * c[1] - c[0] * a[1]; }
      if (area < 0) p.reverse();
      if (p.length === 4) {               // a rectangle: give it a pitched roof
        const e0 = Math.hypot(p[1][0] - p[0][0], p[1][1] - p[0][1]), e1 = Math.hypot(p[2][0] - p[1][0], p[2][1] - p[1][1]);
        const long = e0 >= e1 ? [p[1][0] - p[0][0], p[1][1] - p[0][1]] : [p[2][0] - p[1][0], p[2][1] - p[1][1]];
        const cx = (p[0][0] + p[1][0] + p[2][0] + p[3][0]) / 4, cy = (p[0][1] + p[1][1] + p[2][1] + p[3][1]) / 4;
        house(mb, T, cx, cy, Math.max(e0, e1), Math.min(e0, e1), Math.atan2(long[1], long[0]), b.h, seed >>> 8, b.kind === 1, true);
        continue;
      }
      let z0 = 1e9;
      for (const q of p) z0 = Math.min(z0, T.gnd(q[0], q[1]));
      const zt = z0 + b.h;
      z0 -= 0.5;
      const wall = b.kind === 1 ? [206, 210, 212] : WALLS[(seed >>> 8) % WALLS.length];
      const roof = b.kind === 1 ? [168, 174, 178] : ROOFS[(seed >>> 11) % ROOFS.length];
      for (let i = 0; i < p.length; i++) {
        const a = p[i], c = p[(i + 1) % p.length];
        mb.quad([a[0], a[1], z0], [c[0], c[1], z0], [c[0], c[1], zt], [a[0], a[1], zt], wall);
      }
      const tri = G.triangulate(p);
      for (let i = 0; i < tri.length; i += 3) {
        const a = p[tri[i]], c = p[tri[i + 1]], d = p[tri[i + 2]];
        mb.tri([a[0], a[1], zt], [c[0], c[1], zt], [d[0], d[1], zt], roof);
      }
    }
    for (const b of T.bfar) {
      seed = (seed * 1103515245 + 12345) >>> 0;
      house(mb, T, b.cx, b.cy, b.w, b.d, b.ang, b.h, seed >>> 8, false, b.d <= 15);
    }
  }

  // ------------------------------------------------- piers, bridges, lights
  function ribbon(mb, pts, z, width, col, skirt) {
    for (let i = 0; i + 1 < pts.length; i++) {
      const a = pts[i], b = pts[i + 1];
      let dx = b[0] - a[0], dy = b[1] - a[1];
      const l = Math.hypot(dx, dy);
      if (l < 0.05) continue;
      dx /= l; dy /= l;
      const nx = -dy * width / 2, ny = dx * width / 2, za = z(a), zb = z(b);
      // run each piece a little long so bends close up
      const ax = a[0] - dx * width * 0.25, ay = a[1] - dy * width * 0.25, bx = b[0] + dx * width * 0.25, by = b[1] + dy * width * 0.25;
      const p0 = [ax - nx, ay - ny, za], p1 = [bx - nx, by - ny, zb], p2 = [bx + nx, by + ny, zb], p3 = [ax + nx, ay + ny, za];
      mb.quad(p0, p1, p2, p3, col);
      if (skirt) {
        const d = (p) => [p[0], p[1], p[2] - skirt];
        const side = [col[0] * 0.8, col[1] * 0.8, col[2] * 0.8];
        mb.quad(d(p0), d(p1), p1, p0, side);
        mb.quad(d(p2), d(p3), p3, p2, side);
      }
    }
  }

  function furniture(mb, T) {
    // piers
    const wood = [150, 132, 104];
    for (const p of T.piers) {
      if (p.closed && p.pts.length > 3) {
        const q = p.pts.slice(0, -1), tri = G.triangulate(q);
        for (let i = 0; i < tri.length; i += 3) {
          const a = q[tri[i]], b = q[tri[i + 1]], c = q[tri[i + 2]];
          mb.tri([a[0], a[1], 0.8], [b[0], b[1], 0.8], [c[0], c[1], 0.8], wood);
        }
      } else ribbon(mb, p.pts, () => 0.8, 2.2, wood, 0);
    }
    // bridges: a level deck 5 m over the water that meets the banks
    const deckZ = (p) => Math.max(T.hAt(p[0], p[1]) + 0.3, 5);
    for (const rd of T.roads) {
      if (!rd.bridge) continue;
      const w = ROAD_W[rd.cls] + 1.5;
      ribbon(mb, rd.pts, deckZ, w, [98, 100, 104], 1.1);
      let run = 0;
      for (let i = 0; i + 1 < rd.pts.length; i++) {
        const a = rd.pts[i], b = rd.pts[i + 1], l = Math.hypot(b[0] - a[0], b[1] - a[1]);
        for (let d = 45 - run; d < l; d += 45) {
          const x = lerp(a[0], b[0], d / l), y = lerp(a[1], b[1], d / l);
          if (T.hAt(x, y) < 0) {
            const ex = [(b[0] - a[0]) / l, (b[1] - a[1]) / l];
            mb.box([x, y, 0], ex, [-ex[1], ex[0]], -0.8, 0.8, -w * 0.32, w * 0.32, -1.5, deckZ([x, y]) - 1.1, [150, 150, 146]);
          }
        }
        run = (run + l) % 45;
      }
    }
    // runway edge lights (LIRL), every 200 ft, and the threshold / end lights
    const rw = T.rw, E = [1, 0], N_ = [0, 1];
    const lamp = (x, y, col) => mb.box([x, y, rw.z(x, y)], E, N_, -0.22, 0.22, -0.22, 0.22, 0.1, 0.55, col.concat(0));
    const off = rw.halfW + 3;
    for (let d = 0; d <= rw.len + 1; d += 200 * FT) {
      for (const sgn of [1, -1]) {
        lamp(rw.a[0] + rw.ux * d - rw.uy * off * sgn, rw.a[1] + rw.uy * d + rw.ux * off * sgn, [255, 250, 225]);
      }
    }
    for (const nm of T.names) {
      const e = T.ends[nm];
      for (let k = -2; k <= 2; k++) {
        if (k === 0) continue;
        const o = k * (rw.halfW + 1) / 2;
        lamp(e.thr[0] + e.l[0] * o, e.thr[1] + e.l[1] * o, [70, 255, 120]);
        lamp(e.app[0] + e.l[0] * o - e.u[0] * 2, e.app[1] + e.l[1] * o - e.u[1] * 2, [255, 60, 50]);
      }
      // PAPI housings — position approximate: abeam a point ~75 m past the threshold
      e.papi = [];
      const sgn = e.papiSide === 'L' ? 1 : -1;
      for (let k = 0; k < 2; k++) {
        const o = (rw.halfW + 9 + k * 5) * sgn;
        const x = e.thr[0] + e.u[0] * 75 + e.l[0] * o, y = e.thr[1] + e.u[1] * 75 + e.l[1] * o, z = rw.z(x, y);
        mb.box([x, y, z], e.u, e.l, -0.5, 0.5, -0.6, 0.6, 0, 0.75, [60, 62, 66]);
        e.papi.push([x - e.u[0] * 0.55, y - e.u[1] * 0.55, z + 0.5]);
      }
      e.aim = [e.thr[0] + e.u[0] * 75, e.thr[1] + e.u[1] * 75, rw.z(e.thr[0], e.thr[1])];
      // FAA-listed obstructions: a pole of the listed height where it is listed
      e.obst = e.obstructions.map((o) => {
        const s = o.side === 'L' ? 1 : -1;
        const x = e.app[0] - e.u[0] * o.dist_ft * FT + e.l[0] * o.offset_ft * FT * s;
        const y = e.app[1] - e.u[1] * o.dist_ft * FT + e.l[1] * o.offset_ft * FT * s;
        const z = T.gnd(x, y), top = z + o.height_ft * FT;
        mb.box([x, y, 0], E, N_, -0.5, 0.5, -0.5, 0.5, z, top, [230, 70, 60, 0]);
        return { x, y, z: top, text: o.what + ' ' + o.height_ft + ' ft' };
      });
    }
    // masts OSM gives a height for
    T.masts = (T.data.masts || []).map(([x, y, h]) => {
      const z = T.gnd(x, y);
      for (let k = 0; k < 7; k++) {
        mb.box([x, y, 0], E, N_, -0.7, 0.7, -0.7, 0.7, z + h * k / 7, z + h * (k + 1) / 7, k % 2 ? [240, 240, 236] : [214, 70, 50]);
      }
      return { x, y, z: z + h, text: 'mast ' + Math.round(h / FT) + ' ft AGL' };
    });
    // the ground beyond the box, out to the haze
    const R = 42000, Hh = T.HALF, c = FAR_COL, z = FAR_Z;
    const quad = (x0, y0, x1, y1) => mb.quad([x0, y0, z], [x1, y0, z], [x1, y1, z], [x0, y1, z], c);
    quad(-R, Hh, R, R); quad(-R, -R, R, -Hh); quad(-R, -Hh, -Hh, Hh); quad(Hh, -Hh, R, Hh);
  }

  // ------------------------------------------------------------------ trees
  const ICO = (function () {
    const t = (1 + Math.sqrt(5)) / 2;
    const v = [[-1, t, 0], [1, t, 0], [-1, -t, 0], [1, -t, 0], [0, -1, t], [0, 1, t], [0, -1, -t], [0, 1, -t],
               [t, 0, -1], [t, 0, 1], [-t, 0, -1], [-t, 0, 1]].map((p) => { const l = Math.hypot(p[0], p[1], p[2]); return [p[0] / l, p[1] / l, p[2] / l]; });
    const f = [0, 11, 5, 0, 5, 1, 0, 1, 7, 0, 7, 10, 0, 10, 11, 1, 5, 9, 5, 11, 4, 11, 10, 2, 10, 7, 6, 7, 1, 8,
               3, 9, 4, 3, 4, 2, 3, 2, 6, 3, 6, 8, 3, 8, 9, 4, 9, 5, 2, 4, 11, 6, 2, 10, 8, 6, 7, 9, 8, 1];
    return { v, f };
  })();

  // unit tree: crown radius 1 about the z axis, total height 1
  function treeUnit(trunk) {
    const pos = [], nor = [], idx = [], r = rng(trunk ? 21 : 22);
    const zc = trunk ? 0.6 : 0.42, zr = trunk ? 0.4 : 0.58;
    for (const p of ICO.v) {
      const j = 0.86 + r() * 0.24;
      pos.push(p[0] * j, p[1] * j, zc + p[2] * zr * j, 0);
      nor.push(p[0], p[1], p[2]);
    }
    idx.push(...ICO.f);
    if (trunk) {
      const b = pos.length / 4;
      for (let k = 0; k < 5; k++) {
        const a = k / 5 * Math.PI * 2, c = Math.cos(a), s = Math.sin(a);
        pos.push(c * 0.07, s * 0.07, 0, 1, c * 0.055, s * 0.055, 0.34, 1);
        nor.push(c, s, 0, c, s, 0);
      }
      for (let k = 0; k < 5; k++) {
        const a = b + k * 2, n = b + ((k + 1) % 5) * 2;
        idx.push(a, n, a + 1, n, n + 1, a + 1);
      }
    }
    return { pos: new Float32Array(pos), nor: new Float32Array(nor), idx: new Uint16Array(idx) };
  }

  // -> { near: Float32Array, far: Float32Array } of 9-float instances:
  //    x y z · radius height yaw · r g b
  function scatterTrees(T, blocked, lite) {
    const { N, HALF, STEP, canopy } = T;
    const NEAR_R = lite ? 850 : 1350, K = lite ? 3 : 4, SKIP = lite ? 2 : 1;
    const near = [], far = [], r = rng(99);
    const tint = () => {
      const g = r(), d = r();
      return [0.16 + 0.1 * g + 0.04 * d, 0.30 + 0.12 * g, 0.11 + 0.05 * d];
    };
    for (let j = 0; j < N - 1; j++) for (let i = 0; i < N - 1; i++) {
      const k = j * N + i;
      const c = (canopy[k] + canopy[k + 1] + canopy[k + N] + canopy[k + N + 1]) / 4;
      const x0 = -HALF + i * STEP, y0 = HALF - (j + 1) * STEP;
      const cx = x0 + STEP / 2, cy = y0 + STEP / 2;
      if (c < 10 || Math.max(Math.abs(cx), Math.abs(cy)) > HALF - 140) { r(); continue; }
      if (Math.hypot(cx, cy) < NEAR_R) {
        for (let q = 0; q < K; q++) {
          const x = x0 + r() * STEP, y = y0 + r() * STEP, pick = r(), sz = r(), yaw = r() * 6.283;
          if (pick > c / 100 * 0.95 || blocked(x, y)) continue;
          const z = T.hAt(x, y);
          if (z < 0.35) continue;
          near.push(x, y, z - 0.3, 4.6 + sz * 3, 15 + sz * 9 + c * 0.05, yaw, ...tint());
        }
      } else {
        if ((i % SKIP) || (j % SKIP)) { r(); continue; }
        const x = cx + (r() - 0.5) * STEP * SKIP * 0.8, y = cy + (r() - 0.5) * STEP * SKIP * 0.8, pick = r(), sz = r();
        if (pick > c / 100 * 1.05 || blocked(x, y)) continue;
        const z = T.hAt(x, y);
        if (z < 0.35) continue;
        far.push(x, y, z - 1, (9 + sz * 5) * (SKIP > 1 ? 1.7 : 1), 17 + sz * 9, r() * 6.283, ...tint());
      }
    }
    return { near: new Float32Array(near), far: new Float32Array(far) };
  }

  function treeVAO(gl, prog, unit, inst) {
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    G.attribs(gl, G.buffer(gl, unit.pos), [[prog.a.aPos, 4, gl.FLOAT]]);
    G.attribs(gl, G.buffer(gl, unit.nor), [[prog.a.aNor, 3, gl.FLOAT]]);
    G.attribs(gl, inst, [[prog.a.iPos, 3, gl.FLOAT, false, 36, 0, 1], [prog.a.iDim, 3, gl.FLOAT, false, 36, 12, 1],
                         [prog.a.iTint, 3, gl.FLOAT, false, 36, 24, 1]]);
    G.buffer(gl, unit.idx, gl.ELEMENT_ARRAY_BUFFER);
    gl.bindVertexArray(null);
    return vao;
  }

  // --------------------------------------------------------------- aircraft
  // A generic high-wing single, nose +x, left +y, wheels at z = 0. Metres.
  function aircraft(mb) {
    const O = [0, 0, 0], X = [1, 0, 0], Y = [0, 1, 0];
    const white = [244, 244, 240], blue = [52, 112, 200], glass = [36, 48, 62], dark = [50, 52, 56];
    const zb = 0.75;                                   // belly height
    mb.box(O, X, Y, -1.3, 1.5, -0.56, 0.56, zb, zb + 0.62, white, white, true);       // cabin, lower
    mb.box(O, X, Y, -1.1, 1.25, -0.52, 0.52, zb + 0.62, zb + 1.18, glass, white);     // windows
    mb.box(O, X, Y, 1.5, 2.35, -0.48, 0.48, zb + 0.05, zb + 0.72, white, white, true); // cowl
    mb.box(O, X, Y, 2.35, 2.55, -0.12, 0.12, zb + 0.28, zb + 0.52, dark);             // spinner
    mb.box(O, X, Y, 2.5, 2.56, -0.95, 0.95, zb + 0.36, zb + 0.44, dark);              // prop
    const P = (x, y, z) => [x, y, z];
    mb.hexa([P(-5.3, -0.1, zb + 0.55), P(-1.3, -0.56, zb), P(-1.3, 0.56, zb), P(-5.3, 0.1, zb + 0.55),    // tail cone
             P(-5.3, -0.1, zb + 0.9), P(-1.3, -0.5, zb + 1.1), P(-1.3, 0.5, zb + 1.1), P(-5.3, 0.1, zb + 0.9)], white, white, true);
    mb.box(O, X, Y, -0.15, 1.45, -5.5, 5.5, zb + 1.18, zb + 1.32, white, white, true);  // wing
    mb.box(O, X, Y, 0.2, 1.1, -5.52, -4.6, zb + 1.185, zb + 1.325, blue, blue, true);
    mb.box(O, X, Y, 0.2, 1.1, 4.6, 5.52, zb + 1.185, zb + 1.325, blue, blue, true);
    mb.box(O, X, Y, -5.35, -4.45, -1.75, 1.75, zb + 0.72, zb + 0.8, white, white, true); // stabiliser
    mb.hexa([P(-5.35, -0.05, zb + 0.85), P(-4.1, -0.05, zb + 0.85), P(-4.1, 0.05, zb + 0.85), P(-5.35, 0.05, zb + 0.85),
             P(-5.5, -0.05, zb + 2.25), P(-4.95, -0.05, zb + 2.25), P(-4.95, 0.05, zb + 2.25), P(-5.5, 0.05, zb + 2.25)], blue, blue);
    for (const y of [-1.15, 1.15]) {                   // mains
      mb.box(O, X, Y, 0.05, 0.55, y - 0.09, y + 0.09, 0, 0.5, dark, dark, true);
      mb.box(O, X, Y, 0.22, 0.38, Math.min(y, y * 0.45), Math.max(y, y * 0.45), 0.42, zb + 0.05, white, white, true);
    }
    mb.box(O, X, Y, 1.75, 2.15, -0.07, 0.07, 0, 0.42, dark, dark, true);                // nose wheel
    mb.box(O, X, Y, 1.9, 2.0, -0.04, 0.04, 0.4, zb + 0.1, white, white, true);
  }

  return {
    prepare, terrainMesh, paintGround, treeMask, runwayCanvas, runwayMesh,
    buildings, furniture, treeUnit, scatterTrees, treeVAO, aircraft, ROAD_W,
  };
})();
