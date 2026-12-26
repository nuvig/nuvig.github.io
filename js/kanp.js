// KANP Flight Tracker — shared utilities + Live tab
// All tabs read the Pi collector (pi/): its API on the home network, else the
// hourly GitHub snapshots. Live = the most recently collected fix.

// Site-specific values (coordinates, radius, runway) come from SITE
// (js/site-config.js) — edit them there, not here.
const KANP = {
  LAT: SITE.tracker.lat,
  LON: SITE.tracker.lon,
  SEARCH_NM: SITE.tracker.radiusNm,   // study/display radius around the field, nm
  NEAR_NM: SITE.tracker.nearNm,       // 1 s poll ring — finer track detail inside it
  POLL_MS: 60_000,        // snapshot mode: the GitHub data only changes hourly
  PI_POLL_MS: 3_000,      // Pi API mode: the collector samples every 3 s
  MAX_AGE_MS: 7 * 86_400_000,
  OBS_KEY: `${SITE.tracker.storagePrefix}_obs`,
  API_KEY: `${SITE.tracker.storagePrefix}_api_base`,
};

// ---------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------
document.addEventListener('DOMContentLoaded', () => {
  // Each tab boots independently: one failing must not kill the others
  // (e.g. leaflet-heat throws on a zero-width map container when the page
  // loads in a hidden/background pane).
  [initTabs, initApiSettings, initLive,
   () => KANPHistory.init(), () => KANPStudy.init(),
   () => KANPRush.init()].forEach(step => {
    try { step(); } catch (e) { console.error('[KANP] init step failed:', e); }
  });
});

// ---------------------------------------------------------------------------
// Tabs
// ---------------------------------------------------------------------------
function initTabs() {
  const activate = (btn, updateHash) => {
    document.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active'));
    document.querySelectorAll('.tab-panel').forEach(p => p.classList.remove('active'));
    btn.classList.add('active');
    document.getElementById(btn.dataset.tab).classList.add('active');
    if (updateHash) {
      // shareable / refresh-stable tab (replaceState: no history spam)
      history.replaceState(null, '', '#' + btn.dataset.tab.replace('tab-', ''));
    }
    // A hidden panel has no layout box, so anything sized from its width was
    // drawn at the fallback width. Re-measure now that the panel is visible.
    if (btn.dataset.tab === 'tab-history') KANPHistory.onShow();
    if (btn.dataset.tab === 'tab-rush') KANPRush.onShow();
    if (btn.dataset.tab === 'tab-live') {
      if (window._liveMap) window._liveMap.invalidateSize();
      ensureAllTimeGrid();
      renderTemporalGrid();
    }
  };

  document.querySelectorAll('.tab-btn').forEach(btn =>
    btn.addEventListener('click', () => activate(btn, true)));

  // restore tab from URL hash (#live / #history / #study); runs before the
  // per-tab init steps, so their "am I the active tab?" checks see the result
  const fromHash = document.querySelector(
    `.tab-btn[data-tab="tab-${location.hash.slice(1)}"]`);
  if (fromHash && !fromHash.classList.contains('active')) activate(fromHash, false);
}

// ---------------------------------------------------------------------------
// Pi API base URL
// ---------------------------------------------------------------------------
KANP.apiBase = function () {
  const saved = localStorage.getItem(KANP.API_KEY);
  if (saved === 'none') return null; // force GitHub-snapshot mode
  if (saved) return saved.replace(/\/+$/, '');
  // Served from the Pi itself? Use same origin.
  if (location.protocol === 'http:' && location.port) return location.origin;
  return null;
};

// ---------------------------------------------------------------------------
// Data routing: Pi API when reachable, GitHub hourly snapshots otherwise
// ---------------------------------------------------------------------------
KANP.getTracks = async function (params, onProgress) {
  if (KANP.apiBase()) {
    try {
      const d = await KANP.apiFetch('/api/tracks', params);
      d._source = 'pi';
      return d;
    } catch (e) {
      console.warn('[KANP] Pi API unreachable, falling back to snapshots:', e.message);
    }
  }
  const d = await KANPStatic.getTracks(params, onProgress);
  d._source = 'github';
  return d;
};

KANP.getStats = async function (params) {
  if (KANP.apiBase()) {
    try {
      const d = await KANP.apiFetch('/api/stats', params);
      d._source = 'pi';
      return d;
    } catch (e) {
      console.warn('[KANP] Pi API unreachable, falling back to snapshots:', e.message);
    }
  }
  const d = await KANPStatic.getStats(params);
  d._source = 'github';
  return d;
};

// The callsign a track was using at time ts. `flights` is [[ts, callsign], …]
// (snapshots only); the Pi API sends just the last one, `flight`.
KANP.flightAt = function (t, ts) {
  const f = t.flights;
  if (!f || !f.length) return t.flight || '';
  let cs = f[0][1];
  for (const [at, name] of f) { if (at > ts) break; cs = name; }
  return cs;
};

KANP.sourceLabel = function (d) {
  if (d._source === 'pi') return 'via Pi database';
  const age = d.snapshot_generated
    ? ` · snapshot ${Math.max(0, Math.round((Date.now() / 1000 - d.snapshot_generated) / 60))} min old`
    : '';
  return `via GitHub snapshot${age}`;
};

KANP.apiFetch = async function (path, params) {
  const base = KANP.apiBase();
  if (!base) throw new Error('No Pi API configured');
  const url = new URL(base + path);
  Object.entries(params || {}).forEach(([k, v]) => {
    if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, v);
  });
  const res = await fetch(url);
  if (!res.ok) throw new Error(`API ${res.status}`);
  return res.json();
};

// The Data Source panel is gone; the Pi API is still auto-detected (same
// origin when served from the Pi) or set manually via
// localStorage.setItem('kanp_api_base', url) in the console.
function initApiSettings() {
  // quiet auto-checks on load (only when the Pi API is reachable)
  if (KANP.apiBase()) {
    KANP.apiFetch('/api/status', {}).then(updateCollectorBadge).catch(() => {});
    KANP.apiFetch('/api/site-traffic', {}).then(updateSiteBadge).catch(() => {});
  }
}

// Website visitor stats (GitHub Pages traffic accumulated by the Pi exporter).
// "visitors" is a sum of GitHub's daily uniques.
function updateSiteBadge(t) {
  if (!t || !t.available || !t.last7) return;
  document.getElementById('site-text').textContent =
    `${t.last7.views.toLocaleString()} views · ` +
    `${t.last7.visitors.toLocaleString()} visitors (7d) · ` +
    `${t.total.views.toLocaleString()} all-time`;
  show('site-wrap');
}

function updateCollectorBadge(s) {
  const wrap = document.getElementById('collector-wrap');
  const txt = document.getElementById('collector-text');
  if (!s || s.positions == null) return;
  const mb = s.db_bytes ? ` · ${(s.db_bytes / 1e6).toFixed(0)} MB` : '';
  const age = s.newest ? Math.round((Date.now() / 1000 - s.newest) / 60) : null;
  const fresh = age == null ? '' : age < 5 ? ' · live' : ` · last data ${age} min ago`;
  txt.textContent = `${Number(s.positions).toLocaleString()} positions${mb}${fresh}`;
  wrap.style.display = '';
}

