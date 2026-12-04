// Starlight Survey — The Ember Reach.
// A complete, original space exploration game: pilot the survey ship SV Kestrel
// across a hand-made star system, scan five planets, mine asteroids, mind your
// fuel and hull, and fill the discovery log. Canvas 2D, no libraries, no network.
// Desktop Chrome: WASD / arrows to thrust, mouse click to set a nav beacon,
// E to scan, F to rescue a derelict crew, Space to brake, P pause, M mute, R restart.
'use strict';

import { createDerelictSystem } from './derelicts.js';

const canvas = document.getElementById('game');
const ctx = canvas.getContext('2d');
const statusEl = document.getElementById('status');

const VW = 1280, VH = 720;           // logical view size
const WORLD_W = 4200, WORLD_H = 3000;
const STAR = { x: 2100, y: 1500 };   // Ember, the system star
const TAU = Math.PI * 2;

const params = new URLSearchParams(location.search);
const SHOT = params.get('shot') || '';
const SEED = Number(params.get('seed') || '1');

// ---- deterministic RNG (mulberry32) ----
function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rng = mulberry32(SEED * 2654435761 % 4294967296 || 7);
const rand = (a, b) => a + rng() * (b - a);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const dist = (ax, ay, bx, by) => Math.hypot(ax - bx, ay - by);

// ---- audio: tiny synth, created on first gesture ----
let audio = null, muted = false;
function ensureAudio() {
  if (audio || muted) return;
  try {
    const AC = window.AudioContext || window.webkitAudioContext;
    audio = new AC();
  } catch { audio = null; }
}
function blip(freq, dur = 0.12, type = 'sine', vol = 0.08) {
  if (!audio || muted) return;
  try {
    const o = audio.createOscillator(), g = audio.createGain();
    o.type = type; o.frequency.value = freq;
    g.gain.setValueAtTime(vol, audio.currentTime);
    g.gain.exponentialRampToValueAtTime(0.001, audio.currentTime + dur);
    o.connect(g).connect(audio.destination);
    o.start(); o.stop(audio.currentTime + dur);
  } catch { /* silent */ }
}

// ---- world data ----
const PLANETS = [
  { id: 'cinder', name: 'CINDER', sub: 'lava world', orbit: 520, angle: 0.6, size: 34,
    colors: ['#ff7a2f', '#c22e12', '#ffb347'], res: 'titanium', yield: 24,
    find: 'Rivers of molten basalt — titanium veins run under the crust.' },
  { id: 'verdant', name: 'VERDANT', sub: 'jungle world', orbit: 880, angle: 2.4, size: 46,
    colors: ['#3fae5a', '#1d6b34', '#9be15d'], res: 'xenocrystal', yield: 12,
    find: 'Canopy forests glow at night — xenocrystals grow in the root caves.' },
  { id: 'tidepool', name: 'TIDEPOOL', sub: 'ocean world', orbit: 1240, angle: 4.1, size: 40,
    colors: ['#2f8fff', '#0b3d91', '#7fd4ff'], res: 'helium', yield: 30,
    find: 'A planet-wide ocean. Helium-3 vents bubble up from deep trenches.' },
  { id: 'frostfall', name: 'FROSTFALL', sub: 'ice world', orbit: 1620, angle: 5.5, size: 36,
    colors: ['#cfe8ff', '#7fb2e5', '#ffffff'], res: 'xenocrystal', yield: 10,
    find: 'Glaciers hide crystal caverns — and something warm beneath the ice.' },
  { id: 'hollow', name: 'HOLLOW', sub: 'ringed giant', orbit: 1980, angle: 3.3, size: 54,
    colors: ['#b98cff', '#6a3fb5', '#ffd166'], res: 'titanium', yield: 28,
    find: 'A gas giant with a hollow ring — shepherd moons herd the debris.' },
];
const STATION = { name: 'WAYFARER STATION', x: 2100, y: 820 };
const ANOMALIES = [
  { x: 1150, y: 900, found: false },
  { x: 3100, y: 2100, found: false },
  { x: 2650, y: 620, found: false },
];

// Asteroid belt + drifting resource rocks, seeded.
const rocks = [];
for (let i = 0; i < 90; i++) {
  const a = rng() * TAU, r = 1400 + rng() * 130;
  rocks.push({
    x: STAR.x + Math.cos(a) * r, y: STAR.y + Math.sin(a) * r * 0.72,
    s: rand(6, 16), spin: rand(-1, 1), rot: rng() * TAU,
    kind: rng() < 0.45 ? 'titanium' : (rng() < 0.5 ? 'helium' : 'xenocrystal'),
    vx: rand(-6, 6), vy: rand(-6, 6), taken: false,
  });
}
// Far starfield (screen-space parallax layers).
const stars = [];
for (let i = 0; i < 260; i++) {
  stars.push({ x: rng() * VW * 1.4, y: rng() * VH * 1.4, s: rand(0.6, 2.2), p: 0.15 + rng() * 0.5, tw: rng() * TAU });
}

// ---- game state ----
const G = {
  mode: 'title', // title | playing | paused | complete | wrecked | stranded
  time: 0, mission: 0,
  ship: { x: 2100, y: 2050, vx: 0, vy: 0, angle: -Math.PI / 2, thrust: false },
  cam: { x: 2100, y: 2050 },
  fuel: 100, hull: 100, crew: 0,
  res: { helium: 0, titanium: 0, xenocrystal: 0, salvage: 0 },
  surveyed: {}, log: [], scan: null, // {planet, t}
  nav: null, // {x, y}
  flare: { next: 42, warn: 0, active: 0 },
  shake: 0, score: 0,
  mined: 0, anomaliesFound: 0,
  message: '', messageT: 0,
  best: 0,
};

function fmtClock(t) {
  const m = Math.floor(t / 60), s = Math.floor(t % 60);
  return String(m).padStart(2, '0') + ':' + String(s).padStart(2, '0');
}
function log(msg, kind = 'info') {
  G.log.unshift({ t: fmtClock(G.mission), msg, kind });
  if (G.log.length > 40) G.log.length = 40;
  statusEl.textContent = msg;
}
function toast(msg) { G.message = msg; G.messageT = 3; }
function addRes(kind, n) {
  G.res[kind] += n;
  G.score += n * (kind === 'xenocrystal' ? 5 : kind === 'titanium' ? 2 : 1);
}
function planetPos(p) {
  return { x: STAR.x + Math.cos(p.angle) * p.orbit, y: STAR.y + Math.sin(p.angle) * p.orbit * 0.72 };
}
function surveyedCount() { return PLANETS.filter(p => G.surveyed[p.id]).length; }

// Derelict rescue system: four SOS wrecks with crews to save (see derelicts.js).
const derelicts = createDerelictSystem({
  G, ctx, VW, VH, WORLD_W, WORLD_H, STAR, TAU, PLANETS, planetPos, STATION,
  log, toast, addRes, blip, burst, dist, rand, clamp,
});

