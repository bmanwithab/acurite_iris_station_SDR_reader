// Small SVG chart kit: time charts with a shared crosshair, daily bars, heat grid, wind rose.
const NS = 'http://www.w3.org/2000/svg';
export const CARD = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
export function el(parent, tag, attrs = {}, text) {
  const n = document.createElementNS(NS, tag);
  for (const k in attrs) if (attrs[k] != null) n.setAttribute(k, attrs[k]);
  if (text != null) n.textContent = text;
  parent?.append(n); return n;
}
export const h = (tag, props = {}, ...kids) => { const n = Object.assign(document.createElement(tag), props); n.append(...kids.filter(k => k != null)); return n; };
export const hm = t => new Date(t * 1000).toLocaleTimeString([], {hour: 'numeric', minute: '2-digit'});
export const when = t => new Date(t * 1000).toLocaleString([], {weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit'});
export const dayDate = s => { const [y, m, d] = s.split('-'); return new Date(y, m - 1, d); };

const tip = document.getElementById('tip');
export function showTip(x, y, title, rows) {      // rows: [value, name, colour]
  tip.replaceChildren(h('span', {textContent: title}), ...rows.map(([v, name, c]) => {
    const d = h('div'); if (c) { const i = h('i'); i.style.background = c; d.append(i); }
    d.append(h('b', {textContent: v}), h('span', {textContent: name})); return d;
  }));
  tip.hidden = false;
  const r = tip.getBoundingClientRect();
  tip.style.left = Math.max(6, x + 16 + r.width > innerWidth ? x - r.width - 16 : x + 16) + 'px';
  tip.style.top = Math.max(6, Math.min(innerHeight - r.height - 6, y - r.height / 2)) + 'px';
}
export const hideTip = () => { tip.hidden = true; };
function tipOn(node, title, rows) {
  const at = ev => { const r = node.getBoundingClientRect(); showTip(ev.clientX ?? r.right, ev.clientY ?? r.top, title, rows); };
  node.addEventListener('pointerenter', at); node.addEventListener('pointermove', at); node.addEventListener('pointerleave', hideTip);
}

function niceTicks(lo, hi, n = 4) {
  const raw = (hi - lo) / n, mag = 10 ** Math.floor(Math.log10(raw)), step = [1, 2, 2.5, 5, 10].find(s => s * mag >= raw) * mag;
  const out = []; for (let v = Math.ceil(lo / step - 1e-9) * step; v <= hi + step * 1e-6; v += step) out.push(+v.toFixed(6));
  return {ticks: out, step};
}
function timeTicks(t0, t1, px) {
  const hours = (t1 - t0) / 3600, max = Math.max(2, px / 78), step = [1, 2, 3, 6, 12, 24, 48, 72, 120, 168].find(s => hours / s <= max) || 336;
  const d = new Date(t0 * 1000); d.setMinutes(0, 0, 0); d.setHours(step >= 24 ? 0 : Math.floor(d.getHours() / step) * step);
  const out = [];
  for (; d / 1000 <= t1; d.setHours(d.getHours() + step)) if (d / 1000 >= t0) out.push([d / 1000,
    step >= 24 ? d.toLocaleDateString([], {month: 'short', day: 'numeric'}) : d.getHours() === 0 ? d.toLocaleDateString([], {weekday: 'short'}) : d.toLocaleTimeString([], {hour: 'numeric'})]);
  return out;
}
const roundTop = (x, y, w, hgt) => { const r = Math.min(4, w / 2, hgt); return `M${x} ${y + hgt}V${y + r}Q${x} ${y} ${x + r} ${y}H${x + w - r}Q${x + w} ${y} ${x + w} ${y + r}V${y + hgt}Z`; };

/** o: {t0, t1, height, series:[{name,color,pts:[[t,v]],dash,area}], band:{name,color,pts:[[t,lo,hi]]},
 *      bars:{name,color,pts:[[t,v]],width}, fmt, tick, zero, max, minSpan, gap, now, nights, group, animate, label} */
export function timeChart(host, o) {
  host.className = 'chart'; host.replaceChildren();
  const all = [...(o.series || []).flatMap(s => s.pts.map(p => p[1])), ...(o.band?.pts.flatMap(p => [p[1], p[2]]) || []), ...(o.bars?.pts.map(p => p[1]) || [])].filter(v => v != null);
  if (!all.length) { host.append(h('p', {className: 'empty', textContent: 'No readings in this range yet.'})); return; }
  const W = Math.max(260, host.clientWidth), H = o.height || 190, L = 42, R = 14, T = 12, B = 24;
  let lo = Math.min(...all), hi = Math.max(...all);
  if (o.zero) lo = 0; if (o.max) hi = o.max;
  if (hi - lo < (o.minSpan || 1)) { const m = (o.minSpan || 1) - (hi - lo); hi += o.zero ? m : m / 2; lo -= o.zero ? 0 : m / 2; }
  if (!o.max) { const pad = (hi - lo) * .08; hi += pad; if (!o.zero) lo -= pad; }
  const x = t => L + (W - L - R) * (t - o.t0) / (o.t1 - o.t0), y = v => T + (H - T - B) * (1 - (v - lo) / (hi - lo));
  const svg = el(host, 'svg', {viewBox: `0 0 ${W} ${H}`, height: H, tabindex: 0, role: 'img', 'aria-label': `${o.label}. Use the left and right arrow keys to read values.`});
  for (const [a, b] of o.nights || []) { const p = Math.max(o.t0, a), q = Math.min(o.t1, b); if (q > p) el(svg, 'rect', {x: x(p), y: T, width: x(q) - x(p), height: H - T - B, fill: '#060d1a', opacity: .45}); }
  const {ticks} = niceTicks(lo, hi, H < 130 ? 2 : 4);
  for (const v of ticks) { el(svg, 'line', {x1: L, x2: W - R, y1: y(v), y2: y(v), stroke: 'var(--grid)'}); el(svg, 'text', {x: L - 8, y: y(v) + 4, 'text-anchor': 'end'}, (o.tick || (n => n))(v)); }
  for (const [t, s] of timeTicks(o.t0, o.t1, W - L - R)) if (x(t) > L + 10 && x(t) < W - 24) el(svg, 'text', {x: x(t), y: H - 6, 'text-anchor': 'middle'}, s);
  const gap = o.gap || 1e9;
  const path = pts => { let d = '', prev = null; for (const [t, v] of pts) { if (v == null) continue; d += (prev == null || t - prev > gap ? 'M' : 'L') + x(t).toFixed(1) + ' ' + y(v).toFixed(1); prev = t; } return d; };
  if (o.band) {
    const p = o.band.pts.filter(q => q[1] != null);
    let run = []; const flush = () => { if (run.length > 1) el(svg, 'path', {d: 'M' + run.map(q => x(q[0]).toFixed(1) + ' ' + y(q[2]).toFixed(1)).join('L') + 'L' + run.reverse().map(q => x(q[0]).toFixed(1) + ' ' + y(q[1]).toFixed(1)).join('L') + 'Z', fill: o.band.color, opacity: .28}); run = []; };
    p.forEach((q, i) => { if (i && q[0] - p[i - 1][0] > gap) flush(); run.push(q); }); flush();
  }
  if (o.bars) {
    const bw = Math.max(1.5, Math.min(24, (x(o.t0 + o.bars.width) - x(o.t0)) - 2));
    for (const [t, v] of o.bars.pts) if (v > 0) el(svg, 'path', {d: roundTop(Math.max(L, Math.min(W - R - bw, x(t + o.bars.width / 2) - bw / 2)), y(v), bw, y(lo) - y(v)), fill: o.bars.color});
  }
  for (const s of o.series || []) {
    const pts = s.pts.filter(p => p[1] != null); if (!pts.length) continue;
    const d = path(pts);
    if (s.area) for (const seg of d.split('M').filter(Boolean)) { const q = seg.split('L'); el(svg, 'path', {d: `M${seg}L${q.at(-1).split(' ')[0]} ${H - B}L${q[0].split(' ')[0]} ${H - B}Z`, fill: s.color, opacity: .12}); }
    el(svg, 'path', {d, fill: 'none', stroke: s.color, 'stroke-width': 2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round',
      ...(s.dash ? {'stroke-dasharray': '2 6'} : o.animate ? {pathLength: 1, class: 'draw'} : {})});
    if (s.dot) { const p = pts.at(-1); el(svg, 'circle', {cx: x(p[0]), cy: y(p[1]), r: 5, fill: s.color, stroke: 'var(--solid)', 'stroke-width': 2}); }
  }
  if (o.now) { el(svg, 'line', {x1: x(o.now), x2: x(o.now), y1: T, y2: H - B, stroke: 'var(--ink2)', 'stroke-width': 1.5}); el(svg, 'text', {x: x(o.now) + 6, y: T + 11}, 'Now'); }

  const hair = el(svg, 'line', {y1: T, y2: H - B, stroke: '#fff', opacity: 0}), dots = (o.series || []).map(s => el(svg, 'circle', {r: 5, fill: s.color, stroke: 'var(--solid)', 'stroke-width': 2, opacity: 0}));
  const times = [...new Set([...(o.series || []).flatMap(s => s.pts), ...(o.bars?.pts || [])].filter(p => p[1] != null).map(p => p[0]))].sort((a, b) => a - b);
  const nearest = t => times.reduce((b, c) => Math.abs(c - t) < Math.abs(b - t) ? c : b, times[0]);
  let cur = null;
  const api = {
    show(t) {
      cur = nearest(t); hair.setAttribute('x1', x(cur)); hair.setAttribute('x2', x(cur)); hair.setAttribute('opacity', .55);
      (o.series || []).forEach((s, i) => { const p = s.pts.find(q => q[0] === cur && q[1] != null); dots[i].setAttribute('opacity', p ? 1 : 0); if (p) { dots[i].setAttribute('cx', x(p[0])); dots[i].setAttribute('cy', y(p[1])); } });
    },
    hide() { hair.setAttribute('opacity', 0); dots.forEach(d => d.setAttribute('opacity', 0)); },
    rows() {
      const out = [];
      for (const s of o.series || []) { const p = s.pts.find(q => q[0] === cur && q[1] != null); if (p) out.push([o.fmt(p[1]), s.name, s.color]); }
      const b = o.band?.pts.find(q => q[0] === cur && q[1] != null); if (b) out.push([`${o.fmt(b[1])} to ${o.fmt(b[2])}`, o.band.name, o.band.color]);
      const r = o.bars?.pts.find(q => q[0] === cur); if (r) out.push([o.fmt(r[1]), o.bars.name, o.bars.color]);
      return out;
    },
  };
  const group = o.group || new Set(); group.add(api);
  const move = (t, cx, cy) => { group.forEach(c => c.show(t)); showTip(cx, cy, when(cur), api.rows()); };
  const leave = () => { group.forEach(c => c.hide()); hideTip(); };
  const byPointer = ev => { const r = svg.getBoundingClientRect(); move(o.t0 + ((ev.clientX - r.left) * W / r.width - L) / (W - L - R) * (o.t1 - o.t0), ev.clientX, ev.clientY); };
  svg.addEventListener('pointermove', byPointer); svg.addEventListener('pointerdown', byPointer); svg.addEventListener('pointerleave', leave); svg.addEventListener('blur', leave);
  svg.addEventListener('keydown', ev => {
    const s = {ArrowLeft: -1, ArrowRight: 1}[ev.key]; if (!s) return; ev.preventDefault();
    const i = cur == null ? times.length - 1 : Math.max(0, Math.min(times.length - 1, times.indexOf(cur) + s)), r = svg.getBoundingClientRect();
    move(times[i], r.left + x(times[i]) * r.width / W, r.top + r.height / 2);
  });
}

/** One bar per day: floating low-to-high (key pair) or a column from zero (single key). */
export function dayBars(host, days, o) {
  host.className = 'chart'; host.replaceChildren();
  const rows = days.filter(d => d[o.hi] != null);
  if (!rows.length) { host.append(h('p', {className: 'empty', textContent: 'Fills in as days go by.'})); return; }
  const W = Math.max(260, host.clientWidth), H = o.height, L = 42, R = 8, T = 18, B = 24, slot = (W - L - R) / o.slots, bw = Math.min(16, slot - 2);
  let lo = o.lo ? Math.min(...rows.map(d => d[o.lo])) - 4 : 0, hi = Math.max(...rows.map(d => d[o.hi]), o.minMax ?? -1e9) + (o.lo ? 4 : 0); if (!o.lo) hi *= 1.1;
  const y = v => T + (H - T - B) * (1 - (v - lo) / (hi - lo)), last = dayDate(days.at(-1).date);
  const svg = el(host, 'svg', {viewBox: `0 0 ${W} ${H}`, height: H, role: 'img', 'aria-label': o.label});
  for (const v of niceTicks(lo, hi, H < 130 ? 2 : 4).ticks) { el(svg, 'line', {x1: L, x2: W - R, y1: y(v), y2: y(v), stroke: 'var(--grid)'}); el(svg, 'text', {x: L - 8, y: y(v) + 4, 'text-anchor': 'end'}, o.tick(v)); }
  const every = Math.ceil(66 / slot), top = Math.max(...rows.map(d => d[o.hi])), bottom = o.lo && Math.min(...rows.map(d => d[o.lo]));
  let didTop, didBottom;
  for (const d of rows) {
    const date = dayDate(d.date), back = Math.round((last - date) / 864e5), cx = W - R - slot * (back + .5);
    if (cx < L) continue;
    const yt = y(d[o.hi]), yb = o.lo ? y(d[o.lo]) : y(0);
    if (o.lo) el(svg, 'rect', {x: cx - bw / 2, y: yt, width: bw, height: Math.max(3, yb - yt), rx: 4, fill: o.color, class: 'mark'});
    else if (d[o.hi] > 0) el(svg, 'path', {d: roundTop(cx - bw / 2, yt, bw, yb - yt), fill: o.color, class: 'mark'});
    if (d[o.hi] === top && top > 0 && !didTop) { didTop = 1; el(svg, 'text', {x: cx, y: yt - 5, 'text-anchor': 'middle'}, o.tick(top)); }
    if (o.lo && d[o.lo] === bottom && !didBottom) { didBottom = 1; el(svg, 'text', {x: cx, y: yb + 14, 'text-anchor': 'middle'}, o.tick(bottom)); }
    if (back % every === 0 && cx > L + 14) el(svg, 'text', {x: Math.min(cx, W - 20), y: H - 5, 'text-anchor': 'middle'}, date.toLocaleDateString([], {month: 'short', day: 'numeric'}));
    tipOn(el(svg, 'rect', {x: cx - slot / 2, y: 0, width: slot, height: H - B, fill: 'transparent'}), date.toLocaleDateString([], {weekday: 'long', month: 'short', day: 'numeric'}), o.rows(d));
  }
}

const HEAT = [[42, 26, 32], [104, 46, 26], [182, 78, 28], [240, 134, 70], [255, 218, 186]];
const heat = t => { const p = Math.min(.9999, Math.max(0, t)) * 4, i = Math.floor(p); return `rgb(${HEAT[i].map((v, k) => Math.round(v + (HEAT[i + 1][k] - v) * (p - i)))})`; };
export function heatGrid(host, cells, ch) {
  host.replaceChildren();
  if (!cells.length) { host.append(h('p', {className: 'empty', textContent: 'Fills in as hours go by.'})); return; }
  const dates = [...new Set(cells.map(c => c.date))].slice(-14).reverse(), v = cells.map(c => c.temp_f), lo = Math.min(...v), hi = Math.max(...v);
  const W = Math.max(280, host.clientWidth), L = 58, cw = (W - L) / 24, svg = el(host, 'svg', {viewBox: `0 0 ${W} ${dates.length * ch + 58}`, role: 'img', 'aria-label': `Hourly temperature for the last ${dates.length} days, ${lo} to ${hi} degrees`});
  dates.forEach((d, i) => el(svg, 'text', {x: 0, y: i * ch + ch / 2 + 4}, dayDate(d).toLocaleDateString([], {weekday: 'short', day: 'numeric'})));
  for (const c of cells) {
    const r = dates.indexOf(c.date); if (r < 0) continue;
    const n = el(svg, 'rect', {x: L + c.hour * cw, y: r * ch, width: cw - 2, height: ch - 2, rx: 3, fill: heat((c.temp_f - lo) / (hi - lo || 1)), class: 'cell'});
    const hour = new Date(2000, 0, 1, c.hour).toLocaleTimeString([], {hour: 'numeric'});
    tipOn(n, `${dayDate(c.date).toLocaleDateString([], {weekday: 'long'})}, ${hour}`, [[`${c.temp_f}°F`, 'average']]);
  }
  const yb = dates.length * ch + 15;
  [0, 6, 12, 18].forEach(k => el(svg, 'text', {x: L + k * cw, y: yb}, new Date(2000, 0, 1, k).toLocaleTimeString([], {hour: 'numeric'})));
  const id = 'heatkey', g = el(el(svg, 'defs'), 'linearGradient', {id}); HEAT.forEach((c, i) => el(g, 'stop', {offset: i / 4, 'stop-color': `rgb(${c})`}));
  el(svg, 'text', {x: L, y: yb + 30}, `${Math.round(lo)}°`); el(svg, 'rect', {x: L + 34, y: yb + 21, width: 120, height: 9, rx: 4, fill: `url(#${id})`}); el(svg, 'text', {x: L + 162, y: yb + 30}, `${Math.round(hi)}°F`);
}

export const ROSE = ['#1b64be', '#338ced', '#84b9f3', '#cce3fd'];
export function windRose(host, d) {
  host.replaceChildren();
  if (!d.readings) { host.append(h('p', {className: 'empty', textContent: 'No wind above 1 mph in this range.'})); return; }
  const svg = el(host, 'svg', {viewBox: '-165 -160 330 320', role: 'img', 'aria-label': 'Wind rose: share of readings from each direction'});
  const sums = d.bins.map(b => b.reduce((a, c) => a + c, 0)), top = Math.max(...sums), step = top > 24 ? 10 : top > 9 ? 5 : 2, max = Math.ceil(top / step) * step, R = r => 14 + 116 * r / max;
  const P = (r, a) => { const q = (a - 90) * Math.PI / 180; return `${(r * Math.cos(q)).toFixed(1)} ${(r * Math.sin(q)).toFixed(1)}`; };
  for (let v = step; v <= max; v += step) el(svg, 'circle', {r: R(v), fill: 'none', stroke: 'var(--grid)'});
  d.bins.forEach((b, i) => {
    const a = i * 22.5, g = el(svg, 'g', {class: 'mark'}); let acc = 0;
    b.forEach((v, k) => { if (!v) return; const r0 = R(acc) + (acc ? 1 : 0), r1 = Math.max(r0 + .5, R(acc += v)); el(g, 'path', {d: `M${P(r0, a - 9)}L${P(r1, a - 9)}A${r1} ${r1} 0 0 1 ${P(r1, a + 9)}L${P(r0, a + 9)}A${r0} ${r0} 0 0 0 ${P(r0, a - 9)}Z`, fill: ROSE[k]}); });
    el(g, 'path', {d: `M0 0L${P(130, a - 11)}A130 130 0 0 1 ${P(130, a + 11)}Z`, fill: 'transparent'});
    tipOn(g, `From the ${CARD[i]}: ${sums[i].toFixed(1)}% of readings`, b.map((v, k) => [`${v.toFixed(1)}%`, `${d.classes[k]} mph`, ROSE[k]]).filter((_, k) => b[k]));
  });
  ['N', 'E', 'S', 'W'].forEach((s, i) => { const [x, y] = P(147, i * 90).split(' '); el(svg, 'text', {x, y: +y + 5, 'text-anchor': 'middle'}, s); });
  el(svg, 'text', {x: 97, y: 108}, `ring ${step}%`);
}