// ---------------------------------------------------------------------------
// Shared: filter bar → API params
// ---------------------------------------------------------------------------
// onChange (optional) fires when a chip or ‹ › changes the range — the
// History tab reloads on it; the Study tab keeps its Run button.
KANP.initFilterBar = function (barId, onChange) {
  const bar = document.getElementById(barId);

  bar.querySelectorAll('.dow-btn').forEach(b =>
    b.addEventListener('click', () => b.classList.toggle('on')));

  const start = bar.querySelector('[data-f=start]');
  const end = bar.querySelector('[data-f=end]');
  const row = bar.querySelector('[data-f=quick]');
  const chips = [...row.querySelectorAll('.qr-chip')];
  const stepFwd = row.querySelector('.qr-step[data-step="1"]');

  // Two things, kept apart: the chip picks the window's length (anchored on
  // now, or on a calendar day), ‹ › slide whatever window is set by its own
  // span. Stepping leaves the chips — the From/To fields are then the range,
  // and Load no longer slides it back to now.
  const setChip = v => {
    row.dataset.quick = v || '';
    chips.forEach(c => c.classList.toggle('on', !!v && c.dataset.q === v));
  };
  const syncStep = () => {
    if (!stepFwd) return;
    const e = end.value ? new Date(end.value).getTime() : 0;
    stepFwd.disabled = !e || e >= Date.now() - 60_000;   // nothing ahead of now
  };
  const applyQuick = () => {
    const v = row.dataset.quick;
    if (!v) return;
    const now = new Date();
    let s, e = now;
    if (v === 'today') {
      s = new Date(now); s.setHours(0, 0, 0, 0);
    } else if (v === 'yesterday') {
      e = new Date(now); e.setHours(0, 0, 0, 0);
      s = new Date(e.getTime() - 86_400_000);
    } else {
      s = new Date(now.getTime() - Number(v) * 1000);
    }
    start.value = toLocalInput(s);
    end.value = toLocalInput(e);
    syncStep();
  };
  const step = dir => {
    if (!start.value || !end.value) return;
    const s = new Date(start.value), e = new Date(end.value);
    const span = e.getTime() - s.getTime();
    if (span <= 0) return;
    const v = row.dataset.quick;
    if (v === 'today' || v === 'yesterday' || span === 86_400_000) {
      // a calendar-day window steps by calendar days (DST-safe)
      s.setDate(s.getDate() + dir); e.setDate(e.getDate() + dir);
    } else {
      s.setTime(s.getTime() + dir * span); e.setTime(e.getTime() + dir * span);
    }
    if (dir > 0 && e.getTime() > Date.now()) {
      e.setTime(Date.now()); s.setTime(e.getTime() - span);   // clamp at now, keep the span
    }
    setChip('');
    start.value = toLocalInput(s);
    end.value = toLocalInput(e);
    syncStep();
    if (onChange) onChange();
  };
  chips.forEach(c => {
    // width grows with the range: 1 h stays a stub, 30 d / 1 y stretch (log2 of hours)
    const q = c.dataset.q;
    const hours = q === 'today' || q === 'yesterday' ? 24 : Number(q) / 3600;
    c.style.flexGrow = String(1 + Math.log2(Math.max(1, hours)));
    c.addEventListener('click', () => {
      setChip(q);
      applyQuick();
      if (onChange) onChange();
    });
  });
  row.querySelectorAll('.qr-step').forEach(b =>
    b.addEventListener('click', () => step(Number(b.dataset.step))));
  [start, end].forEach(el => el.addEventListener('input', () => { setChip(''); syncStep(); }));
  row._applyQuick = applyQuick;     // readFilters re-applies "last N" against now
  applyQuick();

  KANP.initAltSlider(bar);
};

// Dual-thumb altitude slider that stays in sync with the min_alt / max_alt
// number inputs (readFilters still reads those, so nothing downstream changes).
// Bottom of range (0) means "no floor"; top (40k) means "no ceiling" — both
// map to an empty number input so the filter is unbounded on that end.
KANP.initAltSlider = function (bar) {
  const wrap = bar.querySelector('.dual-range');
  if (!wrap) return;
  const sMin = wrap.querySelector('.alt-min');
  const sMax = wrap.querySelector('.alt-max');
  const fill = wrap.querySelector('.fill');
  const val = bar.querySelector('.alt-range-val');
  const nMin = bar.querySelector('[data-f=min_alt]');
  const nMax = bar.querySelector('[data-f=max_alt]');
  const MAX = +sMax.max;
  const clamp = v => Math.max(0, Math.min(MAX, v));

  const paint = () => {
    const lo = +sMin.value, hi = +sMax.value;
    fill.style.left = `${lo / MAX * 100}%`;
    fill.style.width = `${(hi - lo) / MAX * 100}%`;
    val.textContent = `${lo === 0 ? '0' : lo.toLocaleString()} – ` +
      `${hi >= MAX ? '∞' : hi.toLocaleString()} ft`;
  };

  // slider drag → number inputs
  const fromSlider = mover => {
    let lo = +sMin.value, hi = +sMax.value;
    if (lo > hi) {                       // don't let thumbs cross
      if (mover === sMin) sMax.value = hi = lo;
      else sMin.value = lo = hi;
    }
    nMin.value = lo === 0 ? '' : lo;
    nMax.value = hi >= MAX ? '' : hi;
    paint();
  };
  sMin.addEventListener('input', () => fromSlider(sMin));
  sMax.addEventListener('input', () => fromSlider(sMax));

  // typed number → slider (leave the typed value alone; just reflect it)
  const fromNumber = () => {
    const lo = nMin.value === '' ? 0 : clamp(+nMin.value);
    const hi = nMax.value === '' ? MAX : clamp(+nMax.value);
    sMin.value = Math.min(lo, hi);
    sMax.value = Math.max(lo, hi);
    paint();
  };
  nMin.addEventListener('input', fromNumber);
  nMax.addEventListener('input', fromNumber);

  // scroll wheel over the slider shifts the whole band up/down — "x-raying"
  // the airspace one step per notch. Dispatching 'input' on the thumbs keeps
  // the number inputs in sync and fires any live-reload listeners.
  wrap.addEventListener('wheel', e => {
    e.preventDefault();
    const step = +sMin.step * (e.deltaY < 0 ? 1 : -1);   // wheel up = higher
    const lo = +sMin.value, hi = +sMax.value;
    const shift = Math.max(-lo, Math.min(MAX - hi, step)); // stop at the edges
    if (!shift) return;
    sMin.value = lo + shift;
    sMax.value = hi + shift;
    sMax.dispatchEvent(new Event('input', { bubbles: true }));
  }, { passive: false });

  fromNumber();   // initialise thumbs + fill from any preset number values
};

KANP.readFilters = function (barId) {
  const bar = document.getElementById(barId);
  const get = f => bar.querySelector(`[data-f=${f}]`);

  // re-apply quick range so "last 24 h" means 24 h before *now*, not page load
  const quick = get('quick');
  if (quick && quick.dataset.quick && quick._applyQuick) quick._applyQuick();

  const p = {};
  // Controls are read defensively: the History bar omits some of these
  // (altitude / GA / military are applied client-side there for instant
  // filtering), so any missing control is simply skipped.
  const val = f => { const el = get(f); return el ? el.value : null; };
  const sv = val('start'), ev = val('end');
  if (sv) p.start = Math.floor(new Date(sv).getTime() / 1000);
  if (ev) p.end = Math.floor(new Date(ev).getTime() / 1000);
  if (val('min_alt') != null && val('min_alt') !== '') p.min_alt = val('min_alt');
  if (val('max_alt') != null && val('max_alt') !== '') p.max_alt = val('max_alt');
  if (val('ground') != null) p.ground = val('ground');
  if (val('callsign') && val('callsign').trim()) p.callsign = val('callsign').trim();
  if (val('hours') && val('hours').trim()) p.hours = val('hours').trim();
  if (get('military') && get('military').checked) p.military = 1;
  if (get('ga') && get('ga').checked) p.ga = 1;

  const dowBtns = [...bar.querySelectorAll('.dow-btn')];
  const on = dowBtns.map((b, i) => b.classList.contains('on') ? i : -1).filter(i => i >= 0);
  if (on.length > 0 && on.length < 7) p.dow = on.join(',');

  return p;
};