// ---- flow ----
function startGame() {
  G.mode = 'playing'; G.mission = 0; G.time = 0;
  G.ship = { x: 2100, y: 2050, vx: 0, vy: 0, angle: -Math.PI / 2, thrust: false };
  G.fuel = 100; G.hull = 100; G.crew = 0; G.res = { helium: 0, titanium: 0, xenocrystal: 0, salvage: 0 };
  G.surveyed = {}; G.log = []; G.scan = null; G.nav = null; G.mined = 0; G.anomaliesFound = 0;
  derelicts.reset();
  G.flare = { next: 42, warn: 0, active: 0 };
  for (const r of rocks) r.taken = false;
  for (const a of ANOMALIES) a.found = false;
  log('Launch from Wayfarer Station — survey all 5 planets of the Ember Reach.', 'info');
  log('Tip: fly close to a planet and press E to scan it.', 'info');
  blip(440, 0.15, 'sine', 0.1); blip(660, 0.2, 'sine', 0.08);
}
function surveyPlanet(p) {
  G.surveyed[p.id] = true;
  addRes(p.res, p.yield);
  const label = { helium: 'Helium-3', titanium: 'Titanium', xenocrystal: 'Xenocrystal' }[p.res];
  log(`SURVEYED ${p.name} — ${p.find} (+${p.yield} ${label})`, 'find');
  toast(`${p.name} surveyed! +${p.yield} ${label}`);
  blip(880, 0.25, 'sine', 0.1); setTimeout(() => blip(1320, 0.3, 'sine', 0.08), 120);
  if (surveyedCount() === PLANETS.length) {
    G.mode = 'complete';
    log('ALL 5 PLANETS SURVEYED — the Ember Reach chart is complete!', 'find');
    blip(523, 0.3, 'sine', 0.1); setTimeout(() => blip(784, 0.4, 'sine', 0.1), 200);
  }
}
function gameOver(kind) {
  G.mode = kind; // 'wrecked' | 'stranded'
  log(kind === 'wrecked' ? 'Hull failure — the Kestrel is lost.' : 'Out of fuel, adrift in the dark.', 'bad');
  blip(160, 0.6, 'sawtooth', 0.1);
}

// ---- input ----
const keys = {};
addEventListener('keydown', (e) => {
  if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', ' '].includes(e.key)) e.preventDefault();
  ensureAudio();
  keys[e.key.toLowerCase()] = true;
  if (e.key === 'Enter' || e.key === ' ') {
    if (G.mode === 'title') startGame();
    else if (G.mode === 'complete' || G.mode === 'wrecked' || G.mode === 'stranded') startGame();
  }
  if (e.key.toLowerCase() === 'p' && G.mode === 'playing') { G.mode = 'paused'; toast('Paused — press P to resume'); }
  else if (e.key.toLowerCase() === 'p' && G.mode === 'paused') G.mode = 'playing';
  if (e.key.toLowerCase() === 'm') { muted = !muted; toast(muted ? 'Sound off' : 'Sound on'); }
  if (e.key.toLowerCase() === 'r' && G.mode !== 'title') startGame();
  if (e.key.toLowerCase() === 'e') tryScan();
  if (e.key.toLowerCase() === 'f') derelicts.tryRescue();
});
addEventListener('keyup', (e) => { keys[e.key.toLowerCase()] = false; });
canvas.addEventListener('mousedown', (e) => {
  ensureAudio();
  if (G.mode === 'title') { startGame(); return; }
  if (G.mode === 'complete' || G.mode === 'wrecked' || G.mode === 'stranded') { startGame(); return; }
  if (G.mode !== 'playing') return;
  const r = canvas.getBoundingClientRect();
  const sx = (e.clientX - r.left) / r.width * VW, sy = (e.clientY - r.top) / r.height * VH;
  // Click a planet in range to scan it.
  for (const p of PLANETS) {
    const pp = planetPos(p);
    const wx = pp.x - (G.cam.x - VW / 2), wy = pp.y - (G.cam.y - VH / 2);
    if (Math.hypot(sx - wx, sy - wy) < p.size + 14) { tryScan(p); return; }
  }
  // Click a derelict to start a rescue (range is checked by the system).
  const dd = derelicts.atScreen(sx, sy);
  if (dd) { derelicts.tryRescue(dd); return; }
  // Otherwise set a nav beacon (autopilot target).
  G.nav = { x: G.cam.x - VW / 2 + sx, y: G.cam.y - VH / 2 + sy };
  toast('Nav beacon set — autopilot engaged');
  blip(700, 0.08, 'sine', 0.06);
});
function tryScan(forced) {
  if (G.mode !== 'playing' || G.scan) return;
  let best = forced || null, bd = Infinity;
  if (!best) {
    for (const p of PLANETS) {
      if (G.surveyed[p.id]) continue;
      const pp = planetPos(p);
      const d = dist(G.ship.x, G.ship.y, pp.x, pp.y) - p.size;
      if (d < bd) { bd = d; best = p; }
    }
    if (!best || bd > 150) { toast('No planet in scan range — fly closer'); return; }
  } else {
    const pp = planetPos(best);
    if (dist(G.ship.x, G.ship.y, pp.x, pp.y) - best.size > 170) { toast(`${best.name} is out of scan range`); return; }
  }
  G.scan = { planet: best, t: 0, dur: 2.5 };
  log(`Scanning ${best.name}…`, 'info');
  blip(520, 0.1, 'square', 0.05);
}

