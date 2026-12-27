// The page background: a canvas sky driven by the sun's real position and the current weather.
// scene = {cloud, rain, snow, fog: 0..1, thunder: bool, wind: mph, sun: {alt, x, y}, moon: 0..1}

const TAU = Math.PI * 2, rnd = (a = 1, b = 0) => b + Math.random() * (a - b), clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);
const rgb = (c, a = 1) => `rgba(${c.map(Math.round).join(',')},${a})`;

// sun altitude in degrees -> [zenith, middle, horizon]
const SKIES = [
  [-18, [5, 9, 24], [9, 17, 40], [18, 30, 60]],
  [-8, [12, 20, 52], [33, 42, 88], [84, 66, 104]],
  [-1, [28, 46, 96], [120, 84, 118], [226, 124, 86]],
  [6, [30, 78, 140], [92, 134, 172], [232, 176, 120]],
  [16, [24, 88, 158], [58, 130, 188], [134, 184, 212]],
  [60, [16, 82, 160], [44, 122, 190], [116, 178, 216]],
];
function skyColors(alt) {
  if (alt <= SKIES[0][0]) return SKIES[0].slice(1);
  for (let i = 1; i < SKIES.length; i++) if (alt <= SKIES[i][0]) {
    const [a, b] = [SKIES[i - 1], SKIES[i]], t = (alt - a[0]) / (b[0] - a[0]);
    return [1, 2, 3].map(k => mix(a[k], b[k], t));
  }
  return SKIES.at(-1).slice(1);
}

