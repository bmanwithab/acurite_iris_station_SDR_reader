import {createSky} from './sky.js';
import {CARD, ROSE, dayBars, dayDate, el, h, heatGrid, hm, timeChart, when, windRose} from './charts.js';
import {PRESETS, classify, dewPoint, feelsLike, icon, moonName, moonPhase, sunAlt, sunTimes} from './wx.js';

const $ = id => document.getElementById(id), text = (id, s) => { $(id).textContent = s; };
const store = {get: k => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* private mode */ } }};
const S = {cur: null, local: null, config: null, day: [], range: [], hours: 24, wind: 0, dir: null};
let motion = store.get('motion') ? store.get('motion') === 'on' : !matchMedia('(prefers-reduced-motion: reduce)').matches;
const sky = createSky($('sky'));

async function getJSON(url, opts) {
  const r = await fetch(url, {cache: 'no-store', ...opts}), d = await r.json();
  if (!r.ok) throw new Error(d.error || r.status);
  return d;
}
const now = () => Date.now() / 1000;
const deg = v => v == null ? '–' : `${Math.round(v)}°`;
const ago = s => s < 60 ? `${Math.max(0, Math.round(s))} s ago` : s < 5400 ? `${Math.round(s / 60)} min ago` : s < 172800 ? `${Math.round(s / 3600)} h ago` : `${Math.round(s / 86400)} days ago`;
const here = () => S.config?.location || {lat: 39.8, lon: -new Date().getTimezoneOffset() / 4};

// numbers roll to their new value instead of jumping
const shown = {};
function roll(id, to, digits) {
  if (to == null) { text(id, '–'); delete shown[id]; return; }
  const from = shown[id] ?? to; shown[id] = to;
  if (!motion || from === to || document.hidden) { text(id, to.toFixed(digits)); return; }
  const t0 = performance.now();
  (function step(t) { const k = Math.min(1, Math.max(0, (t - t0) / 900)); if (shown[id] !== to) return; text(id, (from + (to - from) * (1 - (1 - k) ** 3)).toFixed(digits)); if (k < 1) requestAnimationFrame(step); })(t0);
}

// chart heights per layout: phones stay compact, the ultrawide board fills its rows
const size = (phone, normal, wide, ultra = wide) => innerWidth <= 640 ? phone : innerWidth >= 3200 ? ultra : innerWidth >= 2200 ? wide : normal;

// ---------------------------------------------------------------- instruments

const polar = (cx, cy, r, a) => { const q = (a - 90) * Math.PI / 180; return [cx + r * Math.cos(q), cy + r * Math.sin(q)]; };
const arc = (cx, cy, r, a, b) => { const p = polar(cx, cy, r, a), q = polar(cx, cy, r, b); return `M${p}A${r} ${r} 0 ${b - a > 180 ? 1 : 0} 1 ${q}`; };

const compass = (() => {
  const s = $('compass');
  el(s, 'circle', {cx: 110, cy: 110, r: 84, fill: 'var(--solid)', stroke: 'var(--line)'});
  for (let a = 0; a < 360; a += 10) { const p = polar(110, 110, 84, a), q = polar(110, 110, a % 90 ? 78 : 72, a); el(s, 'line', {x1: p[0], y1: p[1], x2: q[0], y2: q[1], stroke: 'var(--ink2)', 'stroke-width': a % 90 ? 1 : 2}); }
  ['N', 'E', 'S', 'W'].forEach((c, i) => { const [x, y] = polar(110, 110, 99, i * 90); el(s, 'text', {x, y: y + 5, 'text-anchor': 'middle'}, c); });
  const trail = el(s, 'g'), needle = el(s, 'g'), cups = el(s, 'g');
  el(needle, 'path', {d: 'M110 50 101 23Q110 29 119 23Z', fill: 'var(--wind)'});
  // a three-cup anemometer, like the one on the Iris: it turns faster in more wind
  for (const a of [0, 120, 240]) { const g = el(cups, 'g', {transform: `rotate(${a} 110 110)`}); el(g, 'line', {x1: 110, y1: 110, x2: 110, y2: 80, stroke: 'var(--ink2)', 'stroke-width': 3}); el(g, 'path', {d: 'M110 67a11 11 0 0 1 0 22z', fill: 'var(--ink)'}); }
  el(cups, 'circle', {cx: 110, cy: 110, r: 7, fill: 'var(--ink)'});
  return {trail, needle, cups, angle: 0, spin: 0};
})();
const gauge = (() => {
  const s = $('gauge');
  el(el(el(s, 'defs'), 'clipPath', {id: 'tube'}), 'rect', {x: 6, y: 22, width: 40, height: 160, rx: 8});
  el(s, 'path', {d: 'M0 6H52L46 22H6Z', fill: 'var(--raise)', stroke: 'var(--line)'});
  el(s, 'rect', {x: 6, y: 22, width: 40, height: 160, rx: 8, fill: 'var(--solid)', stroke: 'var(--line)'});
  const wet = el(s, 'g', {'clip-path': 'url(#tube)'}), back = el(wet, 'path', {fill: 'var(--rain)', opacity: .45}), front = el(wet, 'path', {fill: 'var(--rain)'});
  const drops = [0, 1, 2].map(i => el(wet, 'ellipse', {cx: 17 + i * 9, rx: 2, ry: 4, fill: '#9dc8f7', opacity: 0}));
  return {back, front, drops, scale: el(s, 'g'), level: 0, target: 0, max: 0};
})();
function dial(id, lo, hi, color, labels) {
  const s = $(id), A = v => -100 + 200 * (Math.min(hi, Math.max(lo, v)) - lo) / (hi - lo);
  el(s, 'path', {d: arc(100, 100, 82, -100, 100), fill: 'none', stroke: 'var(--grid)', 'stroke-width': 12, 'stroke-linecap': 'round'});
  const len = 82 * 200 * Math.PI / 180, fill = el(s, 'path', {d: arc(100, 100, 82, -100, 100), fill: 'none', stroke: color, 'stroke-width': 12, 'stroke-linecap': 'round', 'stroke-dasharray': len, 'stroke-dashoffset': len, opacity: 0, style: 'transition:stroke-dashoffset 1s'});
  for (const v of labels) { const [x, y] = polar(100, 100, 62, A(v)); el(s, 'text', {x, y: y + 4, 'text-anchor': 'middle'}, v); }
  return v => { fill.setAttribute('opacity', v == null ? 0 : 1); fill.setAttribute('stroke-dashoffset', len * (1 - (A(v ?? lo) + 100) / 200)); };
}
const setHum = dial('hygro', 0, 100, 'var(--hum)', [25, 50, 75]), setPress = dial('baro', 29, 31, 'var(--press)', [29.5, 30, 30.5]);