// ---- update ----
function update(dt) {
  G.time += dt;
  if (G.mode !== 'playing') return;
  G.mission += dt;
  const s = G.ship;

  // Thrust: WASD / arrows steer; nav beacon autopilot otherwise.
  let ax = 0, ay = 0;
  if (keys['w'] || keys['arrowup']) ay -= 1;
  if (keys['s'] || keys['arrowdown']) ay += 1;
  if (keys['a'] || keys['arrowleft']) ax -= 1;
  if (keys['d'] || keys['arrowright']) ax += 1;
  if (ax || ay) {
    G.nav = null;
    const m = Math.hypot(ax, ay); ax /= m; ay /= m;
    s.angle = Math.atan2(ay, ax);
  } else if (G.nav) {
    const d = dist(s.x, s.y, G.nav.x, G.nav.y);
    if (d < 24) { G.nav = null; }
    else { ax = (G.nav.x - s.x) / d; ay = (G.nav.y - s.y) / d; s.angle = Math.atan2(ay, ax); }
  }
  if (keys[' ']) { s.vx *= 0.9; s.vy *= 0.9; }
  const thrusting = (ax || ay) && G.fuel > 0;
  s.thrust = !!thrusting;
  if (thrusting) {
    s.vx += ax * 260 * dt; s.vy += ay * 260 * dt;
    G.fuel = Math.max(0, G.fuel - 1.1 * dt);
    if (Math.random() < dt * 8) spawnFlame();
  }
  const sp = Math.hypot(s.vx, s.vy);
  if (sp > 340) { s.vx *= 340 / sp; s.vy *= 340 / sp; }
  s.vx *= Math.pow(0.4, dt); s.vy *= Math.pow(0.4, dt);
  s.x = clamp(s.x + s.vx * dt, 80, WORLD_W - 80);
  s.y = clamp(s.y + s.vy * dt, 80, WORLD_H - 80);
  if (s.x <= 90 || s.x >= WORLD_W - 90 || s.y <= 90 || s.y >= WORLD_H - 90) { s.vx *= -0.4; s.vy *= -0.4; }

  // Solar scoop near the star.
  const dStar = dist(s.x, s.y, STAR.x, STAR.y);
  if (dStar < 430 && G.fuel < 100) {
    G.fuel = Math.min(100, G.fuel + 9 * dt);
    if (!G.scoopLogged) { G.scoopLogged = true; log('Solar scoop charging — fuel replenishing near Ember.', 'info'); }
  } else if (dStar >= 460) { G.scoopLogged = false; }
  // Station dock: refuel + repair.
  if (dist(s.x, s.y, STATION.x, STATION.y) < 100) {
    if (G.fuel < 100 || G.hull < 100) {
      G.fuel = Math.min(100, G.fuel + 40 * dt);
      G.hull = Math.min(100, G.hull + 25 * dt);
      if (Math.random() < dt * 1.2) { log('Docked at Wayfarer Station — refuelling and repairs.', 'info'); blip(600, 0.1, 'sine', 0.05); }
    }
  }
  // Solar flare cycle.
  const fl = G.flare;
  if (fl.active > 0) {
    fl.active -= dt;
    if (dStar < 950) {
      G.hull -= 9 * dt; G.shake = 5;
      if (Math.random() < dt) log('SOLAR FLARE — hull taking damage! Get clear of Ember!', 'bad');
    }
  } else if (fl.warn > 0) {
    fl.warn -= dt;
    if (fl.warn <= 0) { fl.active = 6; log('Solar flare erupting from Ember!', 'bad'); blip(220, 0.5, 'sawtooth', 0.08); }
  } else {
    fl.next -= dt;
    if (fl.next <= 0) { fl.warn = 5; fl.next = rand(38, 55); log('WARNING: solar flare building on Ember — keep your distance.', 'bad'); blip(330, 0.2, 'square', 0.06); }
  }
  // Asteroid collisions + mining.
  for (const r of rocks) {
    r.rot += r.spin * dt; r.x += r.vx * dt; r.y += r.vy * dt;
    if (r.x < 60 || r.x > WORLD_W - 60) r.vx *= -1;
    if (r.y < 60 || r.y > WORLD_H - 60) r.vy *= -1;
    if (r.taken) continue;
    const d = dist(s.x, s.y, r.x, r.y);
    if (d < r.s + 14) {
      r.taken = true; G.mined++;
      const n = r.kind === 'xenocrystal' ? 2 : r.kind === 'titanium' ? 5 : 6;
      addRes(r.kind, n);
      const label = { helium: 'Helium-3', titanium: 'Titanium', xenocrystal: 'Xenocrystal' }[r.kind];
      if (G.mined === 1) log(`First catch! Mined a drifting rock: +${n} ${label}.`, 'find');
      else if (G.mined % 5 === 0) log(`Mined ${G.mined} rocks — cargo holds +${n} ${label}.`, 'info');
      burst(r.x, r.y, r.kind);
      blip(980, 0.08, 'triangle', 0.07);
      if (sp > 200) { G.hull -= 4; G.shake = 4; log('Rough impact — hull -4%. Slow down in the belt.', 'bad'); }
    }
  }
  // Anomalies.
  for (const a of ANOMALIES) {
    if (!a.found && dist(s.x, s.y, a.x, a.y) < 70) {
      a.found = true; G.anomaliesFound++;
      addRes('xenocrystal', 8);
      log(`ANOMALY FOUND — a derelict probe beacon, still broadcasting. +8 Xenocrystal.`, 'find');
      blip(1200, 0.2, 'sine', 0.09);
    }
  }
  // Derelict distress beacons: first contact, SOS pings, reactor leaks,
  // and the rescue docking channel.
  derelicts.update(dt);
  // Scan channel.
  if (G.scan) {
    G.scan.t += dt;
    const pp = planetPos(G.scan.planet);
    if (dist(s.x, s.y, pp.x, pp.y) - G.scan.planet.size > 220) {
      log(`Scan of ${G.scan.planet.name} interrupted — out of range.`, 'bad');
      G.scan = null;
    } else if (G.scan.t >= G.scan.dur) {
      const p = G.scan.planet; G.scan = null;
      surveyPlanet(p);
    }
  }
  // Fuel / hull failure.
  if (G.fuel <= 0 && sp < 12 && dist(s.x, s.y, STATION.x, STATION.y) > 130 && dStar > 460) gameOver('stranded');
  if (G.hull <= 0) { G.hull = 0; gameOver('wrecked'); }
  if (G.messageT > 0) G.messageT -= dt;
  if (G.shake > 0) G.shake = Math.max(0, G.shake - 20 * dt);

  // Camera follows ship, clamped to world.
  G.cam.x += (clamp(s.x, VW / 2, WORLD_W - VW / 2) - G.cam.x) * Math.min(1, 5 * dt);
  G.cam.y += (clamp(s.y, VH / 2, WORLD_H - VH / 2) - G.cam.y) * Math.min(1, 5 * dt);

  updateParticles(dt);
}

// ---- particles ----
const parts = [];
function spawnFlame() {
  const s = G.ship;
  parts.push({ x: s.x - Math.cos(s.angle) * 16, y: s.y - Math.sin(s.angle) * 16,
    vx: -Math.cos(s.angle) * 60 + rand(-20, 20), vy: -Math.sin(s.angle) * 60 + rand(-20, 20),
    life: 0.35, max: 0.35, c: Math.random() < 0.5 ? '#ffb347' : '#ff7a2f', s: rand(2, 4) });
}
function burst(x, y, kind) {
  const c = kind === 'titanium' ? '#c9d4e6' : kind === 'helium' ? '#7fd4ff' : '#d9a7ff';
  for (let i = 0; i < 14; i++) {
    const a = rng() * TAU, v = rand(30, 130);
    parts.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, life: 0.6, max: 0.6, c, s: rand(1.5, 3.5) });
  }
}
function updateParticles(dt) {
  for (let i = parts.length - 1; i >= 0; i--) {
    const p = parts[i];
    p.x += p.vx * dt; p.y += p.vy * dt; p.life -= dt;
    if (p.life <= 0) parts.splice(i, 1);
  }
  if (parts.length > 400) parts.splice(0, parts.length - 400);
}

// ---- render ----
function resize() {
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  canvas.width = Math.round(innerWidth * dpr);
  canvas.height = Math.round(innerHeight * dpr);
}
addEventListener('resize', resize); resize();