function toLocalInput(d) {
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

// ---------------------------------------------------------------------------
// Shared: "general aviation" classifier for the GA-only filter.
// GA = everything that isn't a scheduled airliner, regional carrier, large
// transport, or military — so light pistons, twins, turboprops, business
// jets, helicopters, and untyped/experimental aircraft all count. Works from
// the ICAO type designator + military flag, the only identity fields present
// in both the Pi database and the GitHub snapshots. NOTE: the airliner set is
// mirrored in pi/server.py (build_filters) — keep the two in sync.
KANP.AIRLINER_TYPES = new Set([
  // Airbus neo / Boeing MAX (non A3../B7.. designators)
  'A19N', 'A20N', 'A21N', 'B37M', 'B38M', 'B39M', 'B3XM',
  // regional jets
  'CRJ1', 'CRJ2', 'CRJ7', 'CRJ9', 'CRJX', 'BCS1', 'BCS3',
  'E135', 'E145', 'E170', 'E75L', 'E75S', 'E190', 'E195', 'E290', 'E295',
  'RJ1H', 'RJ85', 'RJ70', 'B461', 'B462', 'B463', 'F70', 'F100',
  // regional turboprops
  'AT43', 'AT44', 'AT45', 'AT46', 'AT72', 'AT73', 'AT75', 'AT76',
  'DH8A', 'DH8B', 'DH8C', 'DH8D', 'SF34', 'SB20', 'D328', 'J328',
  // older / large transports
  'MD11', 'MD81', 'MD82', 'MD83', 'MD87', 'MD88', 'MD90', 'DC10', 'DC93', 'DC94',
]);

KANP.isGA = function (t) {
  if (!t || t.military) return false;
  const type = (t.type || '').toUpperCase().trim();
  if (!type) return true;                              // untyped → assume light GA
  if (/^A3..$/.test(type) || /^B7..$/.test(type)) return false;  // Airbus/Boeing airliner families
  return !KANP.AIRLINER_TYPES.has(type);
};

// ---------------------------------------------------------------------------
// Shared: rotorcraft classifier for the helicopters tri-state. ICAO type
// designators seen around KANP (Coast Guard, medevac, Andrews/Belvoir/Quantico
// military, police, news, training) plus the common civil types; the feed's
// description is the fallback for a designator not listed. An untyped track is
// not a helicopter here — say so wherever the filter is offered.
KANP.HELI_TYPES = new Set([
  // Robinson / Guimbal / Schweizer / Enstrom / Hughes-MD
  'R22', 'R44', 'R66', 'G2CA', 'H269', 'S269', 'EN28', 'EN48', 'H500', 'MD50',
  'MD52', 'MD60', 'EXPL',
  // Bell
  'B06', 'B06T', 'B105', 'B212', 'B222', 'B230', 'B407', 'B412', 'B427',
  'B429', 'B430', 'B47G', 'B505', 'UH1', 'UH1Y', 'AH1', 'AH1Z', 'V22',
  // Airbus Helicopters / Eurocopter / Aérospatiale / Sikorsky / Boeing
  'EC20', 'EC25', 'EC30', 'EC35', 'EC45', 'EC55', 'EC75', 'AS32', 'AS3B',
  'AS50', 'AS55', 'AS65', 'ALO2', 'ALO3', 'GAZL', 'PUMA', 'SPUM', 'TIGR',
  'H60', 'S70', 'S76', 'S92', 'S61', 'S64', 'S58T', 'H53', 'H53S', 'H47',
  // Leonardo / Agusta / Westland, Kaman, MBB, NH, Mil
  'A109', 'A119', 'A139', 'A149', 'A169', 'A189', 'AW09', 'EH10', 'LYNX',
  'WG30', 'H64', 'K126', 'K120', 'BK17', 'NH90', 'MI8', 'MI17', 'MI24',
]);

KANP.isHelicopter = function (t) {
  if (!t) return false;
  const type = (t.type || '').toUpperCase().trim();
  if (type && KANP.HELI_TYPES.has(type)) return true;
  if (type) return false;      // a known fixed-wing designator outranks the description
  return /HELICOPTER|ROTORCRAFT/i.test(t.descr || '');
};

// Tri-state filter button: click cycles 0 → 1 → 2 → 0. Text is data-label,
// "<label> hidden", "<label> only"; state lives in data-state so CSS colours it.
KANP.triState = function (btn, onChange) {
  const label = btn.dataset.label;
  const paint = () => {
    const st = Number(btn.dataset.state || 0);
    btn.textContent = st === 1 ? `${label} hidden` : st === 2 ? `${label} only` : label;
  };
  btn.addEventListener('click', () => {
    btn.dataset.state = String((Number(btn.dataset.state || 0) + 1) % 3);
    paint();
    if (onChange) onChange();
  });
  paint();
};
// Apply one tri-state button to a track list; test(track) says membership.
KANP.triFilter = function (btn, tracks, test) {
  const st = Number(btn.dataset.state || 0);
  if (st === 1) return tracks.filter(t => !test(t));
  if (st === 2) return tracks.filter(t => test(t));
  return tracks;
};

// ---------------------------------------------------------------------------
// Shared: arrival / departure classifier for a single track's points.
// "At the field" = within NEAR_NM horizontally and low (on ground, or at/below
// LOW_FT MSL). A track that begins at the field and ends away from it is a
// departure; one that begins away and ends at the field is an arrival. Local
// pattern work (both ends at the field) and overflights (neither) are neither.
// Point tuple is [ts, lat, lon, alt, gs, on_ground], as returned by getTracks.
KANP.FIELD = SITE.tracker.fieldGates;

KANP.distNm = function (lat, lon) {
  const R = 3440.065, r = Math.PI / 180;
  const dLat = (lat - KANP.LAT) * r, dLon = (lon - KANP.LON) * r;
  const a = Math.sin(dLat / 2) ** 2 +
    Math.cos(KANP.LAT * r) * Math.cos(lat * r) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
};

KANP.classifyArrDep = function (points) {
  const n = points ? points.length : 0;
  if (n < 2) return { arrival: false, departure: false };
  const atField = p => p[1] != null && p[2] != null &&
    (p[5] === 1 || (p[3] != null && p[3] <= KANP.FIELD.LOW_FT)) &&
    KANP.distNm(p[1], p[2]) <= KANP.FIELD.NEAR_NM;
  const k = Math.max(1, Math.ceil(n * 0.2));   // examine each end of the track
  let startAt = false, endAt = false;
  for (let i = 0; i < k; i++) if (atField(points[i])) { startAt = true; break; }
  for (let i = 0; i < k; i++) if (atField(points[n - 1 - i])) { endAt = true; break; }
  return { departure: startAt && !endAt, arrival: endAt && !startAt };
};

// ---------------------------------------------------------------------------
// Shared: runway geometry — axis/names/pattern side are defined in
// js/site-config.js (SITE.tracker.runway) with notes on how KANP's true
// axis was fitted from collected ADS-B data.
// ---------------------------------------------------------------------------
KANP.RWY = SITE.tracker.runway;

// "At the field" gates shared by the operations detector (kanp-ops.js) and
// the Lee-traffic filter: tighter than the arrival/departure classifier above
// because KANP pattern altitude (~1,000 ft MSL, ~1 nm out) must NOT count as
// a field contact — only short final, the runway, and initial upwind do.
KANP.OPS_GATES = SITE.tracker.opsGates;

// Runway-relative frame: the two numbers the approach/pattern tools reason in,
// for the named runway end (KANP.RWY.names).
//   along  nm from the field along the extended centerline, POSITIVE on the
//          approach side (where that runway's arrivals come from), negative
//          off its departure end.
//   cross  signed nm from the centerline, POSITIVE to the LEFT of the landing
//          direction — and that holds for *either* end, so left traffic
//          (KANP.RWY.pattern) sits at cross > 0 on both 12 and 30 and circuits
//          to opposite ends stack into one picture.
// Local tangent plane at the field: good to a few feet over pattern distances.
// Used by kanp-final.js (straight-in ranking) and kanp-pattern.js.
KANP.runwayFrame = function (rwyName) {
  const b = (rwyName === KANP.RWY.names[1]
    ? KANP.RWY.axisTrue : KANP.RWY.axisTrue + 180) * Math.PI / 180;
  const ux = Math.sin(b), uy = Math.cos(b);
  const R_NM = 3440.065, r = Math.PI / 180, cosLat = Math.cos(KANP.LAT * r);
  return function (lat, lon) {
    const x = (lon - KANP.LON) * r * R_NM * cosLat;   // east nm
    const y = (lat - KANP.LAT) * r * R_NM;            // north nm
    return { along: x * ux + y * uy, cross: x * uy - y * ux };
  };
};

// Did this track ever touch the field? True for arrivals, departures and
// pattern work alike — the test the "Lee traffic" filter uses.
KANP.fieldContact = function (points) {
  const g = KANP.OPS_GATES;
  for (const p of points || []) {
    if ((p[5] === 1 || (p[3] != null && p[3] <= g.LOW_FT)) &&
        KANP.distNm(p[1], p[2]) <= g.NEAR_NM) return true;
  }
  return false;
};

// Douglas-Peucker track simplification (mirror of pi/trackutil.py). Drops only
// points that don't change a track's shape, so turns stay crisp — used
// client-side purely to keep very large multi-day snapshot ranges drawable
// (the exporter/API already simplify what they serve). Point: [ts,lat,lon,alt,gs,og].
KANP.simplifyTrack = function (pts, epsNm, near) {
  // near = { lat, lon, nm, eps }: inside that ring the tolerance is `eps`
  // (0 keeps every fix — the collector samples the pattern at 1 Hz and the
  // Pi kept them all; coarsening them away here undid that on any range big
  // enough to trip the draw limit). The run breaks at each ring crossing so
  // neither tolerance leaks across it — same rule as pi/trackutil.py.
  if (near && (!(near.nm > 0) || near.eps === epsNm)) near = null;
  const n = pts.length;
  if (n <= 2 || (epsNm <= 0 && !near)) return pts;
  const NM_DEG = 60, GAP = 300, BUCKET = 500;
  const cosLat = Math.cos(pts[0][1] * Math.PI / 180);
  const colour = p => (p[5] ? 'g' : p[3] == null ? 'u' : Math.floor(p[3] / BUCKET));
  const inNear = near ? (p => {
    const dy = (p[1] - near.lat) * NM_DEG, dx = (p[2] - near.lon) * NM_DEG * cosLat;
    return dx * dx + dy * dy <= near.nm * near.nm;
  }) : (() => false);
  const keep = new Uint8Array(n);
  keep[0] = keep[n - 1] = 1;
  const rdp = (lo, hi, eps) => {
    if (!(eps > 0)) { for (let k = lo; k <= hi; k++) keep[k] = 1; return; }
    const stack = [[lo, hi]];
    while (stack.length) {
      const [a, b] = stack.pop();
      if (b <= a + 1) continue;
      const ax = pts[a][2] * cosLat, ay = pts[a][1];
      const bx = pts[b][2] * cosLat, by = pts[b][1];
      const dx = bx - ax, dy = by - ay, seg2 = dx * dx + dy * dy;
      let dmax = -1, idx = -1;
      for (let k = a + 1; k < b; k++) {
        const px = pts[k][2] * cosLat, py = pts[k][1];
        let d;
        if (seg2 === 0) d = Math.hypot(px - ax, py - ay);
        else {
          let t = ((px - ax) * dx + (py - ay) * dy) / seg2;
          t = t < 0 ? 0 : t > 1 ? 1 : t;
          d = Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
        }
        if (d > dmax) { dmax = d; idx = k; }
      }
      if (idx >= 0 && dmax * NM_DEG > eps) { keep[idx] = 1; stack.push([a, idx], [idx, b]); }
    }
  };
  let segStart = 0, prev = colour(pts[0]), nearRun = inNear(pts[0]);
  for (let i = 1; i < n; i++) {
    const c = colour(pts[i]);
    if (c !== prev) { keep[i] = 1; keep[i - 1] = 1; prev = c; }
    const nowNear = inNear(pts[i]);
    if (pts[i][0] - pts[i - 1][0] > GAP || nowNear !== nearRun) {
      keep[i - 1] = 1; keep[i] = 1;
      rdp(segStart, i - 1, nearRun ? near.eps : epsNm);
      segStart = i; nearRun = nowNear;
    }
  }
  rdp(segStart, n - 1, nearRun ? near.eps : epsNm);
  const out = [];
  for (let i = 0; i < n; i++) if (keep[i]) out.push(pts[i]);
  return out;
};

// ---------------------------------------------------------------------------
// Shared: size a chart canvas for the device pixel ratio so text and bars
// stay crisp on HiDPI / scaled displays. Returns a ctx pre-scaled so all
// drawing code keeps working in CSS-pixel coordinates.
// ---------------------------------------------------------------------------
// Usable width inside an element: clientWidth still counts padding, so a
// canvas sized from it overflows the card it lives in.
KANP.contentWidth = function (el) {
  const cs = getComputedStyle(el);
  const w = el.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
  return w > 0 ? w : 620;
};

KANP.setupCanvas = function (canvas, W, H) {
  const dpr = Math.max(1, window.devicePixelRatio || 1);
  canvas.width = Math.round(W * dpr);
  canvas.height = Math.round(H * dpr);
  canvas.style.width = W + 'px';
  canvas.style.height = H + 'px';
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, W, H);
  return ctx;
};