let clockT = 0, prevMs = 0;
function animate(ms) {
  const dt = Math.min(.1, (ms - prevMs) / 1000); prevMs = ms;
  if (motion) requestAnimationFrame(animate);
  clockT += dt;
  if (S.dir != null) {
    const aim = S.dir + (motion ? Math.sin(clockT * 1.3) * Math.min(7, S.wind * .5) : 0), diff = ((aim - compass.angle) % 360 + 540) % 360 - 180;
    compass.angle += diff * (motion ? Math.min(1, dt * 2.5) : 1);
    compass.needle.setAttribute('transform', `rotate(${compass.angle.toFixed(2)} 110 110)`);
  }
  if (motion && S.wind) { compass.spin = (compass.spin + dt * Math.min(900, 25 + S.wind * 24)) % 360; compass.cups.setAttribute('transform', `rotate(${compass.spin.toFixed(1)} 110 110)`); }
  gauge.level += (gauge.target - gauge.level) * (motion ? Math.min(1, dt * 1.5) : 1);
  const wave = (ph, amp) => { const y0 = 182 - 156 * gauge.level; let d = 'M0 190'; for (let x = 0; x <= 52; x += 4) d += `L${x} ${(y0 + Math.sin(x * .17 + ph) * amp).toFixed(1)}`; return d + 'L52 190Z'; };
  const amp = gauge.level > .01 ? 2.4 : 0;
  gauge.front.setAttribute('d', wave(clockT * 1.7, amp)); gauge.back.setAttribute('d', wave(-clockT * 1.2 + 2, amp * 1.5));
  gauge.drops.forEach((d, i) => { const k = (clockT * .9 + i * .37) % 1; d.setAttribute('cy', 22 + k * k * (156 * (1 - gauge.level))); d.setAttribute('opacity', motion && S.cur?.rain_last_15m_in > 0 && !S.cur.stale ? .9 : 0); });
}
function setMotion(on) {
  const was = motion && prevMs; motion = on; sky.motion(on); document.documentElement.classList.toggle('still', !on);
  if (!was || !on) requestAnimationFrame(animate);
}

// ---------------------------------------------------------------- right now

