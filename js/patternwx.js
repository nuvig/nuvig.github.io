// Pattern vs Weather (patternwx.html) — KANP traffic per hour beside the
// KNAK METAR for that hour. Reads one document, patternwx.json on the
// patternwx-data branch (scripts/build_patternwx.py via
// .github/workflows/patternwx.yml; shape in the script's docstring).
// localStorage `kanp_patternwx_base` overrides the base for a local copy.
//
// Every chart is cross-filtered: a selection (a rose cell, a bar) narrows
// every other chart and the hours table, never its own chart. "vs usual"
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

  const ui = Object.assign({ metric: 'o', scale: 'abs', hours: 'day', days: 'all', range: 'all', sort: 'o' },
    (() => { try { return JSON.parse(localStorage.getItem(UI_KEY)) || {}; } catch { return {}; } })());
  const sel = {};        // dim id (or 'rose') → bin index (or rose key)
  let DOC = null, ROWS = [];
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

  async function load() {
    bindRose('main', 'rose-cv', 'rose-tip');
    bindRose('rwy', 'rwy-cv', 'rwy-tip');
    try {
      const r = await fetch(`${base()}/patternwx.json`, { cache: 'no-cache' });
      if (!r.ok) throw new Error(`patternwx.json: HTTP ${r.status}`);
      DOC = await r.json();
      ROWS = prep(DOC);
      if (!ROWS.length) throw new Error('patternwx.json: no hours');
      render();
    } catch (e) {
      document.getElementById('stats').innerHTML = `<span class="err">${e.message}</span>`;
    }
  }

  // headless checks
  window.PatternWx = { _data: () => DOC, _rows: () => ROWS, _ui: ui, _sel: sel };
  load();
})();