// ---------------------------------------------------------------------------
// Shared: simple canvas bar chart (Traffic Study + Operations sections)
// ---------------------------------------------------------------------------
KANP.drawBars = function (canvas, labels, values, opts = {}) {
  const W = KANP.contentWidth(canvas.parentElement);
  const H = opts.height || 160;
  const ctx = KANP.setupCanvas(canvas, W, H);

  // values: number[] (plain bars) or number[][] (stacked series per bar)
  const stacked = Array.isArray(values[0]);
  const totals = stacked ? values.map(v => v.reduce((a, b) => a + b, 0)) : values;

  if (!totals.length || !totals.some(v => v > 0)) {
    ctx.fillStyle = '#444';
    ctx.font = '13px sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('no data in range', W / 2, H / 2);
    return;
  }

  const PAD_L = 44, PAD_B = 22, PAD_T = 8;
  const plotW = W - PAD_L - 6;
  const plotH = H - PAD_T - PAD_B;
  const maxV = Math.max(1, ...totals);
  const bw = plotW / totals.length;

  // y grid + labels
  ctx.strokeStyle = '#2a2a2a';
  ctx.fillStyle = '#666';
  ctx.font = '10px sans-serif';
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  for (let i = 0; i <= 4; i++) {
    const v = maxV * i / 4;
    const y = PAD_T + plotH - plotH * i / 4;
    ctx.beginPath();
    ctx.moveTo(PAD_L, y);
    ctx.lineTo(W - 6, y);
    ctx.stroke();
    ctx.fillText(Math.round(v).toLocaleString(), PAD_L - 5, y);
  }

  // bars
  for (let i = 0; i < totals.length; i++) {
    const x = PAD_L + i * bw + 1, w = Math.max(1, bw - 2);
    if (stacked) {
      let y = PAD_T + plotH;
      values[i].forEach((v, s) => {
        const h = plotH * v / maxV;
        const colors = opts.stackColors || ['#4a9eff', '#22c55e', '#f0c040'];
        ctx.fillStyle = colors[s % colors.length];
        ctx.fillRect(x, y - h, w, h);
        y -= h;
      });
    } else {
      const h = plotH * totals[i] / maxV;
      ctx.fillStyle = opts.color ? opts.color(i) : '#4a9eff';
      ctx.fillRect(x, PAD_T + plotH - h, w, h);
    }
  }

  // x labels (sparse)
  const every = Math.ceil(labels.length / (opts.maxTicks || 12));
  ctx.fillStyle = '#666';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  for (let i = 0; i < labels.length; i += every) {
    ctx.fillText(String(labels[i]), PAD_L + i * bw + bw / 2, PAD_T + plotH + 5);
  }
};

// ---------------------------------------------------------------------------
// Shared: tar1090-style altitude color (dump1090-fa ColorByAlt)
// ---------------------------------------------------------------------------
KANP.altColor = function (alt, onGround) {
  if (onGround) return 'hsl(120,100%,30%)';
  if (alt == null) return 'hsl(0,0%,40%)';
  // hue: 2000 ft → 20, 10000 ft → 140, 40000 ft → 300
  let h;
  if (alt <= 2000) h = 20;
  else if (alt <= 10000) h = 20 + (alt - 2000) / 8000 * 120;
  else if (alt <= 40000) h = 140 + (alt - 10000) / 30000 * 160;
  else h = 300;
  return `hsl(${Math.round(h)},85%,50%)`;
};