function currentScene() {
  const preset = PRESETS[store.get('scene')], o = S.local?.observation, hour = S.local?.hourly?.find(p => p.end > now());
  const base = o ? classify(o.text) : hour ? classify(hour.text, true) : {...PRESETS.partly, kind: 'partly'};
  let label = o ? o.text : hour ? `Forecast: ${hour.text}` : '';
  const c = S.cur, wet = c && !c.stale ? c.rain_last_15m_in || 0 : 0;
  if (wet > 0) {                                  // your own gauge outranks an airport miles away
    const amt = Math.min(1, .35 + wet * 5), cold = c.temp_f != null && c.temp_f <= 33;
    base.cloud = Math.max(.9, base.cloud); if (cold) base.snow = Math.max(base.snow, amt); else base.rain = Math.max(base.rain, amt);
    if (!/rain|snow|drizzle|storm|shower/i.test(label)) label = cold ? 'Snow melting in your gauge' : 'Raining in your yard';
  }
  return {scene: preset || base, label};
}
function paintSky() {
  const {lat, lon} = here(), t = now(), {scene, label} = currentScene();
  const d = $('sundot')?.getBoundingClientRect();   // the sky's sun rides on the arc in the header
  sky.set({...scene, wind: S.wind, sun: {alt: sunAlt(t, lat, lon), x: d ? d.x + d.width / 2 : innerWidth * .75, y: d ? d.y + d.height / 2 + scrollY : 200}, moon: moonPhase(t)});
  text('cond', label || '\u00a0');
}
function paintSun() {
  const {lat, lon} = here(), t = now(), st = sunTimes(t, lat, lon), svg = $('sunarc'); svg.replaceChildren();
  const a0 = st.noon - 43200, X = q => 10 + 340 * (q - a0) / 86400, peak = Math.max(20, sunAlt(st.noon, lat, lon)), Y = a => 88 - 74 * a / peak;
  const pts = Array.from({length: 97}, (_, i) => { const q = a0 + i * 900; return [X(q), Math.min(138, Y(sunAlt(q, lat, lon)))]; });
  el(svg, 'path', {d: 'M' + pts.join('L'), fill: 'none', stroke: '#fff', 'stroke-opacity': .45, 'stroke-width': 2});
  if (st.rise) {
    const k = Math.min(st.set, Math.max(st.rise, t)), done = pts.filter(p => p[0] >= X(st.rise) && p[0] <= X(k));
    if (done.length > 1) el(svg, 'path', {d: 'M' + done.join('L'), fill: 'none', stroke: '#ffc94d', 'stroke-width': 4, 'stroke-linecap': 'round'});
    text('suntimes', `Sunrise ${hm(st.rise)}, sunset ${hm(st.set)}. ${moonName(moonPhase(t))}.`);
  }
  el(svg, 'line', {x1: 0, x2: 360, y1: 88, y2: 88, stroke: '#fff', 'stroke-opacity': .6});
  const alt = sunAlt(t, lat, lon), cy = Math.min(138, Y(alt));
  el(svg, 'circle', {id: 'sundot', cx: X(t), cy, r: 9, fill: alt > -.8 ? '#ffc94d' : '#8fa3c4', stroke: '#101a2b', 'stroke-width': 2});
}

function notice(msg, button) {
  $('notice').hidden = !msg; if (!msg) return;
  $('notice').replaceChildren(h('p', {textContent: msg}), button ? h('button', {type: 'button', className: 'primary', textContent: button, onclick: openSettings}) : null ?? '');
}
function paintNotice() {
  const c = S.cur;
  if (c && !c.has_data) notice('No sensor readings yet. The receiver is running: plug in the RTL-SDR dongle and readings appear within about 40 seconds.', S.config && !S.config.location ? 'Set location' : null);
  else if (c?.stale) notice(`The sensor has been silent since ${when(c.observed_at)}. These are its last readings. Check the dongle and the container log.`);
  else if (S.config && !S.config.location) notice(S.config.error || 'Tell the page where your station is to add the forecast, radar and nearby cameras.', 'Set location');
  else notice('');
}

function paintCurrent() {
  const c = S.cur;
  $('live').className = 'live ' + (!c.has_data ? '' : c.stale ? 'stale' : 'ok');
  text('live-text', !c.has_data ? 'waiting for sensor' : `${c.stale ? 'silent, last heard' : 'live,'} ${ago(c.age_s)}`);
  S.wind = c.wind_mph || 0; S.dir = c.wind_dir ?? null;
  roll('temp', c.temp_f, 0);
  const f = feelsLike(c.temp_f, c.humidity, c.wind_mph), dp = dewPoint(c.temp_f, c.humidity);
  text('feels', f == null ? '\u00a0' : Math.abs(f - c.temp_f) < 1.5 ? 'Feels the same outside' : `Feels like ${deg(f)}`);
  text('hilo', c.temp_high_today_f == null ? '\u00a0' : `Today so far: high ${deg(c.temp_high_today_f)}, low ${deg(c.temp_low_today_f)}`);
  roll('wind', c.wind_mph, 1);
  text('wind-from', c.wind_dir == null ? 'No direction yet' : `from the ${CARD[Math.round(c.wind_dir / 22.5) % 16]}, ${Math.round(c.wind_dir)}°`);
  text('wind-max', c.wind_max_today_mph == null ? '\u00a0' : `Peak today ${c.wind_max_today_mph.toFixed(1)}`);
  roll('rain', c.rain_today_in, 2);
  text('rain-hour', c.rain_last_hour_in > 0 ? `${c.rain_last_hour_in.toFixed(2)} in the last hour` : 'None in the last hour');
  const max = Math.max(1, Math.ceil(c.rain_today_in || 0)); gauge.target = (c.rain_today_in || 0) / max;
  if (max !== gauge.max) { gauge.max = max; gauge.scale.replaceChildren(); for (let i = 0; i <= 4; i++) { const y = 182 - 39 * i; el(gauge.scale, 'line', {x1: 46, x2: i % 2 ? 51 : 55, y1: y, y2: y, stroke: 'var(--ink2)'}); if (i % 2 === 0) el(gauge.scale, 'text', {x: 60, y: y + 4}, `${max * i / 4}`); } }
  roll('hum', c.humidity, 0); setHum(c.humidity);
  text('dew', dp == null ? '\u00a0' : `Dew point ${deg(dp)}`);
  text('battery', c.battery_ok == null ? '' : c.battery_ok ? 'Sensor battery is good.' : 'Sensor battery is low: replace it.');
  const l = c.lightning; $('ltn-card').hidden = !l;
  if (l) {
    // strike_count is a wrapping 8-bit total, so prefer the server's one-hour difference
    const hr = l.strikes_last_hour; text('ltn', hr ?? l.strike_count ?? '–'); text('ltn-unit', hr == null ? 'counted' : 'last hour');
    text('ltn-foot', [l.rfi ? 'Radio interference: unreliable' : l.storm_dist != null && hr ? `about ${l.storm_dist} mi away` : null, l.battery_ok === 0 ? 'Detector battery is low' : null].filter(Boolean).join('. ') || 'Detector is listening');
    $('bolt').classList.toggle('active', hr > 0 && !l.rfi);
  }
  const extra = document.querySelectorAll('.instruments .card:not([hidden])').length - 2;
  document.querySelector('.instruments').className = 'instruments ' + (extra === 3 ? 'three' : extra === 1 ? 'one' : '');
  if (!motion) requestAnimationFrame(animate);
  paintNotice(); paintSky();
}
function paintTrail() {
  compass.trail.replaceChildren();
  const recent = S.day.filter(p => p.wind_dir != null && p.ts > now() - 7200).slice(-24);
  recent.forEach((p, i) => { const [cx, cy] = polar(110, 110, 53, p.wind_dir); el(compass.trail, 'circle', {cx, cy, r: 2.6, fill: 'var(--wind)', opacity: (.08 + .5 * i / recent.length).toFixed(2)}); });
}