function roundRect(x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}
function panel(x, y, w, h, alpha = 0.82) {
  ctx.fillStyle = `rgba(8,14,30,${alpha})`;
  roundRect(x, y, w, h, 10); ctx.fill();
  ctx.strokeStyle = 'rgba(140,180,255,0.35)'; ctx.lineWidth = 1; ctx.stroke();
}
function bar(x, y, w, h, frac, c1, c2) {
  ctx.fillStyle = 'rgba(255,255,255,0.12)';
  roundRect(x, y, w, h, h / 2); ctx.fill();
  if (frac > 0) {
    const g = ctx.createLinearGradient(x, y, x + w, y);
    g.addColorStop(0, c1); g.addColorStop(1, c2);
    ctx.fillStyle = g;
    roundRect(x, y, Math.max(h, w * clamp(frac, 0, 1)), h, h / 2); ctx.fill();
  }
}
function drawBackground() {
  const g = ctx.createLinearGradient(0, 0, 0, VH);
  g.addColorStop(0, '#070b1d'); g.addColorStop(0.55, '#0a0f26'); g.addColorStop(1, '#120a24');
  ctx.fillStyle = g; ctx.fillRect(0, 0, VW, VH);
  // Nebula blobs (world-anchored, soft).
  const neb = [
    { x: 700, y: 300, r: 420, c: 'rgba(90,40,160,0.20)' },
    { x: 2600, y: 2100, r: 520, c: 'rgba(20,90,140,0.18)' },
    { x: 3400, y: 500, r: 380, c: 'rgba(160,50,80,0.15)' },
  ];
  for (const n of neb) {
    const sx = n.x - (G.cam.x - VW / 2), sy = n.y - (G.cam.y - VH / 2);
    const rg = ctx.createRadialGradient(sx, sy, 0, sx, sy, n.r);
    rg.addColorStop(0, n.c); rg.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = rg; ctx.fillRect(sx - n.r, sy - n.r, n.r * 2, n.r * 2);
  }
  // Parallax stars.
  const t = G.time;
  for (const st of stars) {
    const sx = (((st.x - G.cam.x * st.p) % (VW + 40)) + VW + 40) % (VW + 40) - 20;
    const sy = (((st.y - G.cam.y * st.p) % (VH + 40)) + VH + 40) % (VH + 40) - 20;
    const a = 0.45 + 0.4 * Math.sin(t * 1.5 + st.tw);
    ctx.globalAlpha = a;
    ctx.fillStyle = '#dfe8ff';
    ctx.fillRect(sx, sy, st.s, st.s);
  }
  ctx.globalAlpha = 1;
}
function drawStar() {
  const sx = STAR.x - (G.cam.x - VW / 2), sy = STAR.y - (G.cam.y - VH / 2);
  const pulse = 1 + 0.03 * Math.sin(G.time * 2);
  const rg = ctx.createRadialGradient(sx, sy, 0, sx, sy, 260 * pulse);
  rg.addColorStop(0, 'rgba(255,214,120,0.95)');
  rg.addColorStop(0.25, 'rgba(255,140,50,0.55)');
  rg.addColorStop(1, 'rgba(255,120,40,0)');
  ctx.fillStyle = rg;
  ctx.beginPath(); ctx.arc(sx, sy, 260 * pulse, 0, TAU); ctx.fill();
  ctx.fillStyle = '#ffd678';
  ctx.beginPath(); ctx.arc(sx, sy, 62, 0, TAU); ctx.fill();
  ctx.fillStyle = '#fff3c4';
  ctx.beginPath(); ctx.arc(sx, sy, 48, 0, TAU); ctx.fill();
  ctx.fillStyle = '#ffe9a8'; ctx.font = 'bold 13px system-ui, sans-serif'; ctx.textAlign = 'center';
  ctx.fillText('★ EMBER', sx, sy + 84);
}
function drawPlanet(p) {
  const pp = planetPos(p);
  const sx = pp.x - (G.cam.x - VW / 2), sy = pp.y - (G.cam.y - VH / 2);
  if (sx < -160 || sx > VW + 160 || sy < -160 || sy > VH + 160) return;
  const done = !!G.surveyed[p.id];
  // Orbit ring.
  ctx.strokeStyle = 'rgba(150,180,255,0.16)'; ctx.lineWidth = 1;
  ctx.beginPath(); ctx.ellipse(STAR.x - (G.cam.x - VW / 2), STAR.y - (G.cam.y - VH / 2), p.orbit, p.orbit * 0.72, 0, 0, TAU); ctx.stroke();
  // Glow.
  const rg = ctx.createRadialGradient(sx, sy, p.size * 0.4, sx, sy, p.size * 2.1);
  rg.addColorStop(0, p.colors[0] + '44'); rg.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = rg; ctx.beginPath(); ctx.arc(sx, sy, p.size * 2.1, 0, TAU); ctx.fill();
  // Body with bands / craters.
  const bg = ctx.createRadialGradient(sx - p.size * 0.3, sy - p.size * 0.35, p.size * 0.1, sx, sy, p.size);
  bg.addColorStop(0, p.colors[2]); bg.addColorStop(0.55, p.colors[0]); bg.addColorStop(1, p.colors[1]);
  ctx.fillStyle = bg; ctx.beginPath(); ctx.arc(sx, sy, p.size, 0, TAU); ctx.fill();
  ctx.save();
  ctx.beginPath(); ctx.arc(sx, sy, p.size, 0, TAU); ctx.clip();
  ctx.fillStyle = 'rgba(0,0,0,0.18)';
  for (let i = 0; i < 3; i++) ctx.fillRect(sx - p.size, sy - p.size + i * p.size * 0.7 + Math.sin(i * 2 + p.angle) * 4, p.size * 2, p.size * 0.16);
  ctx.fillStyle = 'rgba(255,255,255,0.25)';
  ctx.beginPath(); ctx.arc(sx - p.size * 0.35, sy - p.size * 0.3, p.size * 0.16, 0, TAU); ctx.fill();
  if (p.id === 'hollow') {
    ctx.strokeStyle = 'rgba(255,209,102,0.75)'; ctx.lineWidth = 5;
    ctx.beginPath(); ctx.ellipse(sx, sy, p.size * 1.7, p.size * 0.42, -0.35, 0, TAU); ctx.stroke();
  }
  if (p.id === 'cinder') {
    ctx.fillStyle = '#ffdd55';
    ctx.beginPath(); ctx.arc(sx + p.size * 0.3, sy + p.size * 0.2, 4, 0, TAU); ctx.fill();
    ctx.beginPath(); ctx.arc(sx - p.size * 0.1, sy + p.size * 0.45, 3, 0, TAU); ctx.fill();
  }
  ctx.restore();
  // Scan ring while scanning.
  if (G.scan && G.scan.planet === p) {
    const f = G.scan.t / G.scan.dur;
    ctx.strokeStyle = '#7fd4ff'; ctx.lineWidth = 3;
    ctx.beginPath(); ctx.arc(sx, sy, p.size + 16, -Math.PI / 2, -Math.PI / 2 + f * TAU); ctx.stroke();
    ctx.strokeStyle = 'rgba(127,212,255,0.35)';
    ctx.beginPath(); ctx.arc(sx, sy, p.size + 26 + Math.sin(G.time * 6) * 4, 0, TAU); ctx.stroke();
  }
  // Label.
  ctx.textAlign = 'center';
  ctx.font = 'bold 15px system-ui, sans-serif';
  ctx.fillStyle = '#ffffff';
  ctx.fillText(p.name, sx, sy + p.size + 20);
  ctx.font = '12px system-ui, sans-serif';
  ctx.fillStyle = 'rgba(220,230,255,0.75)';
  ctx.fillText(p.sub, sx, sy + p.size + 36);
  if (done) {
    ctx.font = 'bold 12px system-ui, sans-serif'; ctx.fillStyle = '#8dff9e';
    ctx.fillText('✓ SURVEYED', sx, sy + p.size + 52);
  } else if (G.mode === 'playing' && dist(G.ship.x, G.ship.y, pp.x, pp.y) - p.size < 150) {
    ctx.font = 'bold 12px system-ui, sans-serif'; ctx.fillStyle = '#7fd4ff';
    ctx.fillText('[E] SCAN', sx, sy + p.size + 52);
  }
}
function drawStation() {
  const sx = STATION.x - (G.cam.x - VW / 2), sy = STATION.y - (G.cam.y - VH / 2);
  if (sx < -120 || sx > VW + 120 || sy < -120 || sy > VH + 120) return;
  ctx.save(); ctx.translate(sx, sy);
  ctx.strokeStyle = '#9fc4ff'; ctx.lineWidth = 2;
  ctx.beginPath(); ctx.arc(0, 0, 26, 0, TAU); ctx.stroke();
  ctx.fillStyle = '#1d3a66'; ctx.beginPath(); ctx.arc(0, 0, 26, 0, TAU); ctx.fill();
  ctx.fillStyle = '#ffd166'; ctx.beginPath(); ctx.arc(0, 0, 8, 0, TAU); ctx.fill();
  ctx.strokeStyle = '#9fc4ff';
  ctx.beginPath(); ctx.moveTo(-40, 0); ctx.lineTo(-26, 0); ctx.moveTo(26, 0); ctx.lineTo(40, 0); ctx.stroke();
  ctx.fillStyle = '#7fb2e5'; ctx.fillRect(-46, -6, 8, 12); ctx.fillRect(38, -6, 8, 12);
  ctx.restore();
  ctx.textAlign = 'center'; ctx.font = 'bold 13px system-ui, sans-serif'; ctx.fillStyle = '#cfe0ff';
  ctx.fillText('WAYFARER STATION', sx, sy + 46);
  ctx.font = '11px system-ui, sans-serif'; ctx.fillStyle = 'rgba(207,224,255,0.7)';
  ctx.fillText('dock to refuel + repair', sx, sy + 62);
}
function drawRocks() {
  for (const r of rocks) {
    if (r.taken) continue;
    const sx = r.x - (G.cam.x - VW / 2), sy = r.y - (G.cam.y - VH / 2);
    if (sx < -40 || sx > VW + 40 || sy < -40 || sy > VH + 40) continue;
    ctx.save(); ctx.translate(sx, sy); ctx.rotate(r.rot);
    ctx.fillStyle = r.kind === 'titanium' ? '#8b98ad' : r.kind === 'helium' ? '#5aa7d6' : '#a678e8';
    ctx.beginPath();
    ctx.moveTo(-r.s, -r.s * 0.6); ctx.lineTo(0, -r.s); ctx.lineTo(r.s, -r.s * 0.4);
    ctx.lineTo(r.s * 0.7, r.s * 0.7); ctx.lineTo(-r.s * 0.5, r.s * 0.8); ctx.closePath(); ctx.fill();
    ctx.fillStyle = 'rgba(255,255,255,0.35)';
    ctx.beginPath(); ctx.arc(-r.s * 0.2, -r.s * 0.25, r.s * 0.22, 0, TAU); ctx.fill();
    ctx.restore();
  }
}
function drawAnomalies() {
  for (const a of ANOMALIES) {
    if (a.found) continue;
    const sx = a.x - (G.cam.x - VW / 2), sy = a.y - (G.cam.y - VH / 2);
    if (sx < -40 || sx > VW + 40 || sy < -40 || sy > VH + 40) continue;
    const pulse = 10 + Math.sin(G.time * 4) * 3;
    ctx.strokeStyle = '#d9a7ff'; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.arc(sx, sy, pulse + 8, 0, TAU); ctx.stroke();
    ctx.fillStyle = '#d9a7ff'; ctx.font = 'bold 16px system-ui, sans-serif'; ctx.textAlign = 'center';
    ctx.fillText('?', sx, sy + 6);
    ctx.font = '11px system-ui, sans-serif'; ctx.fillText('SIGNAL', sx, sy + 26);
  }
}
function drawShip() {
  const s = G.ship;
  const sx = s.x - (G.cam.x - VW / 2), sy = s.y - (G.cam.y - VH / 2);
  ctx.save(); ctx.translate(sx, sy); ctx.rotate(s.angle + Math.PI / 2);
  if (s.thrust) {
    const fl = 14 + Math.random() * 10;
    const fg = ctx.createLinearGradient(0, 10, 0, 10 + fl);
    fg.addColorStop(0, '#fff3c4'); fg.addColorStop(0.5, '#ffb347'); fg.addColorStop(1, 'rgba(255,122,47,0)');
    ctx.fillStyle = fg;
    ctx.beginPath(); ctx.moveTo(-5, 10); ctx.lineTo(0, 10 + fl); ctx.lineTo(5, 10); ctx.closePath(); ctx.fill();
  }
  ctx.fillStyle = '#e8eefc';
  ctx.beginPath(); ctx.moveTo(0, -18); ctx.lineTo(12, 12); ctx.lineTo(5, 8); ctx.lineTo(0, 12); ctx.lineTo(-5, 8); ctx.lineTo(-12, 12); ctx.closePath(); ctx.fill();
  ctx.fillStyle = '#2f8fff';
  ctx.beginPath(); ctx.arc(0, -4, 4.5, 0, TAU); ctx.fill();
  ctx.fillStyle = '#ff5a5a'; ctx.fillRect(-12, 8, 4, 3); ctx.fillRect(8, 8, 4, 3);
  ctx.restore();
  // Nav beacon.
  if (G.nav) {
    const nx = G.nav.x - (G.cam.x - VW / 2), ny = G.nav.y - (G.cam.y - VH / 2);
    ctx.strokeStyle = '#7fd4ff'; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.arc(nx, ny, 12 + Math.sin(G.time * 5) * 2, 0, TAU); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(nx - 18, ny); ctx.lineTo(nx - 6, ny); ctx.moveTo(nx + 6, ny); ctx.lineTo(nx + 18, ny);
    ctx.moveTo(nx, ny - 18); ctx.lineTo(nx, ny - 6); ctx.moveTo(nx, ny + 6); ctx.lineTo(nx, ny + 18); ctx.stroke();
  }
  // Particles.
  for (const p of parts) {
    const px = p.x - (G.cam.x - VW / 2), py = p.y - (G.cam.y - VH / 2);
    ctx.globalAlpha = Math.max(0, p.life / p.max);
    ctx.fillStyle = p.c;
    ctx.beginPath(); ctx.arc(px, py, p.s, 0, TAU); ctx.fill();
  }
  ctx.globalAlpha = 1;
}

