// Weather maths and vocabulary: condition text -> scene, sun and moon, comfort formulas, icons.
const RAD = Math.PI / 180;

export function classify(text, forecast = false) {
  const s = (text || '').toLowerCase(), has = r => r.test(s);
  const amount = has(/heavy/) ? 1 : has(/light|drizzle|slight|isolated|flurr/) ? .35 : .6;
  // "Chance Rain" is a forecast, not weather: only certain wording counts as falling now
  const falling = !(forecast && has(/chance|isolated|scattered|slight|possible/)) && !has(/vicinity/);
  const snow = has(/snow|flurr|blizzard|ice pellets|sleet|wintry/), rain = has(/rain|shower|drizzle|storm|freezing/) && !(has(/snow shower|snow storm/) && !has(/rain/));
  let cloud = has(/overcast|cloudy/) ? 1 : .3;
  if (has(/mostly cloudy|broken/)) cloud = .8;
  if (has(/partly|scattered clouds/)) cloud = .45;
  if (has(/mostly (sunny|clear)|few clouds/)) cloud = .2;
  if (has(/^(sunny|clear|fair|hot|cold)/)) cloud = .04;
  if (rain || snow) cloud = Math.max(cloud, .9);
  const fog = has(/fog|mist|haze|smoke|dust/) ? (has(/patchy|haze|mist|smoke/) ? .5 : .9) : 0;
  const thunder = has(/thunder|t-storm|tstorm/);
  const kind = thunder ? 'storm' : snow ? 'snow' : rain ? 'rain' : fog ? 'fog' : cloud > .7 ? 'cloudy' : cloud > .3 ? 'partly' : 'clear';
  return {cloud, fog, rain: rain && falling ? amount : 0, snow: snow && falling ? amount : 0, thunder: thunder && falling, kind};
}
export const PRESETS = {
  clear: {cloud: .04, rain: 0, snow: 0, fog: 0, thunder: false}, partly: {cloud: .45, rain: 0, snow: 0, fog: 0, thunder: false},
  cloudy: {cloud: 1, rain: 0, snow: 0, fog: 0, thunder: false}, rain: {cloud: 1, rain: .7, snow: 0, fog: 0, thunder: false},
  storm: {cloud: 1, rain: 1, snow: 0, fog: 0, thunder: true}, snow: {cloud: .9, rain: 0, snow: .8, fog: 0, thunder: false},
  fog: {cloud: .7, rain: 0, snow: 0, fog: .95, thunder: false},
};

export function sunAlt(ts, lat, lon) {
  const d = ts / 86400 - 10957.5, g = (357.529 + .98560028 * d) * RAD, q = 280.459 + .98564736 * d;
  const l = (q + 1.915 * Math.sin(g) + .02 * Math.sin(2 * g)) * RAD, e = (23.439 - 3.6e-7 * d) * RAD;
  const dec = Math.asin(Math.sin(e) * Math.sin(l)), ra = Math.atan2(Math.cos(e) * Math.sin(l), Math.cos(l));
  const ha = (280.46062 + 360.98564737 * d + lon) * RAD - ra;
  return Math.asin(Math.sin(lat * RAD) * Math.sin(dec) + Math.cos(lat * RAD) * Math.cos(dec) * Math.cos(ha)) / RAD;
}
/** Sunrise and sunset around the solar day containing ts; null in polar day/night. */
export function sunTimes(ts, lat, lon) {
  const noon = (Math.floor(ts / 86400 + lon / 360) + .5 - lon / 360) * 86400, up = t => sunAlt(t, lat, lon) > -.833;
  const cross = (a, b) => { if (up(a) === up(b)) return null; const was = up(a); while (Math.abs(b - a) > 20) { const m = (a + b) / 2; if (up(m) === was) a = m; else b = m; } return (a + b) / 2; };
  return {noon, rise: cross(noon - 43200, noon), set: cross(noon, noon + 43200)};
}
export const moonPhase = ts => ((ts / 86400 + 2440587.5 - 2451550.1) / 29.530588853 % 1 + 1) % 1;
export const moonName = p => ['New moon', 'Waxing crescent', 'First quarter', 'Waxing gibbous', 'Full moon', 'Waning gibbous', 'Last quarter', 'Waning crescent'][Math.round(p * 8) % 8];

export function dewPoint(f, rh) { if (f == null || !rh) return null; const c = (f - 32) / 1.8, g = Math.log(rh / 100) + 17.625 * c / (243.04 + c); return 243.04 * g / (17.625 - g) * 1.8 + 32; }
/** NWS wind chill (50 °F and below, wind over 3 mph) and heat index (80 °F and up). */
export function feelsLike(f, rh, w) {
  if (f == null) return null;
  if (f <= 50 && w > 3) { const v = w ** .16; return 35.74 + .6215 * f - 35.75 * v + .4275 * f * v; }
  if (f >= 80 && rh >= 40) return -42.379 + 2.04901523 * f + 10.14333127 * rh - .22475541 * f * rh - .00683783 * f * f - .05481717 * rh * rh + .00122874 * f * f * rh + .00085282 * f * rh * rh - .00000199 * f * f * rh * rh;
  return f;
}

const CLOUD = '<path class="drift" d="M12 30a7 7 0 0 1 .8-14 10 10 0 0 1 18.8 1.6A6.3 6.3 0 0 1 31 30z" fill="FILL"/>';
const cloud = (fill = '#c9d5e6') => CLOUD.replace('FILL', fill);
const SUN = '<g class="spin" stroke="#ffc94d" stroke-width="2.4" stroke-linecap="round"><circle cx="20" cy="20" r="7.5" fill="#ffc94d" stroke="none"/>' + [0, 45, 90, 135, 180, 225, 270, 315].map(a => `<path d="M20 4.5v4" transform="rotate(${a} 20 20)"/>`).join('') + '</g>';
const MOON = '<path d="M26 28.5A12 12 0 1 1 21 7a10 10 0 0 0 5 21.5z" fill="#dfe7f5"/>';
const small = s => `<g transform="translate(13 -5) scale(.72)">${s}</g>`;
const up = s => `<g transform="translate(0 -5)">${s}</g>`;
/** Static, trusted markup: `kind` only selects a drawing. */
export function icon(kind, day = true) {
  const s = day ? SUN : MOON;
  const body = {
    clear: s, partly: small(s) + cloud(), cloudy: `<g transform="translate(7 -6) scale(.8)">${cloud('#7f90ab')}</g>` + cloud(),
    rain: up(cloud()) + '<g stroke="#6aabf1" stroke-width="2.4" stroke-linecap="round"><path class="fall" d="m15 29-1 4M27 29l-1 4"/><path class="fall b" d="m21 29-1 4"/></g>',
    snow: up(cloud()) + '<g fill="#fff"><g class="fall slow"><circle cx="14" cy="31" r="1.9"/><circle cx="27" cy="31" r="1.9"/></g><circle class="fall slow b" cx="20.500" cy="32" r="1.900"/></g>',
    storm: up(cloud('#93a3bd')) + '<path d="m22 22-6 9h4l-2 8 8-11h-4l3-6z" fill="#ffc94d"/>',
    fog: up(cloud('#93a3bd')) + '<g class="drift" stroke="#c9d5e6" stroke-width="2.4" stroke-linecap="round"><path d="M9 30h20M13 35h19"/></g>',
  }[kind];
  const t = document.createElement('template'); t.innerHTML = `<svg class="wx" viewBox="0 0 40 40" aria-hidden="true">${body}</svg>`;
  return t.content.firstChild;
}