// ---------------------------------------------------------------- forecast

function nights(t0, t1) {
  const {lat, lon} = here(), out = [];
  for (let t = t0 - 86400; t < t1 + 86400; t += 86400) { const a = sunTimes(t, lat, lon), b = sunTimes(t + 86400, lat, lon); if (a.set && b.rise) out.push([a.set, b.rise]); }
  return out;
}
const swatch = (color, dash) => { const s = el(null, 'svg', {width: 24, height: 8}); el(s, 'line', {x1: 1, x2: 23, y1: 4, y2: 4, stroke: color, 'stroke-width': 2.5, 'stroke-linecap': 'round', 'stroke-dasharray': dash ? '1 6' : null}); return s; };
function paintTimeline(animateIt) {
  const t = now(), next = (S.local?.hourly || []).filter(p => p.ts > t && p.ts <= t + 36 * 3600), ahead = next.length > 0;
  const t0 = t - 86400, t1 = ahead ? next.at(-1).ts : t, shade = nights(t0, t1), group = new Set();
  text('timeline-title', ahead ? 'Yesterday to tomorrow' : 'Last 24 hours');
  $('timeline-legend').replaceChildren(...(ahead ? [h('span', {}, swatch('var(--temp)'), 'Measured in your yard'), h('span', {}, swatch('var(--temp)', true), 'NWS forecast')] : []));
  timeChart($('c-timeline'), {t0, t1, height: size(210, 260, 410), nights: shade, group, now: ahead ? t : null, gap: 3600, minSpan: 8, animate: animateIt, label: 'Temperature over the last day and the forecast ahead',
    fmt: v => `${v.toFixed(1)}°F`, tick: v => `${v}°`,
    series: [{name: 'measured', color: 'var(--temp)', area: true, dot: true, pts: S.day.map(p => [p.ts, p.temp_f])}, {name: 'forecast', color: 'var(--temp)', dash: true, pts: next.map(p => [p.ts, p.temp_f])}]});
  $('pop-wrap').hidden = !ahead;
  if (ahead) timeChart($('c-pop'), {t0, t1, height: size(92, 104, 140), nights: shade, group, now: t, zero: true, max: 100, label: 'Hourly chance of precipitation', fmt: v => `${v}%`, tick: v => `${v}%`, bars: {name: 'chance', color: 'var(--rain)', width: 3600, pts: next.map(p => [p.ts, p.pop])}});
}
function paintForecast() {
  const by = new Map(); for (const p of S.local?.daily || []) { const d = by.get(p.date) || {}; d[p.day ? 'day' : 'night'] ??= p; by.set(p.date, d); }
  // an after-midnight "Overnight" period would otherwise claim its date and hide tonight
  const days = [...by].slice(0, 7).map(([date, d]) => ({date, main: d.day || d.night, hi: d.day?.temp_f, lo: d.night?.temp_f, pop: Math.max(d.day?.pop || 0, d.night?.pop || 0)}));
  $('forecast-card').hidden = !days.length; if (!days.length) return;
  const all = days.flatMap(d => [d.hi, d.lo]).filter(v => v != null), lo = Math.min(...all), span = Math.max(1, Math.max(...all) - lo);
  $('forecast').replaceChildren(...days.map((d, i) => {
    const a = d.lo ?? d.hi, b = d.hi ?? d.lo, bar = h('i'); bar.style.left = `${100 * (Math.min(a, b) - lo) / span}%`; bar.style.width = `max(8px, ${100 * Math.abs(b - a) / span}%)`;
    const row = h('div', {className: 'day', title: d.main.detail}, h('span', {className: 'd', textContent: i ? dayDate(d.date).toLocaleDateString([], {weekday: innerWidth < 640 ? 'short' : 'long'}) : d.hi == null ? 'Tonight' : 'Today'}),
      icon(classify(d.main.text).kind, d.main.day), h('span', {className: 'pop', textContent: d.pop ? `${d.pop}%` : ''}), h('span', {className: 'span'}, h('span', {textContent: deg(d.lo)}), h('span', {className: 'track'}, bar), h('span', {textContent: deg(d.hi)})), h('span', {className: 'txt', textContent: d.main.text}));
    return row;
  }));
}
function paintAlerts() {
  const open = new Set([...document.querySelectorAll('#alerts details[open]')].map(d => d.dataset.k));
  $('alerts').replaceChildren(...(S.local?.alerts || []).map(a => {
    const k = `${a.event}${a.ends}`, d = h('details', {className: ['Extreme', 'Severe'].includes(a.severity) ? '' : 'minor', open: open.has(k)}, h('summary', {textContent: `⚠ ${a.event}`}, ''), h('pre', {textContent: [a.description, a.instruction].filter(Boolean).join('\n\n')}));
    d.dataset.k = k; if (a.ends) d.firstChild.append(h('span', {textContent: `until ${when(a.ends)}`})); return d;
  }));
}
function paintBaro() {
  const o = S.local?.observation, v = o?.pressure_inhg; $('baro-card').hidden = v == null; if (v == null) return;
  roll('press', v, 2); setPress(v);
  const past = o.pressure_history.filter(p => p[0] <= o.ts - 2.5 * 3600).at(-1), d = past ? v - past[1] : 0;
  text('press-trend', !past ? '\u00a0' : Math.abs(d) < .02 ? 'Steady' : `${d > 0 ? 'Rising' : 'Falling'} ${Math.abs(d).toFixed(2)} in ${Math.round((o.ts - past[0]) / 3600)} hours`);
  text('press-src', `${o.station}, ${o.distance_mi} mi away`);
}