// ---------------------------------------------------------------------------
// Shared: 7×24 heat grid renderer (Live all-time, History week, Study, GA ops)
// opts.unit names what a cell counts, for the hover tooltip ("aircraft", "ops").
// ---------------------------------------------------------------------------
KANP.renderGrid = function (canvas, grid, opts = {}) {
  const W = KANP.contentWidth(canvas.parentElement);
  const H = 168;
  const ctx = KANP.setupCanvas(canvas, W, H);

  const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  const PAD_L = 38, PAD_T = 10, PAD_B = 26;
  const cellW = (W - PAD_L) / 24;
  const cellH = (H - PAD_T - PAD_B) / 7;
  const maxVal = Math.max(1, ...grid.flat());
  const outage = opts.outage || null;        // 7×24 mask, see KANP.outageMask

  attachGridHover(canvas, { grid, outage, PAD_L, PAD_T, cellW, cellH,
                            unit: opts.unit || 'aircraft' });

  for (let d = 0; d < 7; d++) {
    for (let h = 0; h < 24; h++) {
      const x = PAD_L + h * cellW + 1, y = PAD_T + d * cellH + 1;
      const w = cellW - 2, hh = cellH - 2;
      if (outage && outage[d][h]) { hatchCell(ctx, x, y, w, hh); continue; }
      ctx.fillStyle = heatColor(grid[d][h] / maxVal);
      ctx.fillRect(x, y, w, hh);
    }
  }

  ctx.fillStyle = '#666';
  ctx.font = `${Math.min(11, Math.floor(cellH * 0.65))}px sans-serif`;
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  DAYS.forEach((day, i) => ctx.fillText(day, PAD_L - 4, PAD_T + i * cellH + cellH / 2));

  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  [0, 6, 12, 18].forEach(h => {
    const label = h === 0 ? '12a' : h < 12 ? `${h}a` : h === 12 ? '12p' : `${h - 12}p`;
    ctx.fillText(label, PAD_L + h * cellW + cellW / 2, PAD_T + 7 * cellH + 5);
  });

  // Trailing-window grids (opts.now): only today's row mixes ages — left of
  // the current time is fresh, right of it is the same weekday a week ago.
  // Draw a "now" line at that boundary in today's row.
  if (opts.now) {
    const t = new Date();
    const d = (t.getDay() + 6) % 7;
    const x = PAD_L + (t.getHours() + t.getMinutes() / 60) * cellW;
    const y = PAD_T + d * cellH;
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(x, y - 2);
    ctx.lineTo(x, y + cellH + 2);
    ctx.stroke();
    ctx.fillStyle = '#fff';
    ctx.font = '9px sans-serif';
    ctx.textBaseline = 'middle';
    const right = t.getHours() < 12;         // put the label where there's room
    ctx.textAlign = right ? 'left' : 'right';
    ctx.fillText('now', x + (right ? 4 : -4), y + cellH / 2);
  }
};

// Hover a heat-grid cell → floating tooltip with the day, hour and value.
// The geometry is re-stashed on every render (the grid resizes with the card),
// but the listeners are bound only once per canvas.
const DAYS_FULL = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday',
                   'Saturday', 'Sunday'];

function gridTip() {
  let el = document.getElementById('kanp-grid-tip');
  if (!el) {
    el = document.createElement('div');
    el.id = 'kanp-grid-tip';
    el.className = 'grid-tip';
    document.body.appendChild(el);
  }
  return el;
}

function attachGridHover(canvas, geom) {
  canvas._grid = geom;
  if (canvas._gridHoverBound) return;
  canvas._gridHoverBound = true;
  canvas.style.cursor = 'crosshair';

  canvas.addEventListener('mousemove', e => {
    const g = canvas._grid;
    const h = Math.floor((e.offsetX - g.PAD_L) / g.cellW);
    const d = Math.floor((e.offsetY - g.PAD_T) / g.cellH);
    if (h < 0 || h > 23 || d < 0 || d > 6) return hideGridTip();

    const v = g.grid[d][h];
    const hr = n => n === 0 ? '12am' : n < 12 ? `${n}am` : n === 12 ? '12pm' : `${n - 12}pm`;
    const tip = gridTip();
    tip.innerHTML =
      `<strong>${DAYS_FULL[d]} ${hr(h)}–${hr((h + 1) % 24)}</strong><br>` +
      (g.outage && g.outage[d][h] ? 'outage' : `${v.toLocaleString()} ${g.unit}`);
    tip.style.display = 'block';
    // keep the tooltip on-screen near the pointer
    const r = tip.getBoundingClientRect();
    const x = Math.min(e.clientX + 12, window.innerWidth - r.width - 6);
    const y = Math.max(6, e.clientY - r.height - 10);
    tip.style.left = `${x}px`;
    tip.style.top = `${y}px`;
  });
  canvas.addEventListener('mouseleave', hideGridTip);
}

function hideGridTip() {
  const el = document.getElementById('kanp-grid-tip');
  if (el) el.style.display = 'none';
}

// ---------------------------------------------------------------------------
// Shared: all GA traffic in the airspace as a 7×24 grid — unique GA aircraft
// anywhere in the collection radius, NOT just operations at the field (a GA
// aircraft transiting overhead at 2 a.m. counts). Same stats source as the
// all-traffic grid, filtered to GA.
// ---------------------------------------------------------------------------
KANP.gaTrafficGrid = async function (start, end) {
  const s = await KANP.getStats({ start, end, ga: 1 });
  return {
    grid: s.grid_unique_aircraft,
    label: `${Number(s.totals.aircraft).toLocaleString()} GA aircraft · ` +
      `${Number(s.totals.samples).toLocaleString()} reports · ${KANP.sourceLabel(s)}`,
  };
};

// ---------------------------------------------------------------------------
// Shared: unique aircraft that operated at KANP, as a 7×24 grid. Any aircraft
// that touched the field counts — arrivals, departures and pattern work — and
// each is counted once per hour cell it appears in.
// ---------------------------------------------------------------------------
KANP.kanpTrafficGrid = async function (start, end) {
  // Snapshot mode: the per-day stats sidecars answer this from a few hundred
  // KB per day — the getTracks path below would download every raw day file
  // in the window. Fall through when sidecars aren't available (or on the
  // LAN, where the Pi computes this cheaply server-side).
  if (!KANP.apiBase()) {
    try {
      const g = await KANPStatic.getFieldGrid(start, end);
      if (g) return g;
    } catch (e) {
      console.warn('[KANP] field grid via stats sidecars failed:', e.message);
    }
  }
  const d = await KANP.getTracks({
    start, end, ground: 'include',
    max_dist: 4, max_alt: 3500, max_points: 400000,
  });
  const tracks = d.tracks.filter(t => KANP.fieldContact(t.points));
  const sets = Array.from({ length: 7 }, () => Array.from({ length: 24 }, () => new Set()));
  tracks.forEach(t => t.points.forEach(p => {
    const dt = new Date(p[0] * 1000);
    sets[(dt.getDay() + 6) % 7][dt.getHours()].add(t.hex);
  }));
  const grid = sets.map(row => row.map(s => s.size));
  return {
    grid,
    label: `${tracks.length.toLocaleString()} aircraft at KANP · ${KANP.sourceLabel(d)}`,
  };
};

// ---------------------------------------------------------------------------
// Shared: a heat-grid card toggling between all traffic, all GA ops, and
// KANP-only traffic. The all-traffic grid is supplied by the caller (each tab
// already fetches its own stats); the other two are fetched lazily on first
// selection and then cached.
// ---------------------------------------------------------------------------
KANP.HEAT_METRICS = {
  all:  { unit: 'aircraft',    titleKey: 'titleAll' },
  ga:   { unit: 'GA aircraft', titleKey: 'titleGa',   loading: 'Loading GA traffic…',
          fail: 'Could not load GA traffic.',        load: KANP.gaTrafficGrid },
  kanp: { unit: 'aircraft',    titleKey: 'titleKanp', loading: 'Loading KANP traffic…',
          fail: 'Could not load KANP traffic.',      load: KANP.kanpTrafficGrid },
};