export function createSky(canvas) {
  const ctx = canvas.getContext('2d');
  let W, H, scene = {cloud: .3, rain: 0, snow: 0, fog: 0, thunder: false, wind: 4, sun: {alt: 30, x: 0, y: 0}, moon: .5};
  let eased = {...scene}, stars = [], drops = [], flakes = [], clouds = [], splashes = [], meteor = null, bolt = null, nextBolt = 4, t = 0;
  let sprites = [], backdrop = null, backdropKey = '', moving = true, last = 0;

  function resize() {
    // the canvas is sized by CSS to the largest viewport, so a phone's address bar sliding away changes nothing
    const w = canvas.clientWidth, h = canvas.clientHeight;
    if (w === W && h === H) return;
    W = w; H = h;
    const dpr = Math.min(devicePixelRatio || 1, 1.5, Math.sqrt(6e6 / (W * H)));   // cap the pixels on ultrawides
    canvas.width = W * dpr; canvas.height = H * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const n = W * H / 1e4;
    stars = Array.from({length: Math.min(260, n * 1.6)}, () => ({x: rnd(W), y: rnd(H * .8), r: rnd(1.4, .4), p: rnd(TAU), s: rnd(2, .5)}));
    drops = Array.from({length: Math.min(1000, 120 + n * 2.2)}, () => ({x: rnd(W * 1.4, -W * .2), y: rnd(H), z: rnd(1, .3)}));
    flakes = Array.from({length: Math.min(900, 160 + n * 2)}, () => ({x: rnd(W), y: rnd(H), z: rnd(1, .25), p: rnd(TAU)}));
    const m = Math.round(16 * Math.max(1, W / 1500));
    clouds = Array.from({length: m}, (_, i) => ({x: rnd(W * 1.3, -W * .3), y: rnd(H * .5, -H * .06), z: rnd(1, .35), k: i % 4, at: i / m}));
    backdropKey = '';
    if (!moving) draw(0);
  }

  // four soft cumulus sprites, painted once
  function makeSprites() {
    sprites = [0, 1, 2, 3].map(() => {
      const c = document.createElement('canvas'); c.width = 620; c.height = 300;
      const g = c.getContext('2d');
      for (let i = 0; i < 34; i++) {
        const u = rnd(1), x = 90 + u * 440, r = 34 + 62 * Math.sin(u * Math.PI) * rnd(1, .55), y = 205 - r * .55 * rnd(1.35, .2);
        const f = g.createRadialGradient(x, y, 0, x, y, r);
        f.addColorStop(0, 'rgba(255,255,255,.5)'); f.addColorStop(.55, 'rgba(255,255,255,.2)'); f.addColorStop(1, 'rgba(255,255,255,0)');
        g.fillStyle = f; g.fillRect(x - r, y - r, 2 * r, 2 * r);
      }
      g.globalCompositeOperation = 'source-atop';
      const s = g.createLinearGradient(0, 80, 0, 250);
      s.addColorStop(0, 'rgba(90,110,140,0)'); s.addColorStop(1, 'rgba(70,88,118,.6)');
      g.fillStyle = s; g.fillRect(0, 0, 620, 300);
      return c;
    });
  }

  // gradient and hills change slowly: repaint them only when the inputs move
  function paintBackdrop(e, gloom, day) {
    const key = [W, H, e.sun.alt.toFixed(1), gloom.toFixed(2), e.snow.toFixed(1)].join();
    if (key === backdropKey) return;
    backdropKey = key;
    backdrop ||= document.createElement('canvas');
    backdrop.width = W; backdrop.height = H;
    const g = backdrop.getContext('2d'), grey = mix([16, 21, 33], [84, 98, 116], day);
    const cols = skyColors(e.sun.alt).map((c, i) => mix(c, mix(grey, [255, 255, 255], i * .05 * day), gloom));
    const f = g.createLinearGradient(0, 0, 0, H);
    f.addColorStop(0, rgb(cols[0])); f.addColorStop(.5, rgb(cols[1])); f.addColorStop(1, rgb(cols[2]));
    g.fillStyle = f; g.fillRect(0, 0, W, H);
    for (let l = 0; l < 3; l++) {
      const base = H * (.8 + l * .065), dark = mix([9, 16, 30], [28, 62, 70], day * (1 - gloom * .5));
      g.fillStyle = rgb(mix(mix(cols[2], dark, .45 + l * .25), [214, 226, 240], e.snow * (.25 + .5 * day) * (.4 + l * .2)));
      g.beginPath(); g.moveTo(0, H);
      for (let x = 0; x <= W + 8; x += 8)
        g.lineTo(x, base + Math.sin(x / (210 - l * 36) + l * 2.1) * 26 + Math.sin(x / (83 + l * 21) + l) * 11 + Math.sin(x / 31 + l * 4) * (3 - l));
      g.lineTo(W, H); g.fill();
    }
  }

  function drawSun(e, x, y, vis) {
    const low = clamp(1 - e.sun.alt / 18), core = mix([255, 248, 222], [255, 196, 124], low), glow = mix([255, 226, 150], [255, 142, 74], low);
    ctx.save(); ctx.globalCompositeOperation = 'lighter';
    const R = Math.min(W, H) * .62, g = ctx.createRadialGradient(x, y, 10, x, y, R);
    g.addColorStop(0, rgb(glow, .55 * vis)); g.addColorStop(.25, rgb(glow, .17 * vis)); g.addColorStop(1, rgb(glow, 0));
    ctx.fillStyle = g; ctx.fillRect(x - R, y - R, 2 * R, 2 * R);
    ctx.translate(x, y); ctx.rotate(t * .025);
    for (let i = 0; i < 14; i++) {
      ctx.rotate(TAU / 14);
      const len = R * (.6 + .26 * Math.sin(t * .4 + i * 1.7)), r = ctx.createLinearGradient(0, 0, len, 0);
      r.addColorStop(0, rgb(glow, .15 * vis)); r.addColorStop(1, rgb(glow, 0));
      ctx.fillStyle = r; ctx.beginPath(); ctx.moveTo(34, -5); ctx.lineTo(len, -len * .06); ctx.lineTo(len, len * .06); ctx.lineTo(34, 5); ctx.fill();
    }
    ctx.restore();
    ctx.fillStyle = rgb(core, clamp(vis * 1.4)); ctx.beginPath(); ctx.arc(x, y, 38, 0, TAU); ctx.fill();
  }

  function drawMoon(phase, x, y, vis) {
    const r = 32, g = ctx.createRadialGradient(x, y, r * .8, x, y, r * 6);
    g.addColorStop(0, `rgba(190,210,245,${.26 * vis})`); g.addColorStop(1, 'rgba(190,210,245,0)');
    ctx.fillStyle = g; ctx.fillRect(x - 200, y - 200, 400, 400);
    ctx.fillStyle = `rgba(150,168,205,${.13 * vis})`; ctx.beginPath(); ctx.arc(x, y, r, 0, TAU); ctx.fill();
    // lit part: half disc on the sunward side plus/minus the terminator ellipse
    const k = Math.cos(phase * TAU), wax = phase < .5 ? 1 : -1;
    ctx.fillStyle = `rgba(238,242,250,${.95 * vis})`;
    ctx.beginPath(); ctx.arc(x, y, r, -Math.PI / 2, Math.PI / 2, wax < 0);
    ctx.ellipse(x, y, Math.abs(k) * r, r, 0, Math.PI / 2, -Math.PI / 2, (k > 0) === (wax > 0)); ctx.fill();
  }

  function strike() {
    const pts = [[rnd(W * .9, W * .1), -10]];
    while (pts.at(-1)[1] < H * .62) { const [x, y] = pts.at(-1); pts.push([x + rnd(34, -34), y + rnd(44, 14)]); }
    bolt = {pts, twig: pts.slice(5, 11).map(([x, y], i) => [x + i * 17, y + i * 6]), life: 1};
  }

  function draw(dt) {
    const ease = dt ? 1 - Math.exp(-dt * 1.1) : 1;
    for (const k of ['cloud', 'rain', 'snow', 'fog', 'wind']) eased[k] += (scene[k] - eased[k]) * ease;
    eased.sun = {alt: eased.sun.alt + (scene.sun.alt - eased.sun.alt) * ease, x: scene.sun.x, y: scene.sun.y};
    const e = eased, day = clamp((e.sun.alt + 8) / 16);
    const gloom = clamp(Math.max((e.cloud - .55) * 1.5, e.rain * 1.1, e.snow * .8, e.fog * .75) + (scene.thunder ? .2 : 0), 0, .92);
    const lean = clamp(e.wind / 30, 0, 1.1);
    paintBackdrop(e, gloom, day);
    ctx.drawImage(backdrop, 0, 0, W, H);

    const starry = (1 - clamp((e.sun.alt + 14) / 12)) * (1 - clamp(e.cloud * 1.05)) * (1 - gloom);
    if (starry > .02) {
      ctx.fillStyle = '#fff';
      for (const s of stars) { ctx.globalAlpha = starry * (.55 + .45 * Math.sin(t * s.s + s.p)); ctx.fillRect(s.x, s.y, s.r * 1.4, s.r * 1.4); }
      ctx.globalAlpha = 1;
      if (!meteor && dt && Math.random() < dt / 25) meteor = {x: rnd(W * .8, W * .2), y: rnd(H * .3), l: 1};
      if (meteor) {
        meteor.x += 620 * dt; meteor.y += 250 * dt; meteor.l -= dt * 1.3;
        const g = ctx.createLinearGradient(meteor.x, meteor.y, meteor.x - 130, meteor.y - 52);
        g.addColorStop(0, `rgba(255,255,255,${clamp(meteor.l) * starry})`); g.addColorStop(1, 'rgba(255,255,255,0)');
        ctx.strokeStyle = g; ctx.lineWidth = 2; ctx.beginPath(); ctx.moveTo(meteor.x, meteor.y); ctx.lineTo(meteor.x - 130, meteor.y - 52); ctx.stroke();
        if (meteor.l <= 0) meteor = null;
      }
    }
    const vis = clamp(1 - gloom * 1.4);
    if (e.sun.alt > -4 && vis > .1) drawSun(e, e.sun.x, e.sun.y, vis * clamp((e.sun.alt + 4) / 5));
    if (e.sun.alt < -4 && vis > .1) drawMoon(scene.moon, W * (W < 700 ? .76 : W < 2200 ? .56 : .2), H * (W < 2200 ? .2 : .1), vis * clamp((-4 - e.sun.alt) / 5));

    for (const c of clouds) {
      const w = (300 + 520 * c.z) * (W < 700 ? .7 : 1), show = clamp((e.cloud * 1.15 - c.at) * 6);
      c.x += dt * (2 + e.wind * 1.4) * c.z;
      if (c.x > W + 20) { c.x = -w; c.y = rnd(H * .5, -H * .06); }
      if (show) { ctx.globalAlpha = show * (.3 + .55 * c.z) * (.4 + .6 * day); ctx.drawImage(sprites[c.k], c.x, c.y, w, w * .484); }
    }
    ctx.globalAlpha = 1;

    if (e.rain > .02) {
      const n = drops.length * clamp(.25 + e.rain), sl = lean * .55;
      for (let layer = 0; layer < 3; layer++) {   // one stroke per depth layer: hundreds of drops, three draw calls
        ctx.strokeStyle = `rgba(200,222,248,${.34 + layer * .17})`; ctx.lineWidth = 1 + layer * .6; ctx.beginPath();
        for (let i = 0; i < n; i++) {
          const d = drops[i]; if (Math.min(2, Math.floor((d.z - .3) / .234)) !== layer) continue;
          const v = 620 + 760 * d.z, len = 10 + 22 * d.z * (.6 + e.rain * .6);
          d.y += v * dt; d.x += v * sl * dt;
          if (d.y > H) { if (layer === 2 && splashes.length < 60) splashes.push({x: d.x, y: H - rnd(H * .07), l: 1}); d.y = -30; d.x = rnd(W * 1.1, -W * .5 * lean - 40); }
          ctx.moveTo(d.x, d.y); ctx.lineTo(d.x - len * sl, d.y - len);
        }
        ctx.stroke();
      }
      ctx.lineWidth = 1;
      splashes = splashes.filter(s => (s.l -= dt * 3.4) > 0);
      for (const s of splashes) { ctx.strokeStyle = `rgba(200,222,248,${s.l * .55})`; ctx.beginPath(); ctx.ellipse(s.x, s.y, (1 - s.l) * 12, (1 - s.l) * 4, 0, 0, TAU); ctx.stroke(); }
    }
    if (e.snow > .02) {
      const n = flakes.length * clamp(.25 + e.snow);
      ctx.fillStyle = '#fff';
      for (let i = 0; i < n; i++) {
        const f = flakes[i];
        f.y += (28 + 62 * f.z) * dt; f.x += (Math.sin(t * 1.1 + f.p) * 16 + e.wind * 5 * f.z) * dt;
        if (f.y > H + 6) { f.y = -6; f.x = rnd(W); } if (f.x > W + 6) f.x = -6;
        ctx.globalAlpha = .35 + .6 * f.z; ctx.beginPath(); ctx.arc(f.x, f.y, .9 + 3.6 * f.z * f.z, 0, TAU); ctx.fill();
      }
      ctx.globalAlpha = 1;
    }
    if (e.fog > .02) for (let i = 0; i < 5; i++) {
      const y = H * (.2 + i * .17) + Math.sin(t * .13 + i * 2) * 26, h = H * .3, c = mix([70, 82, 104], [206, 215, 226], day);
      const g = ctx.createLinearGradient(0, y - h / 2, 0, y + h / 2), a = e.fog * (.24 + .1 * Math.sin(t * .2 + i));
      g.addColorStop(0, rgb(c, 0)); g.addColorStop(.5, rgb(c, a)); g.addColorStop(1, rgb(c, 0));
      ctx.fillStyle = g; ctx.fillRect(0, y - h / 2, W, h);
    }
    if (scene.thunder && dt) {
      if ((nextBolt -= dt) < 0) { strike(); nextBolt = rnd(14, 6); }   // seconds apart, and a soft glow: never a strobe
      if (bolt) {
        ctx.fillStyle = `rgba(190,205,255,${bolt.life * .16})`; ctx.fillRect(0, 0, W, H);
        ctx.strokeStyle = `rgba(236,240,255,${bolt.life})`; ctx.shadowColor = '#9db4ff'; ctx.shadowBlur = 22; ctx.lineJoin = 'round';
        for (const [line, w] of [[bolt.pts, 2.6], [bolt.twig, 1.3]]) { ctx.lineWidth = w; ctx.beginPath(); line.forEach(p => ctx.lineTo(...p)); ctx.stroke(); }
        ctx.shadowBlur = 0;
        if ((bolt.life -= dt * 1.5) <= 0) bolt = null;
      }
    }
  }

  function loop(ms) {
    if (!moving) return;
    requestAnimationFrame(loop);
    if (ms - last < 30) return;                  // ~30 fps is plenty for weather and easy on a wall tablet
    const dt = Math.min(.08, (ms - last) / 1000); last = ms; t += dt;
    draw(dt);
  }

  makeSprites(); resize();
  addEventListener('resize', resize);
  requestAnimationFrame(loop);
  return {
    set(next) { scene = {...scene, ...next}; if (!moving) draw(0); },
    motion(on) { const was = moving; moving = on; if (on && !was) requestAnimationFrame(loop); if (!on) draw(0); },
  };
}