// ---------------------------------------------------------------- radar

const R = {map: null, data: null, mode: 'reflectivity', frames: [], i: 0, playing: true, seen: false, cams: null};
const KEYS = {
  reflectivity: ['Light', 'linear-gradient(90deg,#4a7fb5,#2fb84f,#e8d53a,#e8842c,#d8262b,#c43fc4)', 'Heavy'],
  velocity: ['Toward the radar', 'linear-gradient(90deg,#2ee65a,#0c5a22,#5b5b5b,#6a1414,#ff3b3b)', 'Away'],
};
KEYS.mosaic = KEYS.reflectivity;
function initMap() {
  const {lat, lon} = here();
  if (R.map) { R.map.setView([lat, lon], 8); R.home.setLatLng([lat, lon]); return; }
  R.map = L.map('map', {scrollWheelZoom: false, dragging: !L.Browser.mobile, minZoom: 4, maxZoom: 12}).setView([lat, lon], 8);
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {className: 'base', attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>, NEXRAD via <a href="https://mesonet.agron.iastate.edu/">Iowa State IEM</a>'}).addTo(R.map);
  R.cams = L.layerGroup().addTo(R.map);
  new ResizeObserver(() => R.map.invalidateSize()).observe($('map'));
  R.home = L.marker([lat, lon], {icon: L.divIcon({className: 'home', iconSize: [14, 14]}), keyboard: false}).bindTooltip('Your station').addTo(R.map);
}
function buildFrames() {
  R.frames.forEach(f => f.tile.remove());
  let mode = R.mode, list = R.data.layers[mode], note = '';
  if (!list.length) { list = R.data.layers.mosaic; note = `${R.data.station || 'The local radar'} has no recent scans, showing the national mosaic. `; mode = 'mosaic'; }
  R.frames = list.map(f => ({ts: f.ts, tile: L.tileLayer(R.data.tiles.replace('{layer}', f.layer), {opacity: 0, zIndex: 5}).addTo(R.map)}));
  text('radar-title', mode === 'mosaic' ? 'National radar' : `Doppler radar ${R.data.station}`);
  const [a, g, b] = KEYS[mode], bar = h('i'); bar.style.background = g; $('radar-key').replaceChildren(...(note ? [h('span', {textContent: note})] : []), h('span', {textContent: a}), bar, h('span', {textContent: b}), h('span', {textContent: mode === 'velocity' ? '' : 'Faint specks on a dry day are dust, insects and hills.'}));
  $('scrub').max = R.frames.length - 1; showFrame(R.frames.length - 1);
}
function showFrame(i) {
  R.i = i; R.frames.forEach((f, k) => f.tile.setOpacity(k === i ? .78 : 0));
  $('scrub').value = i; text('frame-time', R.frames[i] ? hm(R.frames[i].ts) : '');
}
function play(on) { R.playing = on; text('play', on ? 'Pause' : 'Play'); }
let hold = 0;
setInterval(() => { if (!R.playing || !R.seen || document.hidden || R.frames.length < 2) return; if (R.i === R.frames.length - 1 && hold++ < 3) return; hold = 0; showFrame((R.i + 1) % R.frames.length); }, 550);
async function loadRadar() {
  if (!R.seen || !S.config?.location || document.hidden) return;
  try {
    const d = await getJSON('/api/radar'), key = x => JSON.stringify(x?.layers); initedMap();
    if (key(d) !== key(R.data)) { R.data = d; buildFrames(); }
  } catch (e) { $('radar-key').textContent = `Radar is unavailable: ${e.message}`; }
}
const initedMap = () => { if (!R.map) initMap(); };
$('radar-mode').addEventListener('click', ev => {
  const b = ev.target.closest('button'); if (!b) return; R.mode = b.dataset.m; press('radar-mode', b);
  if (R.mode === 'mosaic') R.map?.setZoom(6); if (R.data) buildFrames();
});
$('play').onclick = () => play(!R.playing);
$('scrub').oninput = ev => { play(false); showFrame(+ev.target.value); };
const press = (id, b) => $(id).querySelectorAll('button').forEach(x => x.setAttribute('aria-pressed', x === b));

// ---------------------------------------------------------------- cameras

let camList = [];
const camSrc = (c, u) => c.bust ? u + (u.includes('?') ? '&' : '?') + '_=' + Math.floor(now() / 300) : u;
const camSub = c => [c.distance_mi == null ? null : `${Math.round(c.distance_mi)} mi`, c.source, c.ts ? ago(now() - c.ts) : null].filter(Boolean).join(', ');
function viewCam(c) {
  $('view-img').src = camSrc(c, c.image); $('view-img').alt = c.name; text('view-name', c.name); text('view-sub', camSub(c)); $('view-link').href = c.link; $('viewer').showModal();
}
async function loadCams() {
  if (!R.seen || document.hidden || !(S.config?.location || S.config?.custom_cameras.length)) return;
  try {
    const d = await getJSON('/api/cameras'); camList = d.cameras;
    const count = () => text('cams-count', `${$('cams').querySelectorAll('.cam').length || 'none'} found`);
    $('cams').replaceChildren(...(camList.length ? camList.map(c => {
      const img = h('img', {alt: '', loading: 'lazy', referrerPolicy: 'no-referrer'});
      const b = h('button', {type: 'button', className: c.wide ? 'cam wide' : 'cam', onclick: () => viewCam(c)}, img, h('b', {textContent: c.name}), h('span', {textContent: camSub(c)}));
      img.onerror = () => { if (c.source === 'Yours') { b.querySelector('span').textContent = 'Not answering right now'; } else { b.remove(); count(); } };
      img.src = camSrc(c, c.thumb); return b;
    }) : [h('p', {className: 'dim', textContent: 'No public cameras within 120 miles. Add your own in Settings.'})]));
    count();
    if (R.map) { R.cams.clearLayers(); for (const c of camList) if (c.lat != null) L.circleMarker([c.lat, c.lon], {radius: 6, color: '#101a2b', weight: 2, fillColor: '#f1f5fb', fillOpacity: .9}).bindTooltip(h('span', {textContent: c.name})).on('click', () => viewCam(c)).addTo(R.cams); }
  } catch (e) { $('cams').replaceChildren(h('p', {className: 'dim', textContent: `Cameras are unavailable: ${e.message}`})); }
}
// watch the cards, not their wrapper: on the ultrawide board the wrapper has no box and would never "appear"
const lazy = new IntersectionObserver(es => { if (es.some(e => e.isIntersecting)) { R.seen = true; lazy.disconnect(); loadRadar().then(loadCams); } }, {rootMargin: '400px'});
lazy.observe($('radar-card')); lazy.observe($('cams-card'));

// ---------------------------------------------------------------- history

let H = null;
function paintHistory(animateIt) {
  if (!H) return;
  const p = H.points, t1 = H.now, t0 = t1 - H.hours * 3600, group = new Set(), shade = H.hours <= 168 ? nights(t0, t1) : [], col = k => p.map(q => [q.ts, q[k]]);
  const base = {t0, t1, height: size(160, 190, 345, 225), group, nights: shade, gap: Math.max(1800, H.bucket_s * 3), animate: animateIt};
  const vals = k => p.map(q => q[k]).filter(v => v != null), sum = (k, f) => { const v = vals(k); return v.length ? f(v) : ''; };
  timeChart($('c-temp'), {...base, label: 'Temperature', minSpan: 6, fmt: v => `${v.toFixed(1)}°F`, tick: v => `${v}°`, band: {name: 'range', color: 'var(--temp)', pts: p.map(q => [q.ts, q.temp_min_f, q.temp_max_f])}, series: [{name: 'average', color: 'var(--temp)', pts: col('temp_f')}]});
  timeChart($('c-hum'), {...base, label: 'Humidity', minSpan: 10, fmt: v => `${Math.round(v)}%`, tick: v => `${v}%`, series: [{name: 'humidity', color: 'var(--hum)', area: true, pts: col('humidity')}]});
  timeChart($('c-wind'), {...base, label: 'Strongest wind', zero: true, minSpan: 5, fmt: v => `${v.toFixed(1)} mph`, series: [{name: 'strongest', color: 'var(--wind)', area: true, pts: col('wind_mph')}]});
  timeChart($('c-rain'), {...base, label: 'Rainfall', zero: true, minSpan: .1, fmt: v => `${v.toFixed(2)} in`, tick: v => v.toFixed(2), bars: {name: 'rain', color: 'var(--rain)', width: H.bucket_s, pts: col('rain_in')}});
  text('t-temp', sum('temp_min_f', v => `${deg(Math.min(...v))} to ${deg(Math.max(...vals('temp_max_f')))}`)); text('t-hum', sum('humidity', v => `${Math.round(Math.min(...v))} to ${Math.round(Math.max(...v))}%`));
  text('t-wind', sum('wind_mph', v => `peak ${Math.max(...v).toFixed(1)} mph`)); text('t-rain', sum('rain_in', v => `${v.reduce((a, b) => a + b, 0).toFixed(2)} in total`));
  if (!$('table').hidden) paintTable();
}
function paintTable() {
  const f = (v, d) => v == null ? '–' : v.toFixed(d), cell = (tag, s) => h(tag, {textContent: s});
  $('table').replaceChildren(h('table', {}, h('thead', {}, h('tr', {}, ...['Time', 'Temp °F', 'Humidity %', 'Wind mph', 'From', 'Rain in'].map(s => cell('th', s)))),
    h('tbody', {}, ...H.points.slice().reverse().map(p => h('tr', {}, ...[when(p.ts), f(p.temp_f, 1), f(p.humidity, 0), f(p.wind_mph, 1), p.wind_dir == null ? '–' : CARD[Math.round(p.wind_dir / 22.5) % 16], f(p.rain_in, 2)].map(s => cell('td', s)))))));
}
let rose = null, days = [], cells = [];
async function loadRange(animateIt) {
  const hours = S.hours; $('charts').classList.add('busy');
  try {
    const [a, b] = await Promise.all([getJSON(`/api/history?hours=${hours}`), getJSON(`/api/windrose?hours=${hours}`)]);
    if (hours !== S.hours) return;                // a newer choice overtook this one
    H = a; rose = b; paintHistory(animateIt); paintRose();
  } catch (e) { console.error(e); } finally { if (hours === S.hours) $('charts').classList.remove('busy'); }
}
function paintRose() {
  windRose($('c-rose'), rose); text('rose-sub', `Last ${{6: '6 hours', 24: '24 hours', 168: '7 days', 720: '30 days'}[S.hours]}`);
  $('rose-legend').replaceChildren(...rose.classes.map((c, i) => { const s = el(null, 'svg', {width: 12, height: 12}); el(s, 'rect', {width: 12, height: 12, rx: 3, fill: ROSE[i]}); return h('span', {}, s, `${c} mph`); }));
}
function paintLong() {
  dayBars($('c-daily'), days, {slots: 30, height: size(200, 230, 210, 350), hi: 'temp_high_f', lo: 'temp_low_f', color: 'var(--temp)', tick: v => `${Math.round(v)}°`, label: 'Daily high and low temperature', rows: d => [[`${d.temp_high_f}°F`, 'high'], [`${d.temp_low_f}°F`, 'low']]});
  dayBars($('c-dailyrain'), days, {slots: 30, height: size(100, 110, 100, 135), hi: 'rain_in', minMax: .1, color: 'var(--rain)', tick: v => +v.toFixed(2), label: 'Daily rain in inches', rows: d => [[`${d.rain_in.toFixed(2)} in`, 'rain']]});
  heatGrid($('c-heat'), cells, size(22, 22, 22, 29));
}
async function loadLong() {
  try {
    const [d, m, r] = await Promise.all([getJSON('/api/daily?days=30'), getJSON('/api/heatmap?days=14'), getJSON('/api/records')]);
    days = d.days; cells = m.cells; paintLong();
    const day = o => new Date(o.ts * 1000).toLocaleDateString([], {month: 'short', day: 'numeric', year: 'numeric'}), item = (n, v, s) => h('div', {}, h('dt', {textContent: n}), h('dd', {}, v, h('span', {textContent: s})));
    $('records').replaceChildren(...[r.hottest && item('Hottest', `${r.hottest.value.toFixed(1)}°F`, day(r.hottest)), r.coldest && item('Coldest', `${r.coldest.value.toFixed(1)}°F`, day(r.coldest)),
      r.windiest && item('Strongest wind', `${r.windiest.value.toFixed(1)} mph`, day(r.windiest)), r.wettest && item('Wettest day', `${r.wettest.value.toFixed(2)} in`, dayDate(r.wettest.date).toLocaleDateString([], {month: 'short', day: 'numeric', year: 'numeric'}))].filter(Boolean));
    if (!r.hottest) $('records').replaceChildren(h('p', {className: 'dim', textContent: 'Records start with the first reading.'}));
  } catch (e) { console.error(e); }
}
$('range').addEventListener('click', ev => { const b = ev.target.closest('button'); if (!b) return; press('range', b); S.hours = +b.dataset.h; loadRange(true); });
$('as-table').onclick = ev => { const on = $('table').hidden; $('table').hidden = !on; $('charts').hidden = on; ev.target.setAttribute('aria-pressed', on); if (H) on ? paintTable() : paintHistory(); };

// ---------------------------------------------------------------- settings

function openSettings() {
  $('loc').value = S.config?.location?.name || ''; $('mycams').value = (S.config?.custom_cameras || []).map(c => `${c.name} | ${c.url}`).join('\n');
  $('scene').value = store.get('scene') || ''; $('motion').checked = motion; $('geo').hidden = !(isSecureContext && navigator.geolocation); text('set-err', ''); $('settings').showModal();
}
$('open-settings').onclick = openSettings;
$('geo').onclick = () => navigator.geolocation.getCurrentPosition(p => { $('loc').value = `${p.coords.latitude.toFixed(3)}, ${p.coords.longitude.toFixed(3)}`; }, e => text('set-err', `Your browser did not share a position: ${e.message}`));
$('loc').onkeydown = ev => { if (ev.key === 'Enter') { ev.preventDefault(); $('save').click(); } };
$('save').onclick = async () => {
  store.set('scene', $('scene').value); store.set('motion', $('motion').checked ? 'on' : 'off'); setMotion($('motion').checked);
  const body = {custom_cameras: $('mycams').value.split('\n').filter(s => s.trim()).map(s => { const i = s.indexOf('|'); return i < 0 ? {url: s.trim()} : {name: s.slice(0, i).trim(), url: s.slice(i + 1).trim()}; })};
  const loc = $('loc').value.trim(); if (loc && loc !== S.config?.location?.name) body.location = loc;
  $('save').disabled = true; text('save', 'Saving'); text('set-err', '');
  try { S.config = await getJSON('/api/config', {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body)}); $('settings').close(); applyConfig(); if (body.location) loadLong(); }
  catch (e) { text('set-err', e.message); } finally { $('save').disabled = false; text('save', 'Save'); }
};

