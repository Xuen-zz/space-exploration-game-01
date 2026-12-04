// Derelict stations & distress beacons — rescue missions for Starlight Survey.
// Four crippled ships drift across the Ember Reach, broadcasting SOS on a
// looping beacon. Fly into a pulsing SOS ring, press F to dock, hold the
// rescue channel while the crew transfers, and bring survivors home: every
// rescue pays salvage parts, adds survivors to the crew manifest, and scores.
// One wreck leaks reactor radiation that eats your hull if you linger; one
// drifts dark with a weak beacon you only pick up up close. Rescue all four
// and the Reach pays a bonus. Pure Canvas 2D, zero network, zero dependencies.
'use strict';

export function createDerelictSystem(deps) {
  const { G, ctx, VW, VH, WORLD_W, WORLD_H, STAR, TAU, PLANETS, planetPos,
    STATION, log, toast, addRes, blip, burst, dist, rand, clamp } = deps;

  const DOCK_RANGE = 120;    // ship must be this close to start a rescue
  const HOLD_RANGE = 180;    // drift further and the rescue is interrupted
  const HEAR_RANGE = 380;    // distress call is logged when the ship gets this close
  const RESCUE_TIME = 4;     // seconds the docking channel takes
  const REACTOR_RANGE = 150; // radiation bite radius around a leaking wreck
  const REACTOR_DPS = 4;     // hull lost per second inside the leak
  const PING_RANGE = 520;    // SOS audio ping range once a beacon is heard

  // Four original wrecks, each with its own story and cargo of survivors.
  const KINDS = [
    { kind: 'freighter', name: 'MV LONGHAUL',
      blurb: 'a bulk freighter, holds split open, crew in suits',
      story: 'Her cargo master kept the manifest dry through three hull breaches.' },
    { kind: 'research', name: 'RV QUIET LIGHT',
      blurb: 'a research skiff, lab decks dark, crew sheltering in the core',
      story: 'Her crew sealed the lab decks by hand to save the survey samples.' },
    { kind: 'miner', name: 'MS DEEP PICK',
      blurb: 'a belt miner, drill arm snapped, crew rationing air',
      story: 'Her drill crew voted to stay with the ship rather than abandon it.' },
    { kind: 'colony', name: 'CV NEW HARBOR',
      blurb: 'a colony shuttle, lifeboat bays jammed, families aboard',
      story: 'Her captain kept the children calm by reading the star charts aloud.' },
  ];
  // One wreck per hazard flavour: a reactor leak, a dark drifter, two clean.
  const HAZARDS = ['reactor', 'none', 'dark', 'none'];
  // The beacon repeats while nobody answers — a new line in the log each time.
  const SOS_CALLS = [
    'Mayday, mayday — this is {name}, we are adrift and losing air.',
    '{name} calling any station — our reactor is cold and our beacon is all we have.',
    'This is {name} — crew alive, hull holding, please answer.',
  ];

  // ---- placement: seeded, spread across the Reach, clear of planets ----
  function pickSpot() {
    for (let t = 0; t < 14; t++) {
      const a = rand(0, TAU);
      const r = 760 + rand(0, 1150);
      const x = STAR.x + Math.cos(a) * r;
      const y = STAR.y + Math.sin(a) * r * 0.72;
      if (x < 140 || x > WORLD_W - 140 || y < 140 || y > WORLD_H - 140) continue;
      if (dist(x, y, STAR.x, STAR.y) < 340) continue;
      if (dist(x, y, STATION.x, STATION.y) < 330) continue;
      let clear = true;
      for (const p of PLANETS) {
        const pp = planetPos(p);
        if (dist(x, y, pp.x, pp.y) < 300 + p.size) { clear = false; break; }
      }
      if (clear) return { x, y };
    }
    return { x: 900 + rand(0, 2400), y: 700 + rand(0, 1600) };
  }

  const list = KINDS.map((k, i) => {
    const spot = pickSpot();
    return {
      id: 'derelict-' + (i + 1),
      name: k.name, kind: k.kind, blurb: k.blurb, story: k.story,
      x: spot.x, y: spot.y,
      rot: rand(0, TAU),
      // Wrecks drift slowly and tumble — they are not anchored to anything.
      vx: rand(-4, 4), vy: rand(-3, 3), spin: rand(-0.05, 0.05),
      survivors: 3 + Math.floor(rand(0, 7)),
      salvage: 8 + Math.floor(rand(0, 13)),
      hazard: HAZARDS[i],
      state: 'distress', // distress | rescuing | done
      found: false,
      rescueT: 0,
      warnT: 0,
      pingT: 0,
      callT: 18 + rand(0, 12),
      pulse: rand(0, TAU),
    };
  });

  // ---- small helpers ----
  function toScreen(x, y) {
    return { x: x - (G.cam.x - VW / 2), y: y - (G.cam.y - VH / 2) };
  }
  function rr(x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }
  function rescuedCount() {
    return list.filter(d => d.state === 'done').length;
  }
  function nearestDistress() {
    let best = null, bd = Infinity;
    for (const d of list) {
      if (d.state !== 'distress') continue;
      const dd = dist(G.ship.x, G.ship.y, d.x, d.y);
      if (dd < bd) { bd = dd; best = d; }
    }
    return best ? { d: best, dist: Math.round(bd) } : null;
  }
  function nearestInRange() {
    let best = null, bd = DOCK_RANGE;
    for (const d of list) {
      if (d.state !== 'distress') continue;
      const dd = dist(G.ship.x, G.ship.y, d.x, d.y);
      if (dd < bd) { bd = dd; best = d; }
    }
    return best;
  }
  function activeRescue() {
    const d = list.find(x => x.state === 'rescuing');
    return d ? { d, frac: clamp(d.rescueT / RESCUE_TIME, 0, 1) } : null;
  }
  // Derelict under a screen-space click, if any (for mouse rescue).
  function atScreen(sx, sy) {
    let best = null, bd = 48;
    for (const d of list) {
      const sp = toScreen(d.x, d.y);
      const dd = Math.hypot(sx - sp.x, sy - sp.y);
      if (dd < bd) { bd = dd; best = d; }
    }
    return best;
  }
  // Nearest not-yet-rescued derelict inside a range, for the HUD readout.
  function nearestWithin(range) {
    let best = null, bd = range;
    for (const d of list) {
      if (d.state === 'done') continue;
      const dd = dist(G.ship.x, G.ship.y, d.x, d.y);
      if (dd < bd) { bd = dd; best = d; }
    }
    return best ? { d: best, dist: Math.round(bd) } : null;
  }

  // ---- rescue flow ----
  function tryRescue(forced) {
    if (G.mode !== 'playing') return;
    if (activeRescue()) { toast('Rescue already in progress'); return; }
    const d = forced || nearestInRange();
    if (!d) { toast('No derelict in docking range — follow the SOS rings'); return; }
    if (d.state !== 'distress') { toast(d.name + ' is already safe'); return; }
    if (dist(G.ship.x, G.ship.y, d.x, d.y) > DOCK_RANGE) {
      toast(d.name + ' is out of docking range — fly closer');
      return;
    }
    d.state = 'rescuing'; d.rescueT = 0;
    log('Docking with ' + d.name + ' — rescue teams boarding…', 'info');
    toast('Rescuing ' + d.name + ' — hold position!');
    blip(660, 0.15, 'sine', 0.09);
  }
  function finishRescue(d) {
    d.state = 'done'; d.rescueT = 0;
    G.crew += d.survivors;
    addRes('salvage', d.salvage);
    G.score += d.survivors * 10 + d.salvage * 2;
    burst(d.x, d.y, 'xenocrystal');
    log('RESCUED ' + d.name + ' — ' + d.survivors + ' survivors aboard, +' + d.salvage + ' Salvage.', 'find');
    log(d.name + ': ' + d.story, 'info');
    toast(d.name + ' rescued! +' + d.survivors + ' crew, +' + d.salvage + ' salvage');
    blip(880, 0.2, 'sine', 0.1);
    setTimeout(() => blip(1174, 0.3, 'sine', 0.09), 140);
    if (rescuedCount() === list.length) {
      G.score += 100;
      log('ALL DERELICTS RESCUED — every soul in the Reach is safe. +100 bonus.', 'find');
    }
  }

  // ---- per-frame update (called only while playing) ----
  function update(dt) {
    const s = G.ship;
    for (let i = 0; i < list.length; i++) {
      const d = list[i];
      const dd = dist(s.x, s.y, d.x, d.y);
      // Wrecks drift and tumble slowly; a rescued wreck holds station.
      if (d.state !== 'done') {
        d.x += d.vx * dt; d.y += d.vy * dt; d.rot += d.spin * dt;
        if (d.x < 120 || d.x > WORLD_W - 120) d.vx *= -1;
        if (d.y < 120 || d.y > WORLD_H - 120) d.vy *= -1;
      }
      // Reactor leak: radiation bites the hull of any ship that lingers —
      // even mid-rescue. Only a secured (rescued) wreck stops leaking.
      if (d.hazard === 'reactor' && d.state !== 'done' && dd < REACTOR_RANGE) {
        G.hull = Math.max(0, G.hull - REACTOR_DPS * dt);
        G.shake = Math.max(G.shake, 3);
        d.warnT -= dt;
        if (d.warnT <= 0) {
          d.warnT = 6;
          log('Reactor leak on ' + d.name + ' — radiation is eating the hull!', 'bad');
        }
      }
      if (d.state === 'rescuing') {
        d.rescueT += dt;
        if (dd > HOLD_RANGE) {
          d.state = 'distress'; d.rescueT = 0;
          log('Rescue interrupted — drifted out of docking range of ' + d.name + '.', 'bad');
          toast('Rescue interrupted — hold position next time');
          blip(220, 0.25, 'sawtooth', 0.08);
        } else if (d.rescueT >= RESCUE_TIME) {
          finishRescue(d);
        }
        continue;
      }
      if (d.state !== 'distress') continue;
      // First contact: the distress call reaches the Kestrel.
      if (!d.found && dd < HEAR_RANGE) {
        d.found = true;
        log('DISTRESS SIGNAL — ' + d.name + ', ' + d.blurb + '. ' + d.survivors + ' souls aboard — fly in and press F to dock.', 'find');
        toast('Distress signal: ' + d.name);
        blip(990, 0.2, 'sine', 0.09);
        setTimeout(() => blip(740, 0.25, 'sine', 0.08), 160);
      }
      // A heard beacon pings softly while the ship is near, so the ear can
      // follow what the eye cannot yet see.
      if (d.found && dd < PING_RANGE) {
        d.pingT -= dt;
        if (d.pingT <= 0) {
          d.pingT = 5;
          blip(1180, 0.08, 'sine', 0.035);
        }
      }
      // A heard beacon repeats its call, so the log keeps the plea alive.
      if (d.found) {
        d.callT -= dt;
        if (d.callT <= 0) {
          d.callT = 25 + rand(0, 10);
          log('SOS repeat — ' + SOS_CALLS[i % SOS_CALLS.length].replace('{name}', d.name), 'info');
        }
      }
    }
  }

  // ---- drawing ----
  function draw() {
    for (const d of list) drawDerelict(d);
  }
  function drawDerelict(d) {
    const sp = toScreen(d.x, d.y);
    const sx = sp.x, sy = sp.y;
    if (sx < -180 || sx > VW + 180 || sy < -180 || sy > VH + 180) return;
    const done = d.state === 'done';
    const rescuing = d.state === 'rescuing';
    const inRange = G.mode === 'playing' && dist(G.ship.x, G.ship.y, d.x, d.y) < DOCK_RANGE;
    // A dark drifter hides its beacon until the ship is close: faint rings,
    // faint label, no SOS text — the player must hunt for it.
    const darkHidden = d.hazard === 'dark' && d.state === 'distress' && !d.found
      && dist(G.ship.x, G.ship.y, d.x, d.y) > 420;

    // Expanding SOS rings, two phases chasing each other.
    if (!done) {
      const vis = darkHidden ? 0.22 : 1;
      for (let k = 0; k < 2; k++) {
        const ph = (G.time * 34 + k * 70 + d.pulse * 40) % 140;
        ctx.globalAlpha = Math.max(0, 1 - ph / 140) * 0.55 * vis;
        ctx.strokeStyle = d.hazard === 'reactor' ? '#ff9a5a' : '#ff5ad0';
        ctx.lineWidth = 2;
        ctx.beginPath(); ctx.arc(sx, sy, 26 + ph, 0, TAU); ctx.stroke();
      }
      ctx.globalAlpha = 1;
    }

    // Broken hull: a tilted freighter body, snapped bow, cargo pods, antenna.
    ctx.save();
    ctx.translate(sx, sy);
    ctx.rotate(d.rot);
    ctx.fillStyle = done ? '#3d4a63' : '#5a6a86';
    rr(-34, -11, 68, 22, 8); ctx.fill();
    ctx.strokeStyle = done ? 'rgba(141,255,158,0.7)' : '#8fa4c8';
    ctx.lineWidth = 1.5;
    rr(-34, -11, 68, 22, 8); ctx.stroke();
    // Snapped bow — the break that killed her.
    ctx.fillStyle = '#2c3850';
    ctx.beginPath(); ctx.moveTo(34, -11); ctx.lineTo(48, 0); ctx.lineTo(34, 11); ctx.closePath(); ctx.fill();
    // Cargo pods, some torn loose.
    ctx.fillStyle = done ? '#33405a' : '#7a8cb0';
    ctx.fillRect(-24, -17, 12, 6);
    ctx.fillRect(-4, -17, 12, 6);
    ctx.fillRect(14, 12, 12, 6);
    // Antenna with the blinking distress beacon.
    ctx.strokeStyle = '#c9d4e6'; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(-10, -11); ctx.lineTo(-16, -30); ctx.stroke();
    if (!done) {
      const blink = 0.35 + 0.65 * Math.abs(Math.sin(G.time * 3 + d.pulse));
      ctx.globalAlpha = blink * (darkHidden ? 0.4 : 1);
      ctx.fillStyle = d.hazard === 'reactor' ? '#ff5a3c' : '#ff5ad0';
      ctx.beginPath(); ctx.arc(-16, -32, 4, 0, TAU); ctx.fill();
      ctx.globalAlpha = 1;
    }
    ctx.restore();

    // Crew-transfer shuttles: small lights streaming from wreck to ship
    // while the rescue channel runs.
    if (rescuing) {
      const shipSp = toScreen(G.ship.x, G.ship.y);
      for (let k = 0; k < 3; k++) {
        const f = (G.time * 0.5 + k / 3) % 1;
        const px = sx + (shipSp.x - sx) * f;
        const py = sy + (shipSp.y - sy) * f;
        ctx.fillStyle = '#8dff9e';
        ctx.beginPath(); ctx.arc(px, py, 3, 0, TAU); ctx.fill();
        ctx.strokeStyle = 'rgba(141,255,158,0.5)'; ctx.lineWidth = 1;
        ctx.beginPath(); ctx.arc(px, py, 6, 0, TAU); ctx.stroke();
      }
    }

    // Labels: name, status, and the rescue prompt when docked close.
    ctx.textAlign = 'center';
    ctx.font = 'bold 13px system-ui, sans-serif';
    ctx.fillStyle = done ? '#8dff9e' : (darkHidden ? 'rgba(255,215,242,0.4)' : '#ffd7f2');
    ctx.fillText(d.name, sx, sy + 52);
    ctx.font = '11px system-ui, sans-serif';
    if (done) {
      ctx.fillStyle = 'rgba(220,230,255,0.75)';
      ctx.fillText('✓ RESCUED — crew safe', sx, sy + 68);
    } else if (rescuing) {
      const pct = Math.round((d.rescueT / RESCUE_TIME) * 100);
      ctx.font = 'bold 12px system-ui, sans-serif';
      ctx.fillStyle = '#ff9ecf';
      ctx.fillText('RESCUING… ' + pct + '% — hold position', sx, sy + 68);
      ctx.strokeStyle = '#ff9ecf'; ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(sx, sy, 46, -Math.PI / 2, -Math.PI / 2 + (d.rescueT / RESCUE_TIME) * TAU);
      ctx.stroke();
    } else if (!darkHidden) {
      const bits = ['SOS · ' + d.survivors + ' SOULS ABOARD'];
      if (d.hazard === 'reactor') bits.push('⚠ REACTOR LEAK');
      if (d.hazard === 'dark') bits.push('WEAK SIGNAL');
      ctx.fillStyle = 'rgba(220,230,255,0.75)';
      ctx.fillText(bits.join('   '), sx, sy + 68);
      if (inRange) {
        ctx.font = 'bold 12px system-ui, sans-serif';
        ctx.fillStyle = '#7fd4ff';
        ctx.fillText('[F] RESCUE', sx, sy + 84);
      }
    }
    ctx.textAlign = 'left';
  }

  // ---- lifecycle / screenshot setups ----
  function reset() {
    for (const d of list) {
      d.state = 'distress'; d.found = false; d.rescueT = 0; d.warnT = 0; d.pingT = 0;
      d.callT = 18 + rand(0, 12);
    }
  }
  // Screenshot helpers: stage a derelict near a landmark, or mark it rescued.
  function placeNear(i, x, y) {
    const d = list[i];
    if (d) { d.x = x; d.y = y; }
  }
  function markFound(i) {
    const d = list[i];
    if (d) d.found = true;
  }
  function markDone(i) {
    const d = list[i];
    if (d) { d.state = 'done'; d.found = true; }
  }

  return {
    list, reset, update, draw, tryRescue, activeRescue, atScreen,
    rescuedCount, nearestDistress, nearestWithin,
    totalCount() { return list.length; },
    placeNear, markFound, markDone,
  };
}