KANP.initHeatPanel = function (cfg) {
  const canvas = document.getElementById(cfg.canvasId);
  const empty = document.getElementById(cfg.emptyId);
  const label = document.getElementById(cfg.labelId);
  const title = document.getElementById(cfg.titleId);
  const toggle = canvas.closest('.tab-panel').querySelector('[data-heat-toggle]');

  let metric = 'all';
  let outage = null;             // from the all-traffic grid, drawn on every metric
  const data = {};
  const pending = {};
  const titleFor = m => cfg[KANP.HEAT_METRICS[m].titleKey] + ' — hour of day × day of week';

  const paint = () => {
    const d = data[metric];
    title.textContent = titleFor(metric);
    if (!d) return;
    empty.style.display = 'none';
    canvas.style.display = 'block';
    label.textContent = d.label;
    KANP.renderGrid(canvas, d.grid,
      { unit: KANP.HEAT_METRICS[metric].unit, now: cfg.markNow, outage });
  };

  const select = async btn => {
    const m = metric = btn.dataset.metric;
    toggle.querySelectorAll('.mini-btn').forEach(b => b.classList.toggle('on', b === btn));
    const spec = KANP.HEAT_METRICS[m];

    if (!data[m] && spec.load) {
      canvas.style.display = 'none';
      empty.style.display = 'block';
      empty.textContent = spec.loading;
      title.textContent = titleFor(m);
      try {
        const { start, end } = cfg.range();
        pending[m] = pending[m] || spec.load(start, end);
        data[m] = await pending[m];
      } catch (e) {
        pending[m] = null;
        if (metric === m) empty.textContent = spec.fail;
        console.warn(`[KANP] ${m} grid failed:`, e.message);
        return;
      }
      if (metric !== m) return;      // user toggled away while it loaded
    }
    paint();
  };

  toggle.querySelectorAll('.mini-btn').forEach(btn =>
    btn.addEventListener('click', () => select(btn)));

  return {
    setAll(d) {
      data.all = d;
      outage = cfg.markOutage ? KANP.outageMask(d.grid, { until: d.until }) : null;
      if (metric === 'all') paint();
    },
    render() { if (data[metric]) paint(); },
  };
};

// Diagonal hatching for a grid cell the collector missed (KANP.outageMask) —
// distinct from the near-black of a quiet hour.
function hatchCell(ctx, x, y, w, h) {
  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y, w, h);
  ctx.clip();
  ctx.fillStyle = '#111';
  ctx.fillRect(x, y, w, h);
  ctx.strokeStyle = '#555';
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let o = -h; o < w; o += 4) {
    ctx.moveTo(x + o, y + h);
    ctx.lineTo(x + o + h, y);
  }
  ctx.stroke();
  ctx.restore();
}

// 7×24 mask of the hours the collector missed, for a trailing-7-days grid of
// distinct aircraft. Every hour of the week sees traffic here — the quietest,
// ~3 a.m., still runs 20+ aircraft — so fewer than COV_MIN is an outage, not a
// quiet hour (the rule scripts/build_rush.py uses too). An hour that had not
// ended when the data did (`until`: the snapshot's generated time; now for the
// Pi API) is in progress or not yet published, not missing, and stays unmasked.
KANP.COV_MIN = 3;
KANP.outageMask = function (grid, opts = {}) {
  const now = new Date();
  const until = opts.until ? opts.until * 1000 : now.getTime();
  const today = (now.getDay() + 6) % 7;
  return grid.map((row, d) => row.map((v, h) => {
    if (v >= KANP.COV_MIN) return false;
    // the most recent local hour this cell stands for
    let t = new Date(now.getFullYear(), now.getMonth(),
                     now.getDate() - ((today - d + 7) % 7), h);
    if (t > now) t = new Date(t.getFullYear(), t.getMonth(), t.getDate() - 7, h);
    return t.getTime() + 3_600_000 <= until;
  }));
};

function heatColor(t) {
  if (t <= 0) return '#111';
  const stops = [
    [0.0, [17, 17, 46]], [0.25, [0, 119, 182]], [0.5, [0, 180, 216]],
    [0.75, [240, 192, 64]], [1.0, [239, 68, 68]],
  ];
  for (let i = 1; i < stops.length; i++) {
    const [t0, c0] = stops[i - 1];
    const [t1, c1] = stops[i];
    if (t <= t1) {
      const u = (t - t0) / (t1 - t0);
      return `rgb(${Math.round(c0[0] + (c1[0] - c0[0]) * u)},${Math.round(c0[1] + (c1[1] - c0[1]) * u)},${Math.round(c0[2] + (c1[2] - c0[2]) * u)})`;
    }
  }
  return 'rgb(239,68,68)';
}

// ---------------------------------------------------------------------------
// Shared: base + overlay layers (Live and History maps)
// ---------------------------------------------------------------------------
KANP.baseLayers = function () {
  return {
    'Dark': L.tileLayer('https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png?key=' + SITE.basemap.cartoKey, {
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OSM</a> &copy; <a href="https://carto.com/">CARTO</a>',
      subdomains: 'abcd', maxZoom: 19,
    }),
    'Streets': L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>', maxZoom: 19,
    }),
    'Satellite': L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', {
      attribution: '&copy; Esri', maxZoom: 19,
    }),
  };
};

KANP.overlayLayers = function () {
  return {
    'VFR Sectional': L.tileLayer(
      'https://tiles.arcgis.com/tiles/ssFJjBXIUyZDrSYZ/arcgis/rest/services/VFR_Sectional/MapServer/tile/{z}/{y}/{x}', {
        attribution: 'FAA', opacity: 0.75,
        minNativeZoom: 8, maxNativeZoom: 12, maxZoom: 19,
      }),
    // Same FAA tiles, color-inverted via CSS (.inverted-tiles) so the chart
    // reads dark and the bright altitude-colored trails keep their contrast.
    'VFR Sectional (inverted)': L.tileLayer(
      'https://tiles.arcgis.com/tiles/ssFJjBXIUyZDrSYZ/arcgis/rest/services/VFR_Sectional/MapServer/tile/{z}/{y}/{x}', {
        attribution: 'FAA', opacity: 0.75, className: 'inverted-tiles',
        minNativeZoom: 8, maxNativeZoom: 12, maxZoom: 19,
      }),
    'VFR Terminal (TAC)': L.tileLayer(
      'https://tiles.arcgis.com/tiles/ssFJjBXIUyZDrSYZ/arcgis/rest/services/VFR_Terminal/MapServer/tile/{z}/{y}/{x}', {
        attribution: 'FAA', opacity: 0.8,
        minNativeZoom: 10, maxNativeZoom: 12, maxZoom: 19,
      }),
    // FAA publishes IFR enroute as IFR_AreaLow (low altitude) and IFR_High.
    // Native zoom ranges verified against the tile service — outside them the
    // server 404s, so let Leaflet upscale instead of requesting missing tiles.
    'IFR Enroute Low': L.tileLayer(
      'https://tiles.arcgis.com/tiles/ssFJjBXIUyZDrSYZ/arcgis/rest/services/IFR_AreaLow/MapServer/tile/{z}/{y}/{x}', {
        attribution: 'FAA', opacity: 0.8,
        minNativeZoom: 7, maxNativeZoom: 12, maxZoom: 19,
      }),
    'IFR Enroute High': L.tileLayer(
      'https://tiles.arcgis.com/tiles/ssFJjBXIUyZDrSYZ/arcgis/rest/services/IFR_High/MapServer/tile/{z}/{y}/{x}', {
        attribution: 'FAA', opacity: 0.8,
        minNativeZoom: 5, maxNativeZoom: 9, maxZoom: 19,
      }),
    'Weather (NEXRAD)': L.tileLayer(
      'https://mesonet.agron.iastate.edu/cache/tile.py/1.0.0/nexrad-n0q-900913/{z}/{x}/{y}.png', {
        attribution: 'IEM NEXRAD', opacity: 0.55, maxZoom: 19,
      }),
  };
};

// Add an opacity slider under each overlay row inside a Leaflet layers
// control. `overlays` must be the same object passed to L.control.layers —
// the control renders its rows in insertion order, so the Nth row is the Nth
// overlay. Any layer with a setOpacity method gets a slider (tile layers have
// one; custom layers like the History tab's TrackCanvas provide their own).
KANP.addOpacitySliders = function (control, overlays) {
  const rows = control.getContainer()
    .querySelectorAll('.leaflet-control-layers-overlays label');
  Object.values(overlays).forEach((layer, i) => {
    const row = rows[i];
    if (!row || typeof layer.setOpacity !== 'function') return;
    const slider = document.createElement('input');
    slider.type = 'range';
    slider.min = 0; slider.max = 100;
    slider.value = Math.round(((layer.options && layer.options.opacity) ?? 1) * 100);
    slider.className = 'layer-opacity';
    slider.title = 'Layer opacity';
    L.DomEvent.disableClickPropagation(slider);
    L.DomEvent.on(slider, 'pointerdown touchstart mousedown', L.DomEvent.stopPropagation);
    slider.addEventListener('input', () => layer.setOpacity(slider.value / 100));
    row.appendChild(slider);
  });
};