// ---- HUD ----
const RES_META = [
  { k: 'helium', label: 'HELIUM-3', c: '#7fd4ff' },
  { k: 'titanium', label: 'TITANIUM', c: '#c9d4e6' },
  { k: 'xenocrystal', label: 'XENOCRYSTAL', c: '#d9a7ff' },
  { k: 'salvage', label: 'SALVAGE', c: '#ffb347' },
];
function drawHUD() {
  // Top-left: resources.
  panel(14, 12, 300, 132);
  ctx.textAlign = 'left'; ctx.font = 'bold 12px system-ui, sans-serif'; ctx.fillStyle = '#8fb4ff';
  ctx.fillText('CARGO — SV KESTREL', 26, 32);
  let y = 54;
  for (const r of RES_META) {
    ctx.fillStyle = r.c; ctx.beginPath(); ctx.arc(32, y - 4, 5, 0, TAU); ctx.fill();
    ctx.font = '13px system-ui, sans-serif'; ctx.fillStyle = 'rgba(230,238,255,0.85)';
    ctx.fillText(r.label, 44, y);
    ctx.font = 'bold 16px system-ui, sans-serif'; ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'right'; ctx.fillText(String(G.res[r.k]), 300, y);
    ctx.textAlign = 'left'; y += 22;
  }
  // Fuel + hull under cargo.
  panel(14, 152, 300, 74);
  ctx.font = 'bold 12px system-ui, sans-serif'; ctx.fillStyle = '#8fb4ff';
  ctx.fillText('FUEL', 26, 174);
  bar(80, 164, 210, 10, G.fuel / 100, '#ffb347', '#ff7a2f');
  ctx.font = 'bold 13px system-ui, sans-serif'; ctx.fillStyle = '#fff'; ctx.textAlign = 'right';
  ctx.fillText(Math.round(G.fuel) + '%', 302, 174);
  ctx.textAlign = 'left'; ctx.fillStyle = '#8fb4ff';
  ctx.fillText('HULL', 26, 204);
  bar(80, 194, 210, 10, G.hull / 100, '#8dff9e', '#2fae5a');
  ctx.font = 'bold 13px system-ui, sans-serif'; ctx.fillStyle = '#fff'; ctx.textAlign = 'right';
  ctx.fillText(Math.round(G.hull) + '%', 302, 204);
  ctx.textAlign = 'left';

  // Rescue manifest under fuel + hull.
  panel(14, 234, 300, 74);
  ctx.font = 'bold 12px system-ui, sans-serif'; ctx.fillStyle = '#ff9ecf';
  ctx.fillText('🛰 RESCUE — DERELICT CREWS', 26, 256);
  ctx.font = '12.5px system-ui, sans-serif'; ctx.fillStyle = 'rgba(230,238,255,0.85)';
  ctx.fillText(`Crew aboard ${G.crew}  ·  Derelicts rescued ${derelicts.rescuedCount()}/${derelicts.totalCount()}`, 26, 276);
  const nd = derelicts.nearestDistress();
  ctx.fillStyle = 'rgba(220,230,255,0.7)';
  ctx.fillText(nd ? `Nearest SOS: ${nd.d.name} — ${nd.dist}m out` : 'All derelicts safe — the Reach is clear', 26, 296);

  // Bottom-right: target readout for the nearest derelict, when one is close.
  const tg = derelicts.nearestWithin(300);
  if (tg && G.mode === 'playing') {
    panel(VW - 314, VH - 128, 300, 114);
    ctx.font = 'bold 12px system-ui, sans-serif'; ctx.fillStyle = '#ff9ecf';
    ctx.fillText(`◉ TARGET — ${tg.d.name}`, VW - 302, VH - 106);
    ctx.font = '12.5px system-ui, sans-serif'; ctx.fillStyle = 'rgba(230,238,255,0.85)';
    ctx.fillText(`${tg.d.kind} · ${tg.d.survivors} souls aboard · +${tg.d.salvage} salvage`, VW - 302, VH - 86);
    if (tg.d.hazard === 'reactor') {
      ctx.fillStyle = '#ff9a5a';
      ctx.fillText('⚠ REACTOR LEAK — hull damage inside 150m', VW - 302, VH - 66);
    } else if (tg.d.hazard === 'dark') {
      ctx.fillStyle = 'rgba(220,230,255,0.7)';
      ctx.fillText('Weak signal — beacon fades at range', VW - 302, VH - 66);
    } else {
      ctx.fillStyle = 'rgba(220,230,255,0.7)';
      ctx.fillText('Beacon strong — hold a steady approach', VW - 302, VH - 66);
    }
    ctx.font = 'bold 12.5px system-ui, sans-serif';
    ctx.fillStyle = tg.dist <= 120 ? '#7fd4ff' : 'rgba(230,238,255,0.85)';
    ctx.fillText(tg.dist <= 120 ? '[F] DOCK + RESCUE' : `Distance ${tg.dist}m — fly closer to dock`, VW - 302, VH - 46);
  }

  // Top-right: minimap.
  const mw = 190, mh = 132, mx = VW - mw - 14, my = 12;
  panel(mx, my, mw, mh);
  ctx.font = 'bold 11px system-ui, sans-serif'; ctx.fillStyle = '#8fb4ff';
  ctx.fillText('STAR CHART — EMBER REACH', mx + 10, my + 16);
  const sc = (v, max, size) => 10 + (v / max) * (size - 20);
  ctx.fillStyle = '#ffd678'; ctx.beginPath(); ctx.arc(mx + sc(STAR.x, WORLD_W, mw), my + 22 + sc(STAR.y, WORLD_H, mh - 22) - 10, 4, 0, TAU); ctx.fill();
  for (const p of PLANETS) {
    const pp = planetPos(p);
    ctx.fillStyle = p.colors[0];
    ctx.beginPath(); ctx.arc(mx + sc(pp.x, WORLD_W, mw), my + 22 + sc(pp.y, WORLD_H, mh - 22) - 10, G.surveyed[p.id] ? 4 : 3, 0, TAU); ctx.fill();
    if (G.surveyed[p.id]) { ctx.strokeStyle = '#8dff9e'; ctx.beginPath(); ctx.arc(mx + sc(pp.x, WORLD_W, mw), my + 22 + sc(pp.y, WORLD_H, mh - 22) - 10, 6, 0, TAU); ctx.stroke(); }
  }
  ctx.fillStyle = '#9fc4ff'; ctx.fillRect(mx + sc(STATION.x, WORLD_W, mw) - 2, my + 22 + sc(STATION.y, WORLD_H, mh - 22) - 12, 4, 4);
  // Derelicts: magenta diamonds while broadcasting SOS, green once rescued.
  for (const d of derelicts.list) {
    const dx = mx + sc(d.x, WORLD_W, mw), dy = my + 22 + sc(d.y, WORLD_H, mh - 22) - 10;
    if (d.state === 'done') {
      ctx.fillStyle = '#8dff9e'; ctx.fillRect(dx - 2, dy - 2, 4, 4);
    } else {
      ctx.fillStyle = '#ff5ad0';
      ctx.beginPath(); ctx.moveTo(dx, dy - 4); ctx.lineTo(dx + 4, dy); ctx.lineTo(dx, dy + 4); ctx.lineTo(dx - 4, dy); ctx.closePath(); ctx.fill();
    }
  }
  ctx.fillStyle = '#ffffff';
  ctx.beginPath(); ctx.arc(mx + sc(G.ship.x, WORLD_W, mw), my + 22 + sc(G.ship.y, WORLD_H, mh - 22) - 10, 3, 0, TAU); ctx.fill();
  ctx.strokeStyle = 'rgba(255,255,255,0.6)';
  ctx.strokeRect(mx + sc(G.cam.x - VW / 2, WORLD_W, mw), my + 22 + sc(G.cam.y - VH / 2, WORLD_H, mh - 22) - 10, VW / WORLD_W * (mw - 20), VH / WORLD_H * (mh - 22));

  // Right: discovery log.
  const lx = VW - 314, ly = 156, lw = 300, lh = 300;
  panel(lx, ly, lw, lh);
  ctx.font = 'bold 13px system-ui, sans-serif'; ctx.fillStyle = '#ffd166';
  ctx.fillText('📡 DISCOVERY LOG', lx + 12, ly + 22);
  ctx.font = '11px system-ui, sans-serif'; ctx.fillStyle = 'rgba(200,214,255,0.6)';
  ctx.fillText(`${G.log.length} entries  ·  ${fmtClock(G.mission)} mission time`, lx + 12, ly + 38);
  ctx.font = '12.5px system-ui, sans-serif';
  let yy = ly + 58;
  const shown = G.log.slice(0, 7);
  if (!shown.length) {
    ctx.fillStyle = 'rgba(220,230,255,0.65)';
    ctx.fillText('No discoveries yet — fly to a', lx + 12, yy);
    ctx.fillText('planet and press E to scan it.', lx + 12, yy + 16);
  }
  for (const e of shown) {
    ctx.fillStyle = e.kind === 'find' ? '#8dff9e' : e.kind === 'bad' ? '#ff9a9a' : '#dfe8ff';
    const words = wrap(e.msg, 34);
    ctx.fillText(`[${e.t}]`, lx + 12, yy);
    let wy = yy;
    for (const w of words.slice(0, 3)) { ctx.fillText(w, lx + 58, wy); wy += 15; }
    yy = wy + 8;
    if (yy > ly + lh - 12) break;
  }

  // Bottom-left: objectives.
  panel(14, VH - 128, 300, 114);
  ctx.font = 'bold 12px system-ui, sans-serif'; ctx.fillStyle = '#8fb4ff';
  ctx.fillText(`OBJECTIVE — SURVEY ${surveyedCount()}/5 PLANETS`, 26, VH - 106);
  ctx.font = '12.5px system-ui, sans-serif';
  let oy = VH - 86;
  for (const p of PLANETS) {
    ctx.fillStyle = G.surveyed[p.id] ? '#8dff9e' : 'rgba(230,238,255,0.85)';
    ctx.fillText(`${G.surveyed[p.id] ? '✓' : '○'} ${p.name}`, 26, oy);
    oy += 15;
    if (oy > VH - 18) break;
  }
  // Bottom-center: hints / toast / flare warning.
  ctx.textAlign = 'center';
  if (G.flare.warn > 0) {
    ctx.font = 'bold 15px system-ui, sans-serif'; ctx.fillStyle = '#ff9a5a';
    ctx.fillText(`⚠ SOLAR FLARE IN ${Math.ceil(G.flare.warn)}s — KEEP CLEAR OF EMBER ⚠`, VW / 2, VH - 132);
  } else if (G.flare.active > 0) {
    ctx.font = 'bold 15px system-ui, sans-serif'; ctx.fillStyle = '#ff6a5a';
    ctx.fillText('☀ SOLAR FLARE ACTIVE — HULL TAKING DAMAGE', VW / 2, VH - 132);
  } else if (G.messageT > 0) {
    ctx.font = 'bold 14px system-ui, sans-serif'; ctx.fillStyle = '#ffe9a8';
    ctx.fillText(G.message, VW / 2, VH - 132);
  } else if (G.mode === 'playing') {
    ctx.font = '12.5px system-ui, sans-serif'; ctx.fillStyle = 'rgba(220,230,255,0.7)';
    ctx.fillText('WASD / arrows thrust · click to set nav beacon · E scan · F rescue · Space brake · P pause · M sound', VW / 2, VH - 132);
  }
  ctx.textAlign = 'left';
  // Scan progress bar.
  if (G.scan) {
    const p = G.scan.planet, pp = planetPos(p);
    const sx = pp.x - (G.cam.x - VW / 2), sy = pp.y - (G.cam.y - VH / 2);
    panel(sx - 110, sy - p.size - 58, 220, 30, 0.9);
    ctx.font = 'bold 12px system-ui, sans-serif'; ctx.fillStyle = '#7fd4ff';
    ctx.fillText(`SCANNING ${p.name}…`, sx - 98, sy - p.size - 38);
    bar(sx - 98, sy - p.size - 34, 196, 8, G.scan.t / G.scan.dur, '#7fd4ff', '#2f8fff');
  }
  // Rescue progress bar, same treatment as the scan bar.
  const rs = derelicts.activeRescue();
  if (rs) {
    const sx = rs.d.x - (G.cam.x - VW / 2), sy = rs.d.y - (G.cam.y - VH / 2);
    panel(sx - 110, sy - 78, 220, 30, 0.9);
    ctx.font = 'bold 12px system-ui, sans-serif'; ctx.fillStyle = '#ff9ecf';
    ctx.fillText(`RESCUING ${rs.d.name}…`, sx - 98, sy - 58);
    bar(sx - 98, sy - 54, 196, 8, rs.frac, '#ff9ecf', '#b84dff');
  }
}
function wrap(text, n) {
  const words = text.split(' '), lines = [];
  let cur = '';
  for (const w of words) {
    if ((cur + ' ' + w).trim().length > n && cur) { lines.push(cur.trim()); cur = w; }
    else cur += ' ' + w;
  }
  if (cur.trim()) lines.push(cur.trim());
  return lines;
}

