// Pattern vs Weather (patternwx.html) — KANP traffic per hour beside the
// KNAK METAR for that hour, and the tracks flown around the field. Reads two
// documents on the patternwx-data branch (scripts/build_patternwx.py via
// .github/workflows/patternwx.yml; shapes in the script's docstring):
// patternwx.json (one row per hour) and tracks.json (every arrival, circuit
// and climb-out cut from the snapshots, with its measurements), loaded
// second. localStorage `kanp_patternwx_base` overrides the base.
//
// Every chart is cross-filtered: a selection (a rose cell, a bar) narrows
// every other chart, the map and the hours table, never its own chart. The
// findings follow the range / days / hours chips only — they compare
// conditions, so a condition filter would empty their other side. "vs usual"
// compares a bin's total to what the same hours would have held on average:
// the mean for that local hour of day, weekday vs weekend/holiday, over the
// selected range and hours — so time of day and day of week drop out.

(() => {
  'use strict';

  const DEFAULT_BASE = 'https://raw.githubusercontent.com/nuvig/nuvig.github.io/patternwx-data';
  const base = () => localStorage.getItem('kanp_patternwx_base')
    || (SITE.tracker && SITE.tracker.patternwxBase) || DEFAULT_BASE;
  const TZ = (SITE.weather && SITE.weather.timeZone) || 'America/New_York';
  const AXIS = SITE.tracker.runway.axisTrue;          // landing direction on names[0], °true
  const RWY = SITE.tracker.runway.names;              // ['12', '30']
  const UI_KEY = 'patternwx_ui';

  const MIN_ROSE = 3;   // hours in a rose cell before it is coloured
  const MIN_RWY = 4;    // ops in a rose cell before its runway share is coloured
  const MIN_BAR = 5;    // hours behind a bar before it is drawn solid

  const SECT = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE',
                'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
  const BANDS = [[0, 0, 'calm'], [1, 5, '1–5'], [6, 10, '6–10'], [11, 15, '11–15'],
                 [16, 20, '16–20'], [21, 999, '21+']];

  const METRIC = {
    o: { chip: 'Ops', unit: 'ops' },
    l: { chip: 'Laps', unit: 'laps' },
    n: { chip: 'Aircraft', unit: 'aircraft' },
  };

  const between = (v, lo, hi) => v != null && v >= lo && v < hi;
  const DIMS = [
    { id: 'ws', name: 'Wind', unit: 'kt', bins: [
      ['calm', r => r.ws === 0], ['1–5', r => between(r.ws, 1, 6)], ['6–10', r => between(r.ws, 6, 11)],
      ['11–15', r => between(r.ws, 11, 16)], ['16–20', r => between(r.ws, 16, 21)], ['21+', r => r.ws >= 21]] },
    { id: 'wg', name: 'Gust', unit: 'kt', bins: [
      ['none', r => r.wg == null], ['<20', r => between(r.wg, 0, 20)],
      ['20–24', r => between(r.wg, 20, 25)], ['25+', r => r.wg >= 25]] },
    { id: 'xw', name: 'Crosswind', unit: 'kt', bins: [
      ['0–4', r => between(r.xw, 0, 4.5)], ['5–9', r => between(r.xw, 4.5, 9.5)],
      ['10–14', r => between(r.xw, 9.5, 14.5)], ['15+', r => r.xw != null && r.xw >= 14.5]] },
    { id: 'cig', name: 'Ceiling', unit: 'ft AGL', bins: [
      ['none', r => r.cig == null], ['5k+', r => r.cig >= 5000], ['3–5k', r => between(r.cig, 3000, 5000)],
      ['2–3k', r => between(r.cig, 2000, 3000)], ['1–2k', r => between(r.cig, 1000, 2000)],
      ['<1k', r => between(r.cig, 0, 1000)]] },
    { id: 'vis', name: 'Visibility', unit: 'SM', bins: [
      ['10', r => r.vis >= 10], ['6–9', r => between(r.vis, 6, 10)],
      ['3–5', r => between(r.vis, 3, 6)], ['<3', r => between(r.vis, 0, 3)]] },
    { id: 'cat', name: 'Category', unit: '', bins: [
      ['VFR', r => r.cat === 'VFR'], ['MVFR', r => r.cat === 'MVFR'],
      ['IFR', r => r.cat === 'IFR'], ['LIFR', r => r.cat === 'LIFR']] },
    { id: 'tf', name: 'Temperature', unit: '°F', bins: [
      ['<32', r => between(r.tf, -99, 32)], ['32–49', r => between(r.tf, 32, 50)],
      ['50–69', r => between(r.tf, 50, 70)], ['70–84', r => between(r.tf, 70, 85)],
      ['85+', r => r.tf >= 85]] },
    { id: 'pcp', name: 'Weather', unit: 'METAR', bins: [
      ['none', r => r.pcp === ''], ['RA/DZ', r => r.pcp === 'RA'], ['SN/PL', r => r.pcp === 'SN'],
      ['BR/FG', r => r.pcp === 'BR']] },
  ];
  const DIM = Object.fromEntries(DIMS.map(d => [d.id, d]));

  const ui = Object.assign({ metric: 'o', scale: 'abs', hours: 'day', days: 'all', range: 'all', sort: 'o',
    mk: 'cad', mr: 'all', mc: 'rwy' },
    (() => { try { return JSON.parse(localStorage.getItem(UI_KEY)) || {}; } catch { return {}; } })());
  const sel = {};        // dim id (or 'rose') → bin index (or rose key)
  let DOC = null, ROWS = [];
  let TRK = null, PIECES = [], trkErr = null;
  const rose = { main: null, rwy: null };

  // ---------------------------------------------------------------- data
  const dtf = new Intl.DateTimeFormat('en-CA', {
    timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' });
  function localParts(t) {
    const p = {};
    for (const x of dtf.formatToParts(new Date(t * 1000))) p[x.type] = x.value;
    return { date: `${p.year}-${p.month}-${p.day}`, hr: +p.hour % 24 };
  }

  function category(cig, vis) {
    const c = cig == null ? 1e9 : cig, v = vis == null ? 10 : vis;
    if (c < 500 || v < 1) return 'LIFR';
    if (c < 1000 || v < 3) return 'IFR';
    if (c <= 3000 || v <= 5) return 'MVFR';
    return 'VFR';
  }

  function precip(wx) {
    if (!wx) return '';
    if (/SN|PL|IC|GS|GR|SG/.test(wx)) return 'SN';
    if (/RA|DZ|UP|TS/.test(wx)) return 'RA';           // KNAK reports no TS; any would ride with rain
    if (/FG|BR|HZ|FU/.test(wx)) return 'BR';          // haze and smoke ride with mist
    return '';
  }

  function roseKey(r) {
    if (r.ws === 0) return 'c';
    if (r.wd == null) return null;                     // VRB: no direction to draw
    const s = Math.round(r.wd / 22.5) % 16;
    const b = BANDS.findIndex(([lo, hi]) => r.ws >= lo && r.ws <= hi);
    return `${s}:${b}`;
  }

  function prep(doc) {
    const ix = {};
    doc.cols.forEach((c, i) => { ix[c] = i; });
    return doc.rows.map(a => {
      const r = {};
      for (const c of doc.cols) r[c] = a[ix[c]];
      const lp = localParts(r.t);
      r.date = lp.date;
      r.hr = lp.hr;
      r.we = (doc.days[r.date] || 'wk') !== 'wk';
      r.xw = r.ws === 0 ? 0 : r.wd == null ? null
        : Math.abs(r.ws * Math.sin((r.wd - AXIS) * Math.PI / 180));
      r.cat = category(r.cig, r.vis);
      r.pcp = precip(r.wx);
      r.rose = roseKey(r);
      r.bin = {};
      for (const d of DIMS) r.bin[d.id] = d.bins.findIndex(b => b[1](r));
      return r;
    });
  }

  // ---------------------------------------------------------------- slicing
  function scope() {
    const newest = ROWS.length ? ROWS[ROWS.length - 1].t : 0;
    const since = ui.range === 'all' ? -Infinity : newest - (+ui.range) * 86400;
    return ROWS.filter(r => r.t >= since
      && (ui.hours === 'all' || r.sun > 0)
      && (ui.days === 'all' || (ui.days === 'we') === r.we));
  }

  // mean of the metric per (weekday/weekend, local hour) over the scope
  function baseline(rows) {
    const s = [new Array(24).fill(0), new Array(24).fill(0)];
    const n = [new Array(24).fill(0), new Array(24).fill(0)];
    for (const r of rows) { s[+r.we][r.hr] += r[ui.metric]; n[+r.we][r.hr]++; }
    return s.map((row, g) => row.map((v, h) => n[g][h] ? v / n[g][h] : 0));
  }

  function passes(r, except) {
    for (const k in sel) {
      if (k === except) continue;
      if (k === 'rose' ? r.rose !== sel.rose : r.bin[k] !== sel[k]) return false;
    }
    return true;
  }

  function agg(rows, E) {
    const a = { n: 0, sum: 0, exp: 0, ops: 0, r12: 0, r30: 0 };
    for (const r of rows) {
      a.n++;
      a.sum += r[ui.metric];
      if (E) a.exp += E[+r.we][r.hr];
      a.ops += r.o;
      a.r12 += r.r12;
      a.r30 += r.r30;
    }
    return a;
  }

  const value = a => !a || !a.n ? null
    : ui.scale === 'abs' ? a.sum / a.n
      : a.exp > 0 ? a.sum / a.exp - 1 : null;

  function fmt(v) {
    if (v == null) return '—';
    if (ui.scale === 'abs') return v >= 10 ? v.toFixed(0) : v.toFixed(1);
    const p = Math.round(v * 100);
    return (p > 0 ? '+' : p < 0 ? '−' : '') + Math.abs(p) + '%';
  }
  const unitLabel = () => ui.scale === 'abs' ? `${METRIC[ui.metric].unit} / hr` : 'vs usual';
  const n0 = v => Math.round(v).toLocaleString();
  const nk = v => v >= 1000 ? (v / 1000).toFixed(1).replace(/\.0$/, '') + 'k' : String(v);

  // ---------------------------------------------------------------- colour
  const hex = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16));
  function lerpStops(stops, t) {
    t = Math.max(0, Math.min(1, t));
    const f = t * (stops.length - 1), i = Math.min(stops.length - 2, Math.floor(f)), u = f - i;
    const a = hex(stops[i]), b = hex(stops[i + 1]);
    return `rgb(${a.map((x, k) => Math.round(x + (b[k] - x) * u)).join(',')})`;
  }
  // sequential blue, dark (near the surface) → light; diverging pairs with a grey middle
  const SEQ = ['#10284a', '#0e3d7e', '#1757ac', '#2370cd', '#338ced', '#6aabf1', '#9dc8f7', '#cce3fd'];
  const DIV_REL = ['#eb6263', '#a24a4b', '#383838', '#2a63a6', '#338ced'];    // below ↔ above usual
  const DIV_RWY = ['#338ced', '#2a63a6', '#383838', '#a8501f', '#e76624'];    // RWY 12 ↔ RWY 30
  const EMPTY = '#1f1f1f';
  const SURFACE = '#1a1a1a';

  // ---------------------------------------------------------------- roses
  function geom(cv) {
    const W = Math.min(cv.parentElement.clientWidth, 440);
    const R = W / 2 - 30;
    return { W, cx: W / 2, cy: W / 2, R, r0: R * 0.14, ring: (R - R * 0.14) / 5 };
  }
  const ang = deg => (deg - 90) * Math.PI / 180;

  function cellPath(ctx, g, key) {
    ctx.beginPath();
    if (key === 'c') { ctx.arc(g.cx, g.cy, g.r0, 0, 2 * Math.PI); return; }
    const [s, b] = key.split(':').map(Number);
    const a0 = ang(s * 22.5 - 11.25), a1 = ang(s * 22.5 + 11.25);
    const ri = g.r0 + (b - 1) * g.ring, ro = g.r0 + b * g.ring;
    ctx.arc(g.cx, g.cy, ro, a0, a1);
    ctx.arc(g.cx, g.cy, ri, a1, a0, true);
    ctx.closePath();
  }

  function keyAt(g, x, y) {
    const dx = x - g.cx, dy = y - g.cy, r = Math.hypot(dx, dy);
    if (r <= g.r0) return 'c';
    if (r > g.R) return null;
    const b = Math.max(1, Math.min(5, Math.ceil((r - g.r0) / g.ring)));
    const th = (Math.atan2(dx, -dy) * 180 / Math.PI + 360) % 360;
    return `${Math.round(th / 22.5) % 16}:${b}`;
  }

  const ALL_KEYS = ['c'];
  for (let s = 0; s < 16; s++) for (let b = 1; b <= 5; b++) ALL_KEYS.push(`${s}:${b}`);

  function drawRose(cv, cells, colour) {
    const g = geom(cv);
    const dpr = window.devicePixelRatio || 1;
    cv.style.height = g.W + 'px';
    cv.width = Math.round(g.W * dpr);
    cv.height = Math.round(g.W * dpr);
    const ctx = cv.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, g.W, g.W);

    for (const k of ALL_KEYS) {
      cellPath(ctx, g, k);
      ctx.fillStyle = colour(cells.get(k)) || EMPTY;
      ctx.fill();
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = SURFACE;
      ctx.stroke();
    }
    // runway centreline, faint, over the cells
    const L = g.R + 4;
    ctx.strokeStyle = 'rgba(255,255,255,0.22)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(g.cx + L * Math.cos(ang(AXIS)), g.cy + L * Math.sin(ang(AXIS)));
    ctx.lineTo(g.cx + L * Math.cos(ang(AXIS + 180)), g.cy + L * Math.sin(ang(AXIS + 180)));
    ctx.stroke();
    if (sel.rose) {
      cellPath(ctx, g, sel.rose);
      ctx.lineWidth = 2;
      ctx.strokeStyle = '#f0d79a';
      ctx.stroke();
    }
    // labels: compass, runway ends (wind from 287° favours RWY 30), ring speeds
    ctx.font = '12px "Segoe UI", system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#666';
    ['N', 'E', 'S', 'W'].forEach((c, i) => {
      const a = ang(i * 90), r = g.R + 13;
      ctx.fillText(c, g.cx + r * Math.cos(a), g.cy + r * Math.sin(a));
    });
    ctx.font = '600 11px "Segoe UI", system-ui, sans-serif';
    ctx.fillStyle = '#ddd';
    [[AXIS + 180, RWY[1]], [AXIS, RWY[0]]].forEach(([deg, name]) => {
      const a = ang(deg), r = g.R + 15;
      ctx.fillText(name, g.cx + r * Math.cos(a), g.cy + r * Math.sin(a));
    });
    ctx.font = '10px "Segoe UI", system-ui, sans-serif';
    ctx.lineWidth = 3;
    ctx.strokeStyle = 'rgba(17,17,17,0.85)';
    ctx.fillStyle = '#aaa';
    [5, 10, 15, 20].forEach((kt, i) => {
      const r = g.r0 + (i + 1) * g.ring, a = ang(191.25);
      const x = g.cx + r * Math.cos(a), y = g.cy + r * Math.sin(a);
      ctx.strokeText(String(kt), x, y);
      ctx.fillText(String(kt), x, y);
    });
    return g;
  }

  function sectorLabel(key) {
    if (key === 'c') return '<b>Calm</b>';
    const [s, b] = key.split(':').map(Number);
    const lo = Math.round((s * 22.5 - 11.25 + 360) % 360), hi = Math.round(s * 22.5 + 11.25) % 360;
    return `<b>${SECT[s]}</b> ${String(lo).padStart(3, '0')}–${String(hi).padStart(3, '0')}° · ${BANDS[b][2]} kt`;
  }
  function roseSelLabel(key) {
    if (key === 'c') return 'Wind calm';
    const [s, b] = key.split(':').map(Number);
    return `Wind ${SECT[s]} ${BANDS[b][2]} kt`;
  }

  function share30(a) {
    const t = a ? a.r12 + a.r30 : 0;
    return t ? a.r30 / t : null;
  }

  function renderRoses(rows, E) {
    const cells = new Map();
    const groups = new Map();
    let vrb = 0;
    for (const r of rows) {
      if (!passes(r, 'rose')) continue;
      if (r.rose == null) { vrb++; continue; }
      if (!groups.has(r.rose)) groups.set(r.rose, []);
      groups.get(r.rose).push(r);
    }
    for (const [k, rs] of groups) cells.set(k, agg(rs, E));

    let vmax = 0;
    for (const a of cells.values()) {
      const v = value(a);
      if (v != null && a.n >= MIN_ROSE) vmax = Math.max(vmax, Math.abs(v));
    }
    if (ui.scale === 'abs') vmax = Math.max(vmax, 0.5);
    else vmax = Math.min(1, Math.max(0.25, vmax));

    const colMain = a => {
      if (!a || a.n < MIN_ROSE) return null;
      const v = value(a);
      if (v == null) return null;
      return ui.scale === 'abs' ? lerpStops(SEQ, v / vmax) : lerpStops(DIV_REL, 0.5 + v / vmax / 2);
    };
    const colRwy = a => {
      if (!a || a.r12 + a.r30 < MIN_RWY) return null;
      return lerpStops(DIV_RWY, share30(a));
    };

    const cvM = document.getElementById('rose-cv'), cvR = document.getElementById('rwy-cv');
    rose.main = { g: drawRose(cvM, cells, colMain), cells };
    rose.rwy = { g: drawRose(cvR, cells, colRwy), cells };

    document.getElementById('rose-t').innerHTML = ui.scale === 'abs'
      ? `Mean ${METRIC[ui.metric].unit} / hr` : `${METRIC[ui.metric].chip} vs usual`;
    const ramp = ui.scale === 'abs' ? SEQ : DIV_REL;
    const grad = `linear-gradient(90deg, ${ramp.join(',')})`;
    const lo = ui.scale === 'abs' ? '0' : `−${Math.round(vmax * 100)}%`;
    const hi = ui.scale === 'abs' ? fmt(vmax) : `+${Math.round(vmax * 100)}%`;
    document.getElementById('rose-lg').innerHTML =
      `<span>${lo}<span class="ramp" style="background:${grad}"></span>${hi}</span>` +
      `<span><i class="sw" style="background:${EMPTY};border:1px solid #333"></i>&lt; ${MIN_ROSE} h</span>` +
      (vrb ? `<span>VRB → ${n0(vrb)} h, not drawn</span>` : '');
    document.getElementById('rwy-lg').innerHTML =
      `<span>RWY ${RWY[0]}<span class="ramp" style="background:linear-gradient(90deg, ${DIV_RWY.join(',')})"></span>RWY ${RWY[1]}</span>` +
      `<span><i class="sw" style="background:${EMPTY};border:1px solid #333"></i>&lt; ${MIN_RWY} ops</span>`;

    renderRoseTable(cells);
  }

  function roseTip(which, key) {
    const a = rose.main.cells.get(key);
    let h = sectorLabel(key) + '<br>';
    if (!a) return h + '<span class="d">no hours</span>';
    if (which === 'main') {
      h += `${fmt(value(a))} ${ui.scale === 'abs' ? METRIC[ui.metric].unit + ' / hr' : 'vs usual'}` +
        ` <span class="d">· ${n0(a.n)} h</span>`;
    } else {
      const s = share30(a);
      h += s == null ? '<span class="d">no runway read</span>'
        : `RWY ${RWY[1]} ${Math.round(s * 100)}% · RWY ${RWY[0]} ${Math.round((1 - s) * 100)}%` +
          ` <span class="d">· ${n0(a.r12 + a.r30)} ops</span>`;
    }
    return h;
  }

  function bindRose(which, cvId, tipId) {
    const cv = document.getElementById(cvId), tip = document.getElementById(tipId);
    const at = e => {
      const b = cv.getBoundingClientRect();
      return { x: e.clientX - b.left, y: e.clientY - b.top };
    };
    const show = e => {
      const R = rose[which];
      if (!R) return;
      const p = at(e), k = keyAt(R.g, p.x, p.y);
      if (!k) { tip.style.display = 'none'; return; }
      tip.innerHTML = roseTip(which, k);
      tip.style.display = 'block';
      const ox = cv.offsetLeft, oy = cv.offsetTop;
      const w = tip.offsetWidth;
      let x = ox + p.x + 14;
      if (x + w > cv.parentElement.clientWidth) x = ox + p.x - w - 14;
      tip.style.left = Math.max(0, x) + 'px';
      tip.style.top = (oy + p.y + 12) + 'px';
    };
    cv.addEventListener('mousemove', show);
    cv.addEventListener('mouseleave', () => { tip.style.display = 'none'; });
    cv.addEventListener('click', e => {
      const R = rose[which];
      if (!R) return;
      const p = at(e), k = keyAt(R.g, p.x, p.y);
      if (!k) return;
      if (sel.rose === k) delete sel.rose; else sel.rose = k;
      render();
      show(e);
    });
  }

  function renderRoseTable(cells) {
    let h = '<table class="rt"><tr><th>kt</th>' + SECT.map(s => `<th>${s}</th>`).join('') + '</tr>';
    for (let b = 1; b <= 5; b++) {
      h += `<tr><th>${BANDS[b][2]}</th>`;
      for (let s = 0; s < 16; s++) {
        const a = cells.get(`${s}:${b}`);
        h += !a ? '<td class="m">·</td>'
          : `<td class="${a.n < MIN_ROSE ? 'm' : ''}" title="${n0(a.n)} h">${fmt(value(a))}</td>`;
      }
      h += '</tr>';
    }
    const c = cells.get('c');
    h += `<tr><th>calm</th><td colspan="16" style="text-align:left">${c ? fmt(value(c)) + ` <span class="m">· ${n0(c.n)} h</span>` : '·'}</td></tr></table>`;
    document.getElementById('rose-tbl').innerHTML = h;
  }

  // ---------------------------------------------------------------- bars
  function renderBars(rows, E) {
    const data = DIMS.map(d => {
      const groups = d.bins.map(() => []);
      for (const r of rows) {
        if (!passes(r, d.id)) continue;
        const b = r.bin[d.id];
        if (b >= 0) groups[b].push(r);
      }
      return groups.map(g => agg(g, E));
    });
    let vmax = 0;
    data.forEach(ds => ds.forEach(a => {
      const v = value(a);
      if (v != null && a.n >= MIN_BAR) vmax = Math.max(vmax, Math.abs(v));
    }));
    if (!vmax) data.forEach(ds => ds.forEach(a => { const v = value(a); if (v != null) vmax = Math.max(vmax, Math.abs(v)); }));
    vmax = vmax || 1;
    const rel = ui.scale !== 'abs';

    document.getElementById('bars-t').innerHTML =
      `By condition <span class="sub">${ui.scale === 'abs' ? 'mean ' + METRIC[ui.metric].unit + ' / hr' : METRIC[ui.metric].chip + ' vs usual'}</span>`;

    document.getElementById('bars').innerHTML = DIMS.map((d, di) => {
      const has = sel[d.id] != null;
      const btns = data[di].map((a, bi) => {
        const v = value(a);
        const cls = [a.n < MIN_BAR ? 'thin' : '', sel[d.id] === bi ? 'on' : ''].join(' ');
        const lbl = d.bins[bi][0];
        const title = `${d.name} ${lbl}${d.unit && d.unit !== 'METAR' && /\d/.test(lbl) ? ' ' + d.unit : ''} · ` +
          `${fmt(v)} ${unitLabel()} · ${n0(a.n)} h · ${n0(a.ops)} ops`;
        if (v == null) {
          return `<button class="${cls}" data-dim="${d.id}" data-bin="${bi}" title="${title}">` +
            `<span class="v" style="bottom:2px">—</span></button>`;
        }
        if (!rel) {
          const hp = Math.max(1, v / vmax * 80);
          return `<button class="${cls}" data-dim="${d.id}" data-bin="${bi}" title="${title}">` +
            `<span class="bar" style="height:${hp}%"></span><span class="v" style="bottom:calc(${hp}% + 2px)">${fmt(v)}</span></button>`;
        }
        const hp = Math.max(0.5, Math.min(1, Math.abs(v) / vmax) * 40);
        return v >= 0
          ? `<button class="${cls}" data-dim="${d.id}" data-bin="${bi}" title="${title}">` +
            `<span class="bar" style="bottom:50%;height:${hp}%"></span><span class="v" style="bottom:calc(${50 + hp}% + 2px)">${fmt(v)}</span></button>`
          : `<button class="${cls}" data-dim="${d.id}" data-bin="${bi}" title="${title}">` +
            `<span class="bar neg" style="top:50%;bottom:auto;height:${hp}%"></span><span class="v" style="top:calc(${50 + hp}% + 2px)">${fmt(v)}</span></button>`;
      }).join('');
      const ax = d.bins.map((b, bi) => `<span>${b[0]}<small>${nk(data[di][bi].n)}</small></span>`).join('');
      return `<div class="bc"><h3>${d.name}${d.unit ? ` <span class="sub">${d.unit}</span>` : ''}</h3>` +
        `<div class="plot${rel ? ' rel' : ''}${has ? ' has-sel' : ''}">${btns}</div><div class="ax">${ax}</div></div>`;
    }).join('');

    document.getElementById('bars-note').textContent =
      `grey → hours · faint → under ${MIN_BAR} h · crosswind → RWY ${RWY[0]}/${RWY[1]}, VRB left out`;
  }

  // ---------------------------------------------------------------- hours table
  const SORTS = {
    o: ['Ops', (a, b) => b.o - a.o || b.l - a.l],
    l: ['Laps', (a, b) => b.l - a.l || b.o - a.o],
    ws: ['Wind', (a, b) => b.ws - a.ws || (b.wg || 0) - (a.wg || 0)],
    wg: ['Gust', (a, b) => (b.wg || 0) - (a.wg || 0) || b.ws - a.ws],
    xw: ['Crosswind', (a, b) => (b.xw ?? -1) - (a.xw ?? -1)],
    cig: ['Ceiling', (a, b) => (a.cig ?? 1e9) - (b.cig ?? 1e9)],
    vis: ['Visibility', (a, b) => (a.vis ?? 99) - (b.vis ?? 99)],
  };
  const dayFmt = new Intl.DateTimeFormat('en-US', { timeZone: TZ, weekday: 'short', month: 'short', day: 'numeric' });

  function windStr(r) {
    if (r.ws === 0) return 'calm';
    const g = r.wg ? `G${r.wg}` : '';
    return r.wd == null ? `VRB ${r.ws}${g}` : `${String(r.wd).padStart(3, '0')}° ${r.ws}${g}`;
  }
  function rwyStr(r) {
    if (!r.r12 && !r.r30) return '—';
    if (!r.r12) return RWY[1];
    if (!r.r30) return RWY[0];
    return r.r30 >= r.r12 ? `${RWY[1]} ${r.r30} · ${RWY[0]} ${r.r12}` : `${RWY[0]} ${r.r12} · ${RWY[1]} ${r.r30}`;
  }

  function renderHours(rows) {
    const flown = rows.filter(r => r.o > 0 && passes(r));
    const sorted = flown.slice().sort(SORTS[ui.sort][1]).slice(0, 25);
    document.getElementById('hrs-sub').textContent = `${n0(flown.length)} h with ops · top ${sorted.length}`;
    document.getElementById('sort').innerHTML = '<span class="lbl">sort</span>' +
      Object.entries(SORTS).map(([k, [lbl]]) =>
        `<button class="chip${ui.sort === k ? ' on' : ''}" data-sort="${k}">${lbl}</button>`).join('');
    let h = '<tr><th>Hour</th><th class="n">Ops</th><th class="n">GA</th><th class="n">Laps</th>' +
      '<th>RWY</th><th>Wind kt</th><th class="n">XW</th><th class="n">Vis</th><th class="n">Ceiling</th>' +
      '<th class="n">°F</th><th>Wx</th></tr>';
    for (const r of sorted) {
      const d = dayFmt.format(new Date(r.t * 1000));
      h += `<tr class="${r.we ? 'wk' : ''}"><td>${d} · ${String(r.hr).padStart(2, '0')}:00</td>` +
        `<td class="n">${r.o}</td><td class="n${r.g ? '' : ' m'}">${r.g}</td><td class="n${r.l ? '' : ' m'}">${r.l}</td>` +
        `<td>${rwyStr(r)}</td><td>${windStr(r)}</td>` +
        `<td class="n">${r.xw == null ? '—' : Math.round(r.xw)}</td>` +
        `<td class="n">${r.vis == null ? '—' : r.vis}</td>` +
        `<td class="n">${r.cig == null ? '—' : r.cig.toLocaleString()}</td>` +
        `<td class="n">${r.tf ?? '—'}</td><td class="${r.wx ? '' : 'm'}">${r.wx || '—'}</td></tr>`;
    }
    if (!sorted.length) h += '<tr><td colspan="11" class="m">no hours</td></tr>';
    document.getElementById('hrs').innerHTML = h;
  }

  // ---------------------------------------------------------------- tracks
  // A piece is one arrival (in), circuit (lap / x) or climb-out (out); see
  // the build script. Geometry arrives as nm offsets from the field; the
  // hour's altimeter turns its pressure altitudes into MSL.
  const GRP = { in: 'a', lap: 'c', x: 'c', out: 'd' };
  const SIDE = SITE.tracker.runway.pattern === 'R' ? -1 : 1;   // KANP: left traffic both ends

  // wind against a runway: hw headwind kt (− tailwind); xin the part that
  // blows a downwind toward the runway (− away from it). null for VRB.
  function wcomp(r, rwy) {
    if (r.ws == null) return { hw: null, xin: null };
    if (r.ws === 0) return { hw: 0, xin: 0 };
    if (r.wd == null) return { hw: null, xin: null };
    const a = (r.wd - (rwy === RWY[0] ? AXIS : AXIS + 180)) * Math.PI / 180;
    return { hw: r.ws * Math.cos(a), xin: -SIDE * r.ws * Math.sin(a) };
  }

  function prepTracks(doc) {
    const C = {};
    doc.cols.forEach((c, i) => { C[c] = i; });
    const byT = new Map(ROWS.map(r => [r.t, r]));
    const out = [];
    for (const a of doc.p) {
      const t = a[C.t], row = byT.get(t - t % 3600);
      if (!row) continue;
      const g = a[C.g], n = g.length / 3;
      const corr = row.alt != null ? (row.alt - 2992) * 10 : null;
      const xs = new Float32Array(n), ys = new Float32Array(n), al = new Float32Array(n);
      let x = 0, y = 0, z = 0, x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9;
      for (let i = 0, j = 0; i < n; i++, j += 3) {
        x += g[j]; y += g[j + 1]; z += g[j + 2];
        xs[i] = x * doc.q; ys[i] = y * doc.q;
        al[i] = z ? z * doc.aq + (corr || 0) : 0;            // MSL; 0 = on the ground
        x0 = Math.min(x0, xs[i]); x1 = Math.max(x1, xs[i]);
        y0 = Math.min(y0, ys[i]); y1 = Math.max(y1, ys[i]);
      }
      const p = {
        t, k: a[C.k], grp: GRP[a[C.k]], rwy: a[C.rwy], ck: a[C.ck], ac: doc.ac[a[C.ac]] || ['', ''],
        dur: a[C.dur], dw: a[C.dw], fin: a[C.fin], gsf: a[C.gsf], ext: a[C.ext],
        msl: a[C.tpa] != null && corr != null ? a[C.tpa] + corr : null,
        row, xs, ys, al, bb: [x0, y0, x1, y1],
      };
      Object.assign(p, wcomp(row, p.rwy));
      out.push(p);
    }
    return out;
  }

  const KIND_LBL = p => p.k === 'in' ? (p.ck === 'ga' ? 'Approach · go-around' : 'Arrival')
    : p.k === 'out' ? (p.ck === 'ga' ? 'Climb-out · go-around' : 'Departure') : 'Circuit';

  // ---------------------------------------------------------------- map
  const C12 = DIV_RWY[0], C30 = DIV_RWY[4];
  // altitude: diverging about the median downwind altitude of what's drawn —
  // below red, above blue, ±ALT_SPAN full; the grey middle is lifted off the
  // palette's #383838 so lines at the median still show on the dark map
  const ALT_STOPS = ['#eb6263', '#a24a4b', '#5a5a5a', '#2a63a6', '#338ced'];
  const ALT_SPAN = 500;
  const ALT_BANDS = 9;                                 // odd: one band centred on the median
  const ALT_COL = Array.from({ length: ALT_BANDS }, (_, b) => lerpStops(ALT_STOPS, b / (ALT_BANDS - 1)));
  const M = { map: null, layer: null, vis: [], hover: null, pin: null, mid: 1000 };
  const altBand = a => a <= 0 ? (ALT_BANDS - 1) / 2                       // on the ground: grey
    : Math.max(0, Math.min(ALT_BANDS - 1, Math.round((a - M.mid) / ALT_SPAN * (ALT_BANDS - 1) / 2 + (ALT_BANDS - 1) / 2)));

  const TrackLayer = L.Layer.extend({
    onAdd(map) {
      this._cv = L.DomUtil.create('canvas', 'trk leaflet-zoom-hide');
      this._hl = L.DomUtil.create('canvas', 'trk leaflet-zoom-hide');
      map.getPane('overlayPane').append(this._cv, this._hl);
      map.on('moveend resize', this._reset, this);
      this._reset();
    },
    onRemove(map) {
      this._cv.remove();
      this._hl.remove();
      map.off('moveend resize', this._reset, this);
    },
    _reset() {
      const m = this._map, size = m.getSize(), dpr = window.devicePixelRatio || 1;
      const tl = m.containerPointToLayerPoint([0, 0]);
      for (const cv of [this._cv, this._hl]) {
        L.DomUtil.setPosition(cv, tl);
        cv.width = Math.round(size.x * dpr);
        cv.height = Math.round(size.y * dpr);
        cv.style.width = size.x + 'px';
        cv.style.height = size.y + 'px';
      }
      // nm → container px, linear about the field (everything is inside ~4 nm)
      const f = fieldRef(), dnm = 1 / degNm();
      const o = m.latLngToContainerPoint(f);
      const e = m.latLngToContainerPoint([f[0], f[1] + dnm / Math.cos(f[0] * Math.PI / 180)]);
      const n = m.latLngToContainerPoint([f[0] + dnm, f[1]]);
      this.T = { ox: o.x, oy: o.y, ex: e.x - o.x, ny: n.y - o.y };
      drawTracks();
      drawHighlight();
    },
  });

  const fieldRef = () => (TRK && TRK.ref) || [SITE.tracker.lat, SITE.tracker.lon];
  const degNm = () => ((TRK && TRK.r_nm) || 3440.065) * Math.PI / 180;

  function initMap() {
    if (M.map || typeof L === 'undefined') return;
    const f = [SITE.tracker.lat, SITE.tracker.lon], d = 3 / 60;
    // phones: one finger scrolls the page, two pinch the map
    const m = L.map('map', { zoomSnap: 0.25, scrollWheelZoom: false, dragging: !L.Browser.mobile });
    m.fitBounds([[f[0] - d, f[1] - d / 0.78], [f[0] + d, f[1] + d / 0.78]]);
    L.tileLayer('https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png?key=' + SITE.basemap.cartoKey, {
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OSM</a> &copy; <a href="https://carto.com/">CARTO</a>',
      subdomains: 'abcd', maxZoom: 19,
    }).addTo(m);
    // runway, from the charted length about the tracker's field point
    const half = (SITE.airport.runways[0].len / 6076.12) / 2, dn = 1 / 60;
    const ux = Math.sin(AXIS * Math.PI / 180), uy = Math.cos(AXIS * Math.PI / 180);
    const cl = Math.cos(f[0] * Math.PI / 180);
    const end = s => [f[0] + s * half * uy * dn, f[1] + s * half * ux * dn / cl];
    L.polyline([end(-1), end(1)], { color: '#e8e8e8', weight: 4, opacity: 0.9, interactive: false }).addTo(m);
    m.on('focus click', () => m.scrollWheelZoom.enable());
    m.on('blur', () => m.scrollWheelZoom.disable());
    M.layer = new TrackLayer().addTo(m);
    M.map = m;
    let raf = 0, last = null;
    m.on('mousemove', e => {
      last = e.containerPoint;
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        if (M.pin) return;
        const p = nearest(last.x, last.y);
        if (p !== M.hover) { M.hover = p; drawHighlight(); }
        showTip(p, last);
      });
    });
    m.on('mouseout', () => { if (!M.pin) { M.hover = null; drawHighlight(); showTip(null); } });
    m.on('click', e => {
      const p = nearest(e.containerPoint.x, e.containerPoint.y);
      M.pin = p && p !== M.pin ? p : null;
      M.hover = M.pin;
      drawHighlight();
      showTip(M.pin, e.containerPoint);
    });
  }

  function mapRows(scoped) {
    const ok = new Set();
    for (const r of scoped) if (passes(r)) ok.add(r);
    return ok;
  }

  function renderMap(scoped) {
    const chips = document.getElementById('map-chips');
    chips.innerHTML =
      `<span class="grp"><span class="lbl">show</span>` +
      [['c', 'Circuits'], ['a', 'Arrivals'], ['d', 'Departures']].map(([k, t]) =>
        `<button class="chip${ui.mk.includes(k) ? ' on' : ''}" data-mk="${k}">${t}</button>`).join('') + '</span>' +
      `<span class="grp"><span class="lbl">runway</span>` +
      [['all', 'Both'], [RWY[0], RWY[0]], [RWY[1], RWY[1]]].map(([k, t]) =>
        `<button class="chip${ui.mr === k ? ' on' : ''}" data-mr="${k}">${t}</button>`).join('') + '</span>' +
      `<span class="grp"><span class="lbl">colour</span>` +
      [['rwy', 'Runway'], ['alt', 'Altitude']].map(([k, t]) =>
        `<button class="chip${ui.mc === k ? ' on' : ''}" data-mc="${k}">${t}</button>`).join('') + '</span>';
    const lg = document.getElementById('map-lg');
    if (!M.map) {
      lg.innerHTML = '<span class="err">map unavailable</span>';
      return;
    }
    if (!TRK) {
      M.vis = [];
      drawTracks();
      lg.innerHTML = trkErr ? `<span class="err">${trkErr}</span>` : '<span>Loading tracks…</span>';
      return;
    }
    const ok = mapRows(scoped);
    M.vis = PIECES.filter(p => ok.has(p.row) && ui.mk.includes(p.grp) && (ui.mr === 'all' || p.rwy === ui.mr));
    const msl = M.vis.filter(p => p.msl != null).map(p => p.msl);
    M.mid = msl.length >= 5 ? Math.round(median(msl) / 10) * 10 : 1000;
    if (M.pin && !M.vis.includes(M.pin)) { M.pin = M.hover = null; showTip(null); }
    drawTracks();
    drawHighlight();
    const key = ui.mc === 'rwy'
      ? `<span><i class="sw" style="background:${C12}"></i>RWY ${RWY[0]}</span><span><i class="sw" style="background:${C30}"></i>RWY ${RWY[1]}</span>`
      : `<span>−${ALT_SPAN} ft<span class="ramp" style="background:linear-gradient(90deg, ${ALT_STOPS.join(',')})"></span>+${ALT_SPAN} ft</span>` +
        `<span>vs ${n0(M.mid)} ft MSL · median downwind</span>`;
    lg.innerHTML = `<span><b>${n0(M.vis.length)}</b> tracks</span>${key}`;
  }

  function tracePath(ctx, p, T, i0 = 0, i1 = p.xs.length - 1) {
    ctx.moveTo(T.ox + p.xs[i0] * T.ex, T.oy + p.ys[i0] * T.ny);
    for (let i = i0 + 1; i <= i1; i++) ctx.lineTo(T.ox + p.xs[i] * T.ex, T.oy + p.ys[i] * T.ny);
  }

  function drawTracks() {
    const Ly = M.layer;
    if (!Ly || !Ly._cv || !Ly.T) return;
    const cv = Ly._cv, ctx = cv.getContext('2d'), dpr = window.devicePixelRatio || 1;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cv.width, cv.height);
    const vis = M.vis, T = Ly.T;
    if (!vis.length) return;
    ctx.globalAlpha = Math.max(0.06, Math.min(0.9, Math.sqrt(25 / vis.length)));
    ctx.lineWidth = vis.length > 1500 ? 1 : 1.4;
    ctx.lineJoin = ctx.lineCap = 'round';
    for (const p of vis) {
      if (ui.mc === 'rwy') {
        ctx.strokeStyle = p.rwy === RWY[0] ? C12 : C30;
        ctx.beginPath();
        tracePath(ctx, p, T);
        ctx.stroke();
        continue;
      }
      // altitude: a run of fixes in one band is one stroke, coloured by its band
      let i0 = 0;
      const n = p.xs.length;
      for (let i = 1; i <= n; i++) {
        if (i < n && altBand(p.al[i]) === altBand(p.al[i0])) continue;
        ctx.strokeStyle = ALT_COL[altBand(p.al[i0])];
        ctx.beginPath();
        tracePath(ctx, p, T, Math.max(0, i0 - (i0 ? 1 : 0)), Math.min(n - 1, i));
        ctx.stroke();
        i0 = i;
      }
    }
    ctx.globalAlpha = 1;
  }

  function drawHighlight() {
    const Ly = M.layer;
    if (!Ly || !Ly._hl || !Ly.T) return;
    const cv = Ly._hl, ctx = cv.getContext('2d'), dpr = window.devicePixelRatio || 1;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cv.width, cv.height);
    const p = M.pin || M.hover;
    if (!p) return;
    const T = Ly.T;
    ctx.lineJoin = ctx.lineCap = 'round';
    ctx.strokeStyle = 'rgba(0,0,0,0.75)';
    ctx.lineWidth = 5;
    ctx.beginPath(); tracePath(ctx, p, T); ctx.stroke();
    ctx.strokeStyle = '#f5f5f5';
    ctx.lineWidth = 2;
    ctx.beginPath(); tracePath(ctx, p, T); ctx.stroke();
    // direction: a dot where the piece starts
    ctx.fillStyle = '#f0d79a';
    ctx.beginPath();
    ctx.arc(T.ox + p.xs[0] * T.ex, T.oy + p.ys[0] * T.ny, 3.5, 0, 2 * Math.PI);
    ctx.fill();
  }

  function nearest(cx, cy) {
    const Ly = M.layer;
    if (!Ly || !Ly.T || !M.vis.length) return null;
    const T = Ly.T, tol = 8;
    // cursor in nm, and the tolerance box in nm for a cheap bbox reject
    const mx = (cx - T.ox) / T.ex, my = (cy - T.oy) / T.ny;
    const tn = tol / Math.min(Math.abs(T.ex), Math.abs(T.ny));
    let best = tol * tol, bp = null;
    for (let k = M.vis.length - 1; k >= 0; k--) {
      const p = M.vis[k], b = p.bb;
      if (mx < b[0] - tn || mx > b[2] + tn || my < b[1] - tn || my > b[3] + tn) continue;
      let ax = T.ox + p.xs[0] * T.ex, ay = T.oy + p.ys[0] * T.ny;
      for (let i = 1; i < p.xs.length; i++) {
        const bx = T.ox + p.xs[i] * T.ex, by = T.oy + p.ys[i] * T.ny;
        const dx = bx - ax, dy = by - ay, L2 = dx * dx + dy * dy;
        let u = L2 ? ((cx - ax) * dx + (cy - ay) * dy) / L2 : 0;
        u = u < 0 ? 0 : u > 1 ? 1 : u;
        const ex = ax + u * dx - cx, ey = ay + u * dy - cy, d2 = ex * ex + ey * ey;
        if (d2 < best) { best = d2; bp = p; }
        ax = bx; ay = by;
      }
    }
    return bp;
  }

  const tipFmt = new Intl.DateTimeFormat('en-US', {
    timeZone: TZ, weekday: 'short', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const mmss = s => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}`;

  function tipHtml(p) {
    const r = p.row, L_ = [];
    L_.push(`<b>${p.ac[0]}</b>${p.ac[1] ? ' ' + p.ac[1] : ''}`);
    L_.push(`${tipFmt.format(new Date(p.t * 1000))} · ${KIND_LBL(p)} · RWY ${p.rwy}`);
    let w = `wind ${windStr(r)}`;
    if (p.hw != null && r.ws) w += ` · ${p.hw >= 0 ? 'head' : 'tail'} ${Math.abs(Math.round(p.hw))} · cross ${Math.abs(Math.round(p.xin))}`;
    L_.push(w);
    if (p.dw != null) L_.push(`downwind ${p.dw.toFixed(2)} nm${p.msl != null ? ` · ${n0(p.msl)} ft MSL` : ''}`);
    if (p.fin != null || p.gsf != null) {
      L_.push(['final', p.fin != null ? `${p.fin.toFixed(1)} nm` : null, p.gsf != null ? `${p.gsf} kt GS` : null]
        .filter(Boolean).join(' '));
    }
    if (p.ext != null) L_.push(`upwind ${p.ext.toFixed(1)} nm`);
    if (p.dur != null && p.k === 'lap') L_.push(`circuit ${mmss(p.dur)}`);
    return L_.join('<br>');
  }

  function showTip(p, at) {
    const tip = document.getElementById('map-tip');
    if (!p) { tip.style.display = 'none'; return; }
    tip.innerHTML = tipHtml(p);
    tip.style.display = 'block';
    const box = document.getElementById('map');
    const w = tip.offsetWidth, h = tip.offsetHeight;
    let x = at.x + 14, y = at.y + 14;
    if (x + w > box.clientWidth - 4) x = at.x - w - 14;
    if (y + h > box.clientHeight - 4) y = at.y - h - 14;
    tip.style.left = Math.max(4, x) + 'px';
    tip.style.top = Math.max(4, y) + 'px';
  }

  // ---------------------------------------------------------------- findings
  // Each line compares conditions over the range / days / hours chips. A
  // difference between two groups is the gap in medians with a 90%
  // bootstrap interval; it reads as a change only when the interval clears
  // zero. Traffic lines are vs usual (same hour of day, weekday or weekend),
  // so the afternoon sea breeze doesn't pass for a wind effect.
  const MIN_GRP = 20;          // measurements in a group before it is quoted
  const MIN_HRS = 30;          // hours in a traffic bin before it is quoted
  let FINDINGS = [];

  function rng(seed) {          // mulberry32: the same interval on every render
    return () => {
      seed |= 0; seed = seed + 0x6D2B79F5 | 0;
      let t = Math.imul(seed ^ seed >>> 15, 1 | seed);
      t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
      return ((t ^ t >>> 14) >>> 0) / 4294967296;
    };
  }
  const medSorted = a => a.length % 2 ? a[a.length >> 1] : (a[a.length / 2 - 1] + a[a.length / 2]) / 2;
  const median = v => v.length ? medSorted(Float64Array.from(v).sort()) : null;
  const quant = (v, q) => { const s = Float64Array.from(v).sort(); return s[Math.min(s.length - 1, Math.floor(q * s.length))]; };

  function medDiff(a, b, iters = 300) {      // median(b) − median(a), 90% interval
    const r = rng(a.length * 7919 + b.length * 104729);
    const A = new Float64Array(a.length), B = new Float64Array(b.length), d = new Float64Array(iters);
    for (let k = 0; k < iters; k++) {
      for (let i = 0; i < a.length; i++) A[i] = a[(r() * a.length) | 0];
      for (let i = 0; i < b.length; i++) B[i] = b[(r() * b.length) | 0];
      d[k] = medSorted(B.sort()) - medSorted(A.sort());
    }
    d.sort();
    return { d: median(b) - median(a), lo: d[Math.floor(iters * 0.05)], hi: d[Math.floor(iters * 0.95)] };
  }

  // groups → "label value · label value"; cmp = [refIdx, otherIdx, words, unit, digits]
  function compare(spec) {
    const gs = spec.groups.map(([lbl, test]) => ({ lbl, v: spec.items.filter(test).map(spec.val) }));
    const shown = gs.filter(g => g.v.length >= MIN_GRP);
    if (shown.length < 2) return null;
    const fmtv = x => spec.fmt ? spec.fmt(x) : x.toFixed(spec.dig ?? 2);
    const val = shown.map(g => `<span class="g"><i>${g.lbl}</i> ${fmtv(median(g.v))}${spec.unit ? ' ' + spec.unit : ''}` +
      `<small>${n0(g.v.length)}</small></span>`).join('');
    const [ia, ib] = spec.cmp;
    const A = gs[ia], B = gs[ib];
    let verdict = null;
    if (A.v.length >= MIN_GRP && B.v.length >= MIN_GRP) {
      const m = medDiff(A.v, B.v);
      const sig = m.lo > 0 || m.hi < 0;
      const mag = Math.abs(m.d);
      const num = spec.fmt ? spec.fmt(mag) : mag.toFixed(spec.dig ?? 2);
      verdict = sig && mag >= (spec.min || 0)
        ? { cls: 'yes', txt: `${m.d > 0 ? spec.words[1] : spec.words[0]} · ${m.d > 0 ? '+' : '−'}${num}${spec.unit ? ' ' + spec.unit : ''}`,
            title: `${B.lbl} vs ${A.lbl} · 90% interval ${fmtv(m.lo)} to ${fmtv(m.hi)}` }
        : { cls: 'no', txt: 'no clear change',
            title: `${B.lbl} vs ${A.lbl} · 90% interval ${fmtv(m.lo)} to ${fmtv(m.hi)}` };
    }
    return { val, verdict };
  }

  // bins: [label, test, name in the verdict]; the first bin is the benign
  // one. ordered → bins worsen left to right, and the verdict names the first
  // bin from which every bin sits 25%+ under usual; else each such bin.
  function trafficLine(rows, E, bins, ordered) {
    const out = bins.map(([lbl, test, name]) => {
      let s = 0, e = 0, n = 0;
      for (const r of rows) if (test(r)) { s += r.o; e += E[+r.we][r.hr]; n++; }
      return { lbl, name, n, v: e > 0 ? s / e - 1 : null };
    });
    const shown = out.filter(b => b.n >= MIN_HRS && b.v != null);
    if (shown.length < 2) return null;
    const val = shown.map(b => `<span class="g"><i>${b.lbl}</i> ${fmtPct(b.v)}<small>${n0(b.n)} h</small></span>`).join('');
    const low = b => b.v <= -0.25;
    let hit = [];
    if (ordered) {
      const k = shown.findIndex((b, i) => i > 0 && shown.slice(i).every(low));
      if (k > 0) hit = [shown[k]];
    } else {
      hit = shown.slice(1).filter(low);
    }
    const verdict = hit.length
      ? { cls: 'yes', txt: `drops with ${hit.map(b => b.name).join(', ')}`,
          title: hit.map(b => `${b.lbl} ${fmtPct(b.v)} vs usual`).join(' · ') }
      : { cls: 'no', txt: 'no clear drop', title: 'no bin 25%+ under usual' };
    return { val, verdict };
  }
  const fmtPct = v => { const p = Math.round(v * 100); return (p > 0 ? '+' : p < 0 ? '−' : '±') + Math.abs(p) + '%'; };

  let fndKey = null;
  function renderFindings(scoped) {
    const key = `${ui.range}|${ui.days}|${ui.hours}|${PIECES.length}|${trkErr}`;
    if (key === fndKey) return;                // the condition filters don't touch it
    fndKey = key;
    const box = document.getElementById('fnd');
    const E = (() => {        // ops baseline regardless of the show chip
      const s = [new Array(24).fill(0), new Array(24).fill(0)], n = [new Array(24).fill(0), new Array(24).fill(0)];
      for (const r of scoped) { s[+r.we][r.hr] += r.o; n[+r.we][r.hr]++; }
      return s.map((row, g) => row.map((v, h) => n[g][h] ? v / n[g][h] : 0));
    })();
    const F = [];
    const add = (sec, label, res) => { if (res) F.push({ sec, label, ...res }); };

    // traffic (hourly rows — no tracks needed)
    add('Traffic', 'Ops vs usual by wind', trafficLine(scoped, E, [
      ['0–5 kt', r => between(r.ws, 0, 6)], ['6–10', r => between(r.ws, 6, 11), '6+ kt'],
      ['11–15', r => between(r.ws, 11, 16), '11+ kt'], ['16+', r => r.ws >= 16, '16+ kt']], true));
    add('Traffic', 'Ops vs usual by gust', trafficLine(scoped, E, [
      ['none', r => r.wg == null], ['<20 kt', r => between(r.wg, 0, 20), 'any gust'],
      ['20+', r => r.wg >= 20, 'gusts 20+ kt']], true));
    add('Traffic', 'Ops vs usual by ceiling', trafficLine(scoped, E, [
      ['none / 5k+', r => r.cig == null || r.cig >= 5000], ['3–5k', r => between(r.cig, 3000, 5000), 'ceilings under 5k'],
      ['1–3k', r => between(r.cig, 1000, 3000), 'ceilings under 3k'], ['<1k', r => between(r.cig, 0, 1000), 'ceilings under 1k']], true));
    add('Traffic', 'Ops vs usual by weather', trafficLine(scoped, E, [
      ['dry', r => r.pcp === ''], ['BR/FG', r => r.pcp === 'BR', 'BR/FG'], ['rain', r => r.pcp === 'RA', 'rain']], false));

    if (TRK) {
      const inScope = new Set(scoped);
      const P = PIECES.filter(p => inScope.has(p.row));
      const land = P.filter(p => p.k !== 'out' && p.ck === 'arr' && p.hw != null);
      document.getElementById('fnd-sub').textContent =
        `${n0(land.length)} landings · ${n0(P.filter(p => p.k === 'lap').length)} circuits`;

      // runway
      const strong = land.filter(p => Math.abs(p.hw) >= 4);
      if (strong.length >= MIN_GRP) {
        const into = strong.filter(p => p.hw > 0).length;
        F.push({ sec: 'Runway', label: 'Landed into the wind', val:
          `<span class="g">${Math.round(into / strong.length * 100)}%<small>${n0(into)} of ${n0(strong.length)} · runway wind 4+ kt</small></span>` });
      }
      if (land.length >= MIN_GRP) {
        const tw = land.filter(p => p.hw <= -5).length;
        F.push({ sec: 'Runway', label: 'Landed with 5+ kt tailwind', val:
          `<span class="g">${(tw / land.length * 100).toFixed(1)}%<small>${n0(tw)} of ${n0(land.length)}</small></span>` });
      }
      const calm = land.filter(p => p.row.ws <= 3);
      if (calm.length >= MIN_GRP) {
        const c30 = calm.filter(p => p.rwy === RWY[1]).length;
        F.push({ sec: 'Runway', label: 'Wind 0–3 kt', val:
          `<span class="g"><i>RWY ${RWY[1]}</i> ${Math.round(c30 / calm.length * 100)}%</span>` +
          `<span class="g"><i>RWY ${RWY[0]}</i> ${Math.round((1 - c30 / calm.length) * 100)}%<small>${n0(calm.length)}</small></span>` });
      }

      // downwind
      const dw = P.filter(p => p.dw != null && p.xin != null);
      add('Downwind', 'Spacing vs crosswind', compare({
        items: dw, val: p => p.dw, unit: 'nm', dig: 2, min: 0.03,
        groups: [['6+ kt toward rwy', p => p.xin >= 6], ['under 3 kt', p => Math.abs(p.xin) < 3], ['6+ kt off rwy', p => p.xin <= -6]],
        cmp: [0, 2], words: ['leans into the wind', 'drifts with the wind'] }));
      const alt = P.filter(p => p.msl != null);
      if (alt.length >= MIN_GRP) {
        const med = median(alt.map(p => p.msl));
        const lo = quant(alt.map(p => p.msl), 0.25), hi = quant(alt.map(p => p.msl), 0.75);
        F.push({ sec: 'Downwind', label: 'Altitude', val:
          `<span class="g"><i>median</i> ${n0(Math.round(med / 10) * 10)} ft MSL</span>` +
          `<span class="g"><i>middle half</i> ${n0(Math.round(lo / 10) * 10)}–${n0(Math.round(hi / 10) * 10)}<small>${n0(alt.length)}</small></span>` });
      }
      add('Downwind', 'Altitude vs wind', compare({
        items: alt, val: p => p.msl, unit: 'ft', fmt: x => n0(Math.round(x / 10) * 10), min: 20,
        groups: [['0–7 kt', p => p.row.ws <= 7], ['12+ kt', p => p.row.ws >= 12]],
        cmp: [0, 1], words: ['lower in 12+ kt', 'higher in 12+ kt'] }));
      add('Downwind', 'Altitude vs ceiling', compare({
        items: alt, val: p => p.msl, unit: 'ft', fmt: x => n0(Math.round(x / 10) * 10), min: 20,
        groups: [['none / 5k+', p => p.row.cig == null || p.row.cig >= 5000], ['under 3k', p => p.row.cig != null && p.row.cig < 3000]],
        cmp: [0, 1], words: ['lower under 3k', 'higher under 3k'] }));

      // final
      const fin = P.filter(p => p.gsf != null && p.hw != null);
      add('Final', 'Ground speed vs runway wind', compare({
        items: fin, val: p => p.gsf, unit: 'kt', dig: 0, min: 2,
        groups: [['4+ kt tail', p => p.hw <= -4], ['under 3 kt', p => Math.abs(p.hw) < 3], ['8+ kt head', p => p.hw >= 8]],
        cmp: [1, 0], words: ['slower with tailwind', 'faster with tailwind'] }));
      const flap = P.filter(p => p.k === 'lap' && p.fin != null && p.hw != null);
      add('Final', 'Length, circuits', compare({
        items: flap, val: p => p.fin, unit: 'nm', dig: 2, min: 0.05,
        groups: [['4+ kt tail', p => p.hw <= -4], ['under 3 kt', p => Math.abs(p.hw) < 3], ['6+ kt head', p => p.hw >= 6]],
        cmp: [1, 0], words: ['shorter with tailwind', 'longer with tailwind'] }));

      // upwind & circuit
      const up = P.filter(p => p.ext != null && p.k === 'lap' && p.hw != null);
      add('Circuit', 'Upwind before the turn, circuits', compare({
        items: up, val: p => p.ext, unit: 'nm', dig: 2, min: 0.05,
        groups: [['under 3 kt', p => Math.abs(p.hw) < 3], ['8+ kt head', p => p.hw >= 8]],
        cmp: [0, 1], words: ['shorter into 8+ kt', 'longer into 8+ kt'] }));
      const laps = P.filter(p => p.k === 'lap' && p.dur != null);
      add('Circuit', 'Time vs wind', compare({
        items: laps, val: p => p.dur, unit: '', fmt: mmss, min: 15,
        groups: [['0–7 kt', p => p.row.ws <= 7], ['12+ kt', p => p.row.ws >= 12]],
        cmp: [0, 1], words: ['quicker in 12+ kt', 'slower in 12+ kt'] }));
    } else {
      document.getElementById('fnd-sub').textContent = trkErr ? '' : 'loading tracks…';
    }

    FINDINGS = F;
    let h = '', sec = '';
    for (const f of F) {
      if (f.sec !== sec) { sec = f.sec; h += `<div class="fs">${sec}</div>`; }
      h += `<div class="fr"><div class="fk">${f.label}</div><div class="fv">${f.val}</div>` +
        (f.verdict ? `<div class="fd ${f.verdict.cls}" title="${f.verdict.title}">${f.verdict.txt}</div>` : '<div class="fd"></div>') +
        '</div>';
    }
    box.innerHTML = h || '<p class="note">too few hours in range</p>';
  }

  // ---------------------------------------------------------------- chips & status
  const CHIPS = [
    ['show', 'metric', [['o', 'Ops'], ['l', 'Laps'], ['n', 'Aircraft']]],
    ['scale', 'scale', [['abs', 'Per hour'], ['rel', 'vs usual']]],
    ['hours', 'hours', [['day', 'Daylight'], ['all', 'All']]],
    ['days', 'days', [['all', 'All'], ['wk', 'Weekdays'], ['we', 'Weekends']]],
    ['range', 'range', [['30', '30 d'], ['90', '90 d'], ['all', 'All']]],
  ];
  const TITLES = {
    rel: 'vs the mean for the same hour of day, weekday or weekend, over the selected range',
    day: 'sun above the horizon at half past',
    we: 'Saturday, Sunday and federal holidays',
    n: 'aircraft with a field contact',
    l: 'closed pattern circuits',
  };

  function renderChips() {
    document.getElementById('chips').innerHTML = CHIPS.map(([lbl, key, opts]) =>
      `<span class="grp"><span class="lbl">${lbl}</span>` + opts.map(([v, t]) =>
        `<button class="chip${ui[key] === v ? ' on' : ''}" data-k="${key}" data-v="${v}"` +
        `${TITLES[v] ? ` title="${TITLES[v]}"` : ''}>${t}</button>`).join('') + '</span>').join('');
    const parts = [];
    if (sel.rose) parts.push(['rose', roseSelLabel(sel.rose)]);
    for (const d of DIMS) {
      if (sel[d.id] != null) {
        const lbl = d.bins[sel[d.id]][0];
        const u = d.unit && d.unit !== 'METAR' && /\d/.test(lbl) ? ' ' + d.unit : '';
        parts.push([d.id, `${d.name} ${lbl}${u}`]);
      }
    }
    document.getElementById('sel').innerHTML = parts.length
      ? '<span class="lbl">filter</span>' +
        parts.map(([k, t]) => `<button class="chip f" data-clear="${k}">${t}</button>`).join('') +
        (parts.length > 1 ? '<button class="chip" data-clear="*">Clear</button>' : '')
      : '';
  }

  function renderStatus(scoped) {
    const rows = scoped.filter(r => passes(r));
    const s = agg(rows);
    let laps = 0, ga = 0;
    for (const r of rows) { laps += r.l; ga += r.g; }
    const dfmt = new Intl.DateTimeFormat('en-US', { timeZone: TZ, month: 'short', day: 'numeric' });
    const span = scoped.length
      ? `${dfmt.format(new Date(scoped[0].t * 1000))} – ${dfmt.format(new Date(scoped[scoped.length - 1].t * 1000))}` : '';
    const gen = new Date(DOC.generated * 1000).toLocaleString('en-US', {
      timeZone: TZ, month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
    const filtered = rows.length !== scoped.length;
    document.getElementById('stats').innerHTML =
      `<span><b>${n0(rows.length)}</b>${filtered ? ` of ${n0(scoped.length)}` : ''} h</span>` +
      `<span><b>${n0(s.ops)}</b> ops</span><span><b>${n0(ga)}</b> go-arounds</span>` +
      `<span><b>${n0(laps)}</b> laps</span>` +
      `<span>${span}</span><span>compiled ${gen}</span>`;
  }

  // ---------------------------------------------------------------- render
  function render() {
    if (!DOC) return;
    const scoped = scope();
    const E = ui.scale === 'abs' ? null : baseline(scoped);
    renderChips();
    renderStatus(scoped);
    renderMap(scoped);
    renderFindings(scoped);
    renderRoses(scoped, E);
    renderBars(scoped, E);
    renderHours(scoped);
  }

  document.addEventListener('click', e => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.k) {
      ui[b.dataset.k] = b.dataset.v;
    } else if (b.dataset.sort) {
      ui.sort = b.dataset.sort;
    } else if (b.dataset.mk) {
      const k = b.dataset.mk;
      ui.mk = ui.mk.includes(k) ? ui.mk.replace(k, '') : ui.mk + k;
    } else if (b.dataset.mr) {
      ui.mr = b.dataset.mr;
    } else if (b.dataset.mc) {
      ui.mc = b.dataset.mc;
    } else if (b.dataset.clear) {
      if (b.dataset.clear === '*') for (const k in sel) delete sel[k];
      else delete sel[b.dataset.clear];
    } else if (b.dataset.dim) {
      const d = b.dataset.dim, bi = +b.dataset.bin;
      if (sel[d] === bi) delete sel[d]; else sel[d] = bi;
    } else {
      return;
    }
    try { localStorage.setItem(UI_KEY, JSON.stringify(ui)); } catch { /* private mode */ }
    render();
  });

  let rt = null;
  window.addEventListener('resize', () => {
    clearTimeout(rt);
    rt = setTimeout(() => { if (DOC) render(); }, 150);
  });

  async function loadTracks() {
    try {
      const r = await fetch(`${base()}/tracks.json`, { cache: 'no-cache' });
      if (!r.ok) throw new Error(`tracks.json: HTTP ${r.status}`);
      TRK = await r.json();
      PIECES = prepTracks(TRK);
    } catch (e) {
      trkErr = e.message;
    }
    render();
  }

  async function load() {
    bindRose('main', 'rose-cv', 'rose-tip');
    bindRose('rwy', 'rwy-cv', 'rwy-tip');
    try {
      const r = await fetch(`${base()}/patternwx.json`, { cache: 'no-cache' });
      if (!r.ok) throw new Error(`patternwx.json: HTTP ${r.status}`);
      DOC = await r.json();
      ROWS = prep(DOC);
      if (!ROWS.length) throw new Error('patternwx.json: no hours');
      initMap();
      render();
      loadTracks();
    } catch (e) {
      document.getElementById('stats').innerHTML = `<span class="err">${e.message}</span>`;
    }
  }

  // headless checks
  window.PatternWx = { _data: () => DOC, _rows: () => ROWS, _pieces: () => PIECES, _ui: ui, _sel: sel,
    _map: () => M.map, _findings: () => FINDINGS };
  load();
})();