KANP.addAirport = function (map) {
  L.marker([KANP.LAT, KANP.LON], {
    icon: L.divIcon({
      html: '<div style="font-size:22px;line-height:1;filter:drop-shadow(0 0 4px #fff)">✈</div>',
      className: '', iconAnchor: [11, 11],
    }),
    interactive: false,
  }).addTo(map).bindTooltip('KANP — Lee Airport');

  [15, 30, 60].forEach(nm => L.circle([KANP.LAT, KANP.LON], {
    radius: nm * 1852, color: '#444', weight: 1, fill: false, interactive: false,
  }).addTo(map));

  // The 1 s poll ring: tracks inside it are sampled every second and exported
  // with a finer simplification tolerance, so they carry more shape and time
  // detail than the 3 s wide poll gives everywhere else.
  if (KANP.NEAR_NM > 0) {
    L.circle([KANP.LAT, KANP.LON], {
      radius: KANP.NEAR_NM * 1852, color: '#8a8f98', weight: 1,
      dashArray: '4 4', fill: false, interactive: false,
    }).addTo(map);
  }
};

// ===========================================================================
// LIVE TAB — latest positions from the Pi collector
// ===========================================================================
// Reads the same source as History (the Pi API on the home network, else the
// hourly GitHub snapshot). The browser no longer calls a third-party ADS-B API
// directly — those dropped CORS — so "live" is the most recently collected fix,
// shown with a freshness label. Session heat/temporal history stays in
// localStorage as before.
const LIVE_WINDOW_S = 3600;   // pull the last hour of tracks
const RECENT_S = 300;         // "current" = last fix within 5 min of the newest fix

let liveMap, heatLayer, aircraftLayer, pollTimer;

function initLive() {
  // Fixed circular scope: the container is a circle (CSS) and the view is
  // locked to frame exactly the 60 nm collection ring — no pan, no zoom, no
  // controls (Leaflet corner controls would sit outside the circle's clip;
  // attribution lives in the HTML credit line under the map instead).
  liveMap = L.map('map', {
    zoomControl: false, attributionControl: false,
    dragging: false, scrollWheelZoom: false, doubleClickZoom: false,
    touchZoom: false, boxZoom: false, keyboard: false,
    zoomSnap: 0,
  }).setView([KANP.LAT, KANP.LON], 8);
  window._liveMap = liveMap;

  KANP.baseLayers()['Dark'].addTo(liveMap);

  // frame the data ring exactly; re-fit whenever the container resizes
  // (invalidateSize fires 'resize'). Skip while the tab is hidden — a
  // zero-size container makes getBoundsZoom nonsense.
  const fitRing = () => {
    const sz = liveMap.getSize();
    if (sz.x < 10 || sz.y < 10) return;
    liveMap.fitBounds(
      L.latLng(KANP.LAT, KANP.LON).toBounds(KANP.SEARCH_NM * 1852 * 2),
      { padding: [0, 0], animate: false });
  };
  fitRing();
  liveMap.on('resize', fitRing);
  new ResizeObserver(() => liveMap.invalidateSize())
    .observe(document.getElementById('map'));

  KANP.addAirport(liveMap);

  // deliberately subtle: the heat is background texture, not the main event
  heatLayer = L.heatLayer([], {
    radius: 14, blur: 18, maxZoom: 13, minOpacity: 0.05,
    gradient: { 0.1: '#0077b6', 0.4: '#00b4d8', 0.65: '#f0c040', 1.0: '#ef4444' },
  });
  try {
    heatLayer.addTo(liveMap);
  } catch (e) {
    // zero-width container: leaflet-heat can't draw yet — attach once the
    // map first gets real dimensions (invalidateSize fires 'resize')
    liveMap.once('resize', () => {
      try { heatLayer.addTo(liveMap); renderFromStorage(); } catch { /* still hidden */ }
    });
  }
  aircraftLayer = L.layerGroup().addTo(liveMap);

  const ro = new ResizeObserver(() => renderTemporalGrid());
  ro.observe(document.getElementById('temporal-canvas').parentElement);

  renderFromStorage();
  if (document.getElementById('tab-live').classList.contains('active')) ensureAllTimeGrid();
  // Poll fast only when the Pi API is answering — hammering the hourly
  // GitHub snapshots (or a dead network) every few seconds buys nothing.
  const poll = async () => {
    const source = await fetchNow();
    if (document.hidden) { pollTimer = null; return; }  // resumes on visibilitychange
    pollTimer = setTimeout(poll, source === 'pi' ? KANP.PI_POLL_MS : KANP.POLL_MS);
  };
  poll();

  // don't poll while the page sits in a background tab; catch up on return
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      clearTimeout(pollTimer);
      pollTimer = null;
    } else if (!pollTimer) {
      poll();
    }
  });
}

async function fetchNow() {
  // only before the first data lands — at fast Pi polls this would flicker
  if (!KANP._liveNewest) setStatus('yellow', 'Loading…');
  try {
    const now = Math.floor(Date.now() / 1000);
    const data = await KANP.getTracks({ start: now - LIVE_WINDOW_S, end: now, ground: 'include' });

    // the newest fix across all tracks anchors what counts as "current"
    let newest = 0;
    for (const t of data.tracks) {
      const last = t.points[t.points.length - 1];
      if (last && last[0] > newest) newest = last[0];
    }

    // one marker per aircraft: its last fix, if close to the newest fix.
    // points carry no heading, so derive it from the previous fix.
    const ac = [];
    for (const t of data.tracks) {
      const p = t.points[t.points.length - 1];
      if (!p || p[0] < newest - RECENT_S) continue;
      const prev = t.points[t.points.length - 2];
      ac.push({
        lat: p[1], lon: p[2], hex: t.hex, flight: t.flight, reg: t.reg, type: t.type,
        alt_baro: p[5] ? 'ground' : p[3], gs: p[4], military: t.military,
        track: prev ? bearing(prev[1], prev[2], p[1], p[2]) : 0,
      });
    }

    // only fold a genuinely new snapshot into the session history, at most
    // once a minute — fast Pi polls would otherwise flood localStorage, and
    // the public snapshot updates hourly so re-storing it would dupe it
    if (newest && newest !== KANP._liveNewest &&
        Date.now() - (KANP._lastObsMs || 0) >= KANP.POLL_MS) {
      KANP._liveNewest = newest;
      KANP._lastObsMs = Date.now();
      storeObs(ac);
      renderFromStorage();
    }
    renderLiveAircraft(ac);

    const ageMin = newest ? Math.max(0, Math.round((Date.now() / 1000 - newest) / 60)) : null;
    const viaPi = data._source === 'pi';
    const fresh = ageMin != null && ageMin <= 2;
    setStatus(fresh ? 'green' : 'yellow',
      ageMin == null ? 'No recent data'
        : fresh && viaPi ? 'Live · via Pi'
          : `${viaPi ? 'via Pi' : 'Snapshot'} · collected ${ageMin} min ago`);
    show('ac-count-wrap');
    document.getElementById('ac-num').textContent = ac.length;
    show('update-wrap');
    document.getElementById('update-time').textContent = new Date().toLocaleTimeString();
    return data._source;
  } catch (err) {
    setStatus('red', 'No data — try History / Traffic Study');
    console.warn('[KANP] live latest-positions failed:', err.message);
    return null;
  }
}

// initial-bearing (great-circle) from point 1 to point 2, degrees
function bearing(lat1, lon1, lat2, lon2) {
  const r = Math.PI / 180;
  const y = Math.sin((lon2 - lon1) * r) * Math.cos(lat2 * r);
  const x = Math.cos(lat1 * r) * Math.sin(lat2 * r) -
    Math.sin(lat1 * r) * Math.cos(lat2 * r) * Math.cos((lon2 - lon1) * r);
  return (Math.atan2(y, x) / r + 360) % 360;
}