// ---- overlays ----
function overlay(title, lines, accent, cta) {
  ctx.fillStyle = 'rgba(4,7,16,0.72)'; ctx.fillRect(0, 0, VW, VH);
  panel(VW / 2 - 330, VH / 2 - 190, 660, 380, 0.94);
  ctx.textAlign = 'center';
  ctx.font = 'bold 40px system-ui, sans-serif'; ctx.fillStyle = accent;
  ctx.fillText(title, VW / 2, VH / 2 - 128);
  ctx.font = '15px system-ui, sans-serif'; ctx.fillStyle = '#dfe8ff';
  let y = VH / 2 - 88;
  for (const l of lines) { ctx.fillText(l, VW / 2, y); y += 26; }
  ctx.font = 'bold 16px system-ui, sans-serif'; ctx.fillStyle = '#ffd166';
  ctx.fillText(cta, VW / 2, VH / 2 + 148);
  ctx.textAlign = 'left';
}
function drawTitle() {
  // Slow cinematic pan behind the title.
  const t = G.time * 0.05;
  G.cam.x = 2100 + Math.cos(t) * 500;
  G.cam.y = 1500 + Math.sin(t * 0.7) * 320;
  drawBackground(); drawStar();
  for (const p of PLANETS) drawPlanet(p);
  drawStation(); drawRocks(); drawAnomalies(); derelicts.draw();
  ctx.fillStyle = 'rgba(4,7,16,0.62)'; ctx.fillRect(0, 0, VW, VH);
  ctx.textAlign = 'center';
  ctx.font = 'bold 64px system-ui, sans-serif';
  const tg = ctx.createLinearGradient(VW / 2 - 320, 0, VW / 2 + 320, 0);
  tg.addColorStop(0, '#7fd4ff'); tg.addColorStop(0.5, '#ffffff'); tg.addColorStop(1, '#ffd166');
  ctx.fillStyle = tg;
  ctx.fillText('STARLIGHT SURVEY', VW / 2, 210);
  ctx.font = 'bold 22px system-ui, sans-serif'; ctx.fillStyle = '#ffd166';
  ctx.fillText('— THE EMBER REACH —', VW / 2, 250);
  ctx.font = '16px system-ui, sans-serif'; ctx.fillStyle = '#dfe8ff';
  ctx.fillText('Pilot the survey ship SV Kestrel. Scan all five planets, mine the belt,', VW / 2, 300);
  ctx.fillText('mind your fuel and hull — and fill the discovery log.', VW / 2, 326);
  ctx.fillText('Answer SOS calls from derelict ships — press F to dock and rescue their crews.', VW / 2, 352);
  ctx.font = 'bold 18px system-ui, sans-serif'; ctx.fillStyle = '#8dff9e';
  ctx.fillText('▶  CLICK OR PRESS ENTER TO LAUNCH', VW / 2, 400);
  ctx.font = '14px system-ui, sans-serif'; ctx.fillStyle = 'rgba(220,230,255,0.8)';
  ctx.fillText('WASD / arrows — thrust      Click — set nav beacon      E — scan planet      F — rescue derelict', VW / 2, 470);
  ctx.fillText('Space — brake      P — pause      M — sound      R — restart', VW / 2, 494);
  ctx.font = '13px system-ui, sans-serif'; ctx.fillStyle = 'rgba(200,214,255,0.55)';
  ctx.fillText('An original game — art, names and sounds made for this competition.', VW / 2, 560);
  ctx.textAlign = 'left';
}
function drawEnd() {
  drawBackground(); drawStar();
  for (const p of PLANETS) drawPlanet(p);
  drawStation(); drawRocks(); derelicts.draw();
  drawHUD();
  if (G.mode === 'complete') {
    overlay('SURVEY COMPLETE', [
      'All five planets of the Ember Reach are charted.',
      `Mission time ${fmtClock(G.mission)}  ·  Rocks mined ${G.mined}  ·  Anomalies found ${G.anomaliesFound}/3`,
      `Cargo: ${G.res.helium} Helium-3  ·  ${G.res.titanium} Titanium  ·  ${G.res.xenocrystal} Xenocrystal  ·  ${G.res.salvage} Salvage`,
      `Derelicts rescued ${derelicts.rescuedCount()}/4  ·  Crew aboard ${G.crew}`,
      `Final score: ${G.score}`,
      'The Kestrel turns for home — the Reach is mapped, and it is yours.',
    ], '#8dff9e', 'PRESS ENTER TO FLY AGAIN');
  } else if (G.mode === 'wrecked') {
    overlay('SHIP LOST', [
      'The hull gave out among the stars of the Ember Reach.',
      `Planets surveyed: ${surveyedCount()}/5  ·  Score: ${G.score}`,
      'The survey data survived in the black box. The next crew flies on.',
    ], '#ff7a6a', 'PRESS ENTER TO TRY AGAIN');
  } else if (G.mode === 'stranded') {
    overlay('ADRIFT', [
      'Out of fuel, far from the station and the star.',
      `Planets surveyed: ${surveyedCount()}/5  ·  Score: ${G.score}`,
      'A rescue beacon is lit. Next time, watch the fuel gauge.',
    ], '#ffb347', 'PRESS ENTER TO TRY AGAIN');
  }
}