// ---------------------------------------------------------------- loading

async function loadCurrent() {
  try { S.cur = await getJSON('/api/current'); paintCurrent(); }
  catch { $('live').className = 'live'; text('live-text', 'server unreachable'); }
}
async function loadDay(animateIt) { try { S.day = (await getJSON('/api/history?hours=24')).points; paintTimeline(animateIt); paintTrail(); } catch (e) { console.error(e); } }
async function loadLocal() {
  if (!S.config?.location) return;
  try {
    S.local = await getJSON('/api/local');
    paintBaro(); paintForecast(); paintAlerts(); paintTimeline(); if (S.cur) paintCurrent(); else paintSky();
    const o = S.local.observation, miss = Object.keys(S.local.errors);
    text('sources', `Temperature, wind, rain and humidity come from your own sensor. ${o ? `Sky and pressure: ${o.station_name}, ${hm(o.ts)}. ` : ''}Forecast and alerts: National Weather Service.${miss.length ? ` Unavailable right now: ${miss.join(', ')}.` : ''}`);
  } catch (e) { console.error(e); }
}
function applyConfig() {
  const l = S.config.location; text('place', l?.name || 'Backyard Weather'); document.title = l ? `${l.name} weather` : 'Backyard Weather';
  $('skywatch').hidden = !l && !S.config.custom_cameras.length; $('radar-card').hidden = !l;
  document.querySelector('main').classList.toggle('solo', !l);
  for (const a of $('jump').children) a.hidden = !document.querySelector(a.hash).offsetParent;
  if (l && R.map) initMap();
  paintNotice(); paintSun(); paintSky(); loadLocal(); loadRadar().then(loadCams);
}
// bottom bar on phones: mark the section under the top third of the screen
const spy = new IntersectionObserver(es => es.filter(e => e.isIntersecting).forEach(e => { for (const a of $('jump').children) a.toggleAttribute('aria-current', a.hash === `#${e.target.id}`); }), {rootMargin: '-30% 0px -69% 0px'});
for (const a of $('jump').children) spy.observe(document.querySelector(a.hash));
const every = (s, f) => setInterval(() => { if (!document.hidden) f(); }, s * 1000);
const tickClock = () => text('clock', new Date().toLocaleString([], {weekday: 'long', hour: 'numeric', minute: '2-digit'}));
tickClock(); setMotion(motion); paintSun(); paintSky();
loadCurrent(); loadDay(true); loadRange(true); loadLong();
const loadConfig = () => getJSON('/api/config').then(c => { S.config = c; applyConfig(); }).catch(console.error);
loadConfig(); every(60, () => { if (!S.config?.location) loadConfig(); });
every(10, loadCurrent); every(20, tickClock); every(60, () => { loadDay(); loadRange(); paintSun(); }); every(300, () => { loadLocal(); loadRadar().then(loadCams); }); every(900, loadLong);
document.addEventListener('visibilitychange', () => { if (!document.hidden) { tickClock(); loadCurrent(); loadDay(); loadLocal(); } });
let width = innerWidth, rt; addEventListener('resize', () => { if (innerWidth === width) return; width = innerWidth; clearTimeout(rt); rt = setTimeout(() => { paintSky(); paintTimeline(); paintHistory(); paintLong(); paintForecast(); }, 200); });