function getObs() {
  try { return JSON.parse(localStorage.getItem(KANP.OBS_KEY) || '[]'); }
  catch { return []; }
}

function storeObs(ac) {
  const now = Date.now();
  const obs = getObs();
  obs.push({
    ts: now,
    ac: ac.map(a => ({
      lat: a.lat, lon: a.lon, hex: a.hex,
      cs: (a.flight || '').trim(),
      alt: a.alt_baro, gs: a.gs, trk: a.track,
    })),
  });
  const pruned = obs.filter(o => o.ts > now - KANP.MAX_AGE_MS);
  try {
    localStorage.setItem(KANP.OBS_KEY, JSON.stringify(pruned));
  } catch {
    const trimmed = pruned.slice(Math.floor(pruned.length * 0.25));
    try { localStorage.setItem(KANP.OBS_KEY, JSON.stringify(trimmed)); } catch { /* give up */ }
  }
}

function renderLiveAircraft(ac) {
  aircraftLayer.clearLayers();
  ac.forEach(a => {
    const heading = a.track ?? 0;
    const label = (a.flight || '').trim() || a.hex || '?';
    const onGround = a.alt_baro === 'ground';
    const altN = typeof a.alt_baro === 'number' ? a.alt_baro : null;
    const alt = onGround ? 'ground' : altN != null ? `${altN.toLocaleString()} ft` : '— ft';
    const gs = a.gs != null ? ` · ${Math.round(a.gs)} kts` : '';
    const color = KANP.altColor(altN, onGround);

    const icon = L.divIcon({
      html: `<div style="font-size:15px;transform:rotate(${heading}deg);transform-origin:center;
                         filter:drop-shadow(0 0 3px ${color});color:${color};line-height:1">✈</div>`,
      className: '', iconAnchor: [7, 7],
    });

    L.marker([a.lat, a.lon], { icon })
      .bindTooltip(`<strong>${label}</strong><br>${alt}${gs}`, { sticky: true, className: 'kanp-tip' })
      .addTo(aircraftLayer);
  });
}

function renderFromStorage() {
  const obs = getObs();
  const pts = [];
  obs.forEach(o => o.ac.forEach(a => { if (a.lat && a.lon) pts.push([a.lat, a.lon, 0.35]); }));
  if (heatLayer && liveMap && liveMap.hasLayer(heatLayer)) heatLayer.setLatLngs(pts);
}

// ---------------------------------------------------------------------------
// All-time hour × day-of-week grid: unique aircraft from the full collector
// dataset (Pi database, or every published day snapshot — up to the snapshot
// window; 60 days, not 62, because KANPStatic.datesInRange caps at 62 iterated
// dates from `start`, so asking for 62 would push today past the cap). Day
// files are big, so the computed grid is cached in localStorage and reused
// for an hour (the snapshots update hourly anyway).
// ---------------------------------------------------------------------------
KANP.GRID_CACHE_KEY = 'kanp_alltime_grid_v2';   // v2: adds the summary block
const ALL_TIME_DAYS = 60;
let livePanel = null;

function liveRange() {
  const now = Math.floor(Date.now() / 1000);
  return { start: now - ALL_TIME_DAYS * 86_400, end: now };
}

// 60 days of stats files: fetched when the Live tab is first opened, not on
// every page load — History is the default tab and never shows this grid.
let allTimeStarted = false;
function ensureAllTimeGrid() {
  if (allTimeStarted) return;
  allTimeStarted = true;
  loadAllTimeGrid();
}

async function loadAllTimeGrid() {
  livePanel = KANP.initHeatPanel({
    canvasId: 'temporal-canvas', emptyId: 'no-history',
    labelId: 'obs-label', titleId: 'live-grid-title',
    titleAll: 'All collected traffic', titleGa: 'All GA traffic',
    titleKanp: 'KANP traffic only',
    range: liveRange,
  });

  try {
    const cached = JSON.parse(localStorage.getItem(KANP.GRID_CACHE_KEY) || 'null');
    if (cached && Date.now() - cached.at < 3_600_000) {
      livePanel.setAll({ grid: cached.grid, label: cached.label });
      if (cached.sum) renderLiveSummary(cached.sum);
      return;
    }
  } catch { /* bad cache — refetch */ }

  try {
    const { start, end } = liveRange();
    const s = await KANP.getStats({ start, end });
    const grid = s.grid_unique_aircraft;
    const labelTxt =
      `${Number(s.totals.aircraft).toLocaleString()} aircraft · ` +
      `${Number(s.totals.samples).toLocaleString()} reports · ${KANP.sourceLabel(s)}`;
    const sum = summarizeStats(s);
    livePanel.setAll({ grid, label: labelTxt });
    renderLiveSummary(sum);
    try {
      localStorage.setItem(KANP.GRID_CACHE_KEY,
        JSON.stringify({ at: Date.now(), grid, label: labelTxt, sum }));
    } catch { /* storage full — fine, just uncached */ }
  } catch (e) {
    document.getElementById('no-history').textContent =
      'Could not load collected traffic data.';
    console.warn('[KANP] all-time grid failed:', e.message);
  }
}

function renderTemporalGrid() {
  if (livePanel) livePanel.render();
}

// ---------------------------------------------------------------------------
// Live-tab summary of everything collected in the stats window: headline
// totals plus busiest day / peak hour / top types / most-logged airframe.
// Distilled from the same getStats() response as the heat grid (both the Pi
// API and the snapshot fallback return daily, types and top_aircraft), and
// cached alongside it.
// ---------------------------------------------------------------------------
function summarizeStats(s) {
  const daily = s.daily || [];
  let busiest = null;
  for (const d of daily) if (!busiest || d.ac > busiest.ac) busiest = d;

  const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  const hr = n => n === 0 ? '12am' : n < 12 ? `${n}am` : n === 12 ? '12pm' : `${n - 12}pm`;
  let peak = null;
  (s.grid_unique_aircraft || []).forEach((row, d) => row.forEach((v, h) => {
    if (v > 0 && (!peak || v > peak.v)) peak = { v, d, h };
  }));

  const types = (s.types || []).filter(t => t.type && t.type !== '?').slice(0, 5);
  const top = (s.top_aircraft || [])[0] || null;

  return {
    aircraft: s.totals.aircraft,
    samples: s.totals.samples,
    days: daily.length,
    perDay: daily.length ? Math.round(s.totals.aircraft / daily.length) : null,
    busiest: busiest ? { d: busiest.d, ac: busiest.ac } : null,
    peak: peak ? { label: `${DAYS[peak.d]} ${hr(peak.h)}`, v: peak.v } : null,
    types: types.map(t => `${t.type} ×${t.ac}`).join(' · '),
    top: top ? { name: top.reg || top.hex, type: top.type || null,
                 samples: top.samples } : null,
  };
}

function renderLiveSummary(sum) {
  const set = (id, v) => { document.getElementById(id).textContent = v; };
  set('ls-aircraft', Number(sum.aircraft).toLocaleString());
  set('ls-samples', Number(sum.samples).toLocaleString());
  set('ls-days', String(sum.days));
  set('ls-perday', sum.perDay != null ? sum.perDay.toLocaleString() : '–');
  if (sum.busiest) {
    const day = new Date(sum.busiest.d + 'T12:00:00')
      .toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
    set('ls-busiest', sum.busiest.ac.toLocaleString());
    set('ls-busiest-lbl', `busiest day (${day})`);
  }
  if (sum.peak) {
    set('ls-peak', sum.peak.label);
    set('ls-peak-lbl', `peak hour · ${sum.peak.v.toLocaleString()} aircraft`);
  }
  const extra = [];
  if (sum.types) extra.push(`Top types: ${sum.types}`);
  if (sum.top) {
    extra.push(`Most logged: ${sum.top.name}` +
      `${sum.top.type ? ` (${sum.top.type})` : ''} · ` +
      `${Number(sum.top.samples).toLocaleString()} reports`);
  }
  document.getElementById('ls-extra').textContent = extra.join('   ·   ');
  document.getElementById('live-summary').style.display = '';
}

function setStatus(color, text) {
  const dot = document.getElementById('status-dot');
  dot.className = `dot${color ? ' ' + color : ''}`;
  document.getElementById('status-text').textContent = text;
}

function show(id) {
  document.getElementById(id).style.display = '';
}