// ---- main loop ----
function render() {
  ctx.setTransform(canvas.width / VW, 0, 0, canvas.height / VH, 0, 0);
  const shx = G.shake ? (Math.random() - 0.5) * G.shake : 0;
  const shy = G.shake ? (Math.random() - 0.5) * G.shake : 0;
  ctx.translate(shx, shy);
  if (G.mode === 'title') { drawTitle(); return; }
  if (G.mode === 'complete' || G.mode === 'wrecked' || G.mode === 'stranded') { drawEnd(); return; }
  drawBackground(); drawStar();
  for (const p of PLANETS) drawPlanet(p);
  drawStation(); drawRocks(); drawAnomalies(); derelicts.draw(); drawShip(); drawHUD();
  if (G.mode === 'paused') {
    ctx.fillStyle = 'rgba(4,7,16,0.6)'; ctx.fillRect(0, 0, VW, VH);
    ctx.textAlign = 'center'; ctx.font = 'bold 44px system-ui, sans-serif'; ctx.fillStyle = '#fff';
    ctx.fillText('PAUSED', VW / 2, VH / 2 - 10);
    ctx.font = '16px system-ui, sans-serif'; ctx.fillStyle = '#dfe8ff';
    ctx.fillText('Press P to resume', VW / 2, VH / 2 + 30);
    ctx.textAlign = 'left';
  }
}
let last = performance.now();
function frame(now) {
  const dt = Math.min(0.05, (now - last) / 1000); last = now;
  if (G.mode !== 'paused') update(dt);
  render();
  requestAnimationFrame(frame);
}

// ---- deterministic screenshot setups (real game state, real rendering) ----
function applyShot() {
  if (SHOT === 'start') { G.mode = 'title'; G.time = 30; return; }
  if (!['play', 'scan', 'complete'].includes(SHOT)) return; // plain load: title screen
  startGame();
  if (SHOT === 'play') {
    // Mid-mission: ship beside Verdant, cargo and log already filling up.
    const vp = planetPos(PLANETS[1]);
    G.ship.x = vp.x - 190; G.ship.y = vp.y + 60; G.ship.vx = 12; G.ship.vy = -6;
    G.cam.x = G.ship.x; G.cam.y = G.ship.y;
    G.res = { helium: 42, titanium: 18, xenocrystal: 6, salvage: 14 };
    G.fuel = 78; G.hull = 92; G.mission = 274; G.score = 132; G.mined = 3;
    G.crew = 6;
    log('SURVEYED CINDER — Rivers of molten basalt — titanium veins run under the crust. (+24 Titanium)', 'find');
    log('Mined 3 rocks — cargo holds +5 Titanium.', 'info');
    log('ANOMALY FOUND — a derelict probe beacon, still broadcasting. +8 Xenocrystal.', 'find');
    log('WARNING: solar flare building on Ember — keep your distance.', 'bad');
    log('RESCUED RV QUIET LIGHT — 6 survivors aboard, +14 Salvage.', 'find');
    G.nav = { x: vp.x, y: vp.y };
    // Stage the rescue system for the shot: one SOS wreck beside Verdant,
    // one already rescued so the manifest reads crew 6 / derelicts 1/4.
    derelicts.placeNear(0, vp.x + 130, vp.y - 150);
    derelicts.markFound(0);
    derelicts.markDone(1);
  } else if (SHOT === 'scan') {
    const cp = planetPos(PLANETS[0]);
    G.ship.x = cp.x - 120; G.ship.y = cp.y + 40;
    G.cam.x = G.ship.x; G.cam.y = G.ship.y;
    G.res = { helium: 18, titanium: 9, xenocrystal: 0 };
    G.fuel = 86; G.hull = 97; G.mission = 96; G.score = 41;
    log('Scanning CINDER…', 'info');
    log('Launch from Wayfarer Station — survey all 5 planets of the Ember Reach.', 'info');
    G.scan = { planet: PLANETS[0], t: 0, dur: 2.5 };
  } else if (SHOT === 'complete') {
    for (const p of PLANETS) G.surveyed[p.id] = true;
    const hp = planetPos(PLANETS[4]);
    G.ship.x = hp.x + 170; G.ship.y = hp.y + 70;
    G.cam.x = G.ship.x; G.cam.y = G.ship.y;
    G.res = { helium: 96, titanium: 74, xenocrystal: 38, salvage: 34 };
    G.fuel = 64; G.hull = 88; G.mission = 842; G.score = 486; G.mined = 11; G.anomaliesFound = 2;
    G.crew = 17;
    log('ALL 5 PLANETS SURVEYED — the Ember Reach chart is complete!', 'find');
    log('SURVEYED HOLLOW — A gas giant with a hollow ring — shepherd moons herd the debris. (+28 Titanium)', 'find');
    log('SURVEYED FROSTFALL — Glaciers hide crystal caverns — and something warm beneath the ice. (+10 Xenocrystal)', 'find');
    log('ANOMALY FOUND — a derelict probe beacon, still broadcasting. +8 Xenocrystal.', 'find');
    log('RESCUED MS DEEP PICK — 8 survivors aboard, +8 Salvage.', 'find');
    derelicts.markDone(0); derelicts.markDone(1); derelicts.markDone(2);
    G.mode = 'complete';
  }
}
applyShot();
requestAnimationFrame(frame);

// Test / screenshot hook.
window.__survey = {
  get state() {
    return { mode: G.mode, fuel: Math.round(G.fuel), hull: Math.round(G.hull),
      res: { ...G.res }, surveyed: surveyedCount(), log: G.log.length,
      crew: G.crew, derelicts: derelicts.rescuedCount() + '/' + derelicts.totalCount(),
      ship: { x: Math.round(G.ship.x), y: Math.round(G.ship.y) } };
  },
  start: startGame,
  // Test-only warp (playtests use it to reach a derelict without flying).
  warp(x, y) { G.ship.x = x; G.ship.y = y; G.ship.vx = 0; G.ship.vy = 0; },
  derelicts,
};
