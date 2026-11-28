// Wave director, live arena events (Loot Drone, Overcharge Pylon, Swarm Surge), enemy AI, and bosses.

import { BOSSES, ENEMIES, WAVE_DURATION } from '../data/catalog.js';
import { angleDiff, clamp, distSq, normalize } from './math.js';
import { spawnSparkBurst } from './weapons.js';

function pickSpawnPosition(state, minDist = 440, maxDist = 720) {
  const p = state.player;
  for (let attempt = 0; attempt < 12; attempt++) {
    const a = state.rng.next() * Math.PI * 2;
    const d = state.rng.range(minDist, maxDist);
    const x = clamp(p.x + Math.cos(a) * d, 50, state.arenaWidth - 50);
    const y = clamp(p.y + Math.sin(a) * d, 50, state.arenaHeight - 50);
    if (distSq(p.x, p.y, x, y) >= (minDist * 0.72) ** 2) {
      return { x, y };
    }
  }
  return { x: clamp(p.x + 480, 60, state.arenaWidth - 60), y: clamp(p.y, 60, state.arenaHeight - 60) };
}

export function spawnEnemy(state, typeId, x = null, y = null, waveScaleOverride = null) {
  const def = ENEMIES[typeId];
  if (!def) return null;
  const pos = x !== null && y !== null
    ? {
        x: clamp(x, def.radius + 8, state.arenaWidth - def.radius - 8),
        y: clamp(y, def.radius + 8, state.arenaHeight - def.radius - 8),
      }
    : pickSpawnPosition(state);
  const waveMult = waveScaleOverride ?? (1 + (state.wave - 1) * 0.17);
  const hp = Math.round(def.hp * waveMult);

  const enemy = {
    id: ++state.nextId,
    type: typeId,
    isBoss: false,
    x: pos.x,
    y: pos.y,
    vx: 0,
    vy: 0,
    hp,
    maxHp: hp,
    speed: def.speed * (1 + Math.min(0.45, (state.wave - 1) * 0.025)),
    radius: def.radius,
    damage: Math.round(def.damage * (1 + (state.wave - 1) * 0.08)),
    xp: def.xp,
    score: def.score,
    color: def.color,
    facing: 0,
    aiState: 'chase',
    aiTimer: state.rng.range(0.8, 2.0),
    telegraph: null,
    flashTimer: 0,
    slowTimer: 0,
    orbitHitTimer: 0,
    shatter: false,
    dead: false,
    lifeTimer: typeId === 'loot_drone' ? 16 : 0,
  };
  state.enemies.push(enemy);
  return enemy;
}

export function spawnBoss(state, events) {
  const tier = Math.floor((state.wave - 1) / 5);
  const bossOrder = ['hexa_warden', 'prism_hydra', 'singularity'];
  const bossId = bossOrder[tier % bossOrder.length];
  const def = BOSSES[bossId];
  const endlessScale = 1 + Math.max(0, tier - 2) * 0.55;
  const pos = pickSpawnPosition(state, 520, 650);
  const hp = Math.round(def.hp * endlessScale);

  const boss = {
    id: ++state.nextId,
    type: bossId,
    bossId,
    name: def.name,
    subtitle: def.subtitle,
    isBoss: true,
    x: pos.x,
    y: pos.y,
    vx: 0,
    vy: 0,
    hp,
    maxHp: hp,
    speed: def.speed,
    radius: def.radius,
    damage: Math.round(def.damage * endlessScale),
    xp: def.xp,
    score: Math.round(def.score * endlessScale),
    color: def.color,
    facing: 0,
    aiState: 'stalk',
    aiTimer: 1.6,
    phase: 1,
    spinAngle: 0,
    telegraph: null,
    flashTimer: 0,
    slowTimer: 0,
    orbitHitTimer: 0,
    shatter: false,
    dead: false,
  };

  state.enemies.push(boss);
  state.activeBossId = boss.id;
  state.banner = { text: `BOSS: ${def.name}`, subtext: def.subtitle, color: def.color, timer: 3.4 };
  state.camera.shake = Math.max(state.camera.shake, 14);
  events.push({ type: 'boss_spawn' });
  return boss;
}

function pickWeightedEnemyType(state) {
  const pool = [];
  for (const def of Object.values(ENEMIES)) {
    if (def.minWave > state.wave) continue;
    let weight = 10;
    if (def.id === 'swarmer') weight = Math.max(18, 42 - state.wave * 2);
    else if (def.id === 'dasher') weight = 18;
    else if (def.id === 'sniper') weight = 15;
    else if (def.id === 'splitter') weight = 14;
    else if (def.id === 'shieldbearer') weight = 12;
    else if (def.id === 'gravity') weight = 10;
    pool.push({ id: def.id, weight });
  }
  let total = 0;
  for (const item of pool) total += item.weight;
  let r = state.rng.next() * total;
  for (const item of pool) {
    r -= item.weight;
    if (r <= 0) return item.id;
  }
  return 'swarmer';
}

function triggerMidWaveEvent(state, events) {
  const roll = state.rng.next();
  if (roll < 0.38) {
    // LOOT DRONE
    const drone = spawnEnemy(state, 'loot_drone');
    if (drone) {
      state.banner = {
        text: 'GOLDEN LOOT DRONE!',
        subtext: 'ELIMINATE FOR OVERCLOCK CHEST',
        color: '#ffe600',
        timer: 2.8,
      };
      events.push({ type: 'event_alert' });
    }
  } else if (roll < 0.72) {
    // OVERCHARGE PYLON
    const p = state.player;
    const angle = state.rng.next() * Math.PI * 2;
    const dist = state.rng.range(240, 380);
    state.pylon = {
      x: clamp(p.x + Math.cos(angle) * dist, 140, state.arenaWidth - 140),
      y: clamp(p.y + Math.sin(angle) * dist, 140, state.arenaHeight - 140),
      radius: 86,
      progress: 0,
      required: 3.0,
      life: 16,
    };
    state.banner = {
      text: 'OVERCHARGE PYLON ACTIVE',
      subtext: 'HOLD ZONE FOR EMP BLAST + OVERDRIVE',
      color: '#00f5ff',
      timer: 2.8,
    };
    events.push({ type: 'event_alert' });
  } else {
    // SWARM SURGE
    const burst = 8 + Math.min(12, state.wave * 2);
    for (let i = 0; i < burst; i++) {
      const e = spawnEnemy(state, 'swarmer');
      if (e) e.xp = Math.round(e.xp * 2);
    }
    state.banner = {
      text: 'SWARM SURGE!',
      subtext: 'DOUBLE XP VALUE',
      color: '#ff2e93',
      timer: 2.5,
    };
    events.push({ type: 'event_alert' });
  }
}

export function updateWaveDirector(state, dt, events) {
  const isBossWave = state.wave % 5 === 0;
  const bossAlive = state.activeBossId !== null && state.enemies.some((e) => e.id === state.activeBossId && !e.dead);

  if (isBossWave) {
    if (!state.bossSpawnedForWave) {
      state.bossSpawnedForWave = true;
      spawnBoss(state, events);
    } else if (!bossAlive) {
      // Boss defeated! Advance to next wave cleanly
      advanceWave(state, events);
      return;
    }
    // Light add spawns during boss fight
    state.spawnTimer -= dt;
    if (state.spawnTimer <= 0 && state.enemies.length < 18) {
      spawnEnemy(state, 'swarmer');
      state.spawnTimer = 2.6;
    }
    return;
  }

  state.waveTimer -= dt;
  if (!state.eventTriggeredForWave && state.wave >= 2 && state.waveTimer <= WAVE_DURATION * 0.55) {
    state.eventTriggeredForWave = true;
    triggerMidWaveEvent(state, events);
  }

  // Spawn pacing escalates smoothly per wave
  const maxActive = Math.min(72, 16 + state.wave * 5);
  const spawnInterval = Math.max(0.24, 1.05 - state.wave * 0.065);
  state.spawnTimer -= dt;
  if (state.spawnTimer <= 0 && state.enemies.length < maxActive) {
    const batch = state.wave >= 4 ? (state.rng.next() < 0.35 ? 2 : 1) : 1;
    for (let b = 0; b < batch; b++) {
      spawnEnemy(state, pickWeightedEnemyType(state));
    }
    state.spawnTimer = spawnInterval;
  }

  if (state.waveTimer <= 0) {
    advanceWave(state, events);
  }
}

export function advanceWave(state, events) {
  state.wave += 1;
  state.waveTimer = WAVE_DURATION;
  state.bossSpawnedForWave = false;
  state.eventTriggeredForWave = false;
  state.activeBossId = null;
  if (state.wave % 5 !== 0) {
    if (!state.banner || !state.banner.priority || state.banner.timer <= 0) {
      state.banner = { text: `WAVE ${state.wave}`, subtext: 'HOSTILES INTENSIFYING', color: '#00f5ff', timer: 2.0 };
    }
    events.push({ type: 'wave_clear' });
  }
}

function fireEnemyBullet(state, x, y, angle, speed, damage, color = '#ff2e93', radius = 6.5) {
  if (state.enemyBullets.length > 140) return;
  state.enemyBullets.push({
    id: ++state.nextId,
    x,
    y,
    vx: Math.cos(angle) * speed,
    vy: Math.sin(angle) * speed,
    radius,
    damage,
    color,
    life: 4.5,
    grazed: false,
  });
}

export function updateEnemies(state, rawDt, damagePlayer, triggerPerfectDodge, events) {
  const p = state.player;
  const enemyTimeScale = state.overdriveTimer > 0 ? 0.52 : 1.0;
  const dt = rawDt * enemyTimeScale;

  // Rebuild spatial hash
  state.enemyGrid.clear();
  for (let i = 0; i < state.enemies.length; i++) {
    if (!state.enemies[i].dead) state.enemyGrid.insert(state.enemies[i]);
  }

  for (let i = state.enemies.length - 1; i >= 0; i--) {
    const e = state.enemies[i];
    if (e.dead) {
      state.enemies.splice(i, 1);
      continue;
    }

    if (e.flashTimer > 0) e.flashTimer -= rawDt;
    if (e.orbitHitTimer > 0) e.orbitHitTimer -= rawDt;
    const chillMult = e.slowTimer > 0 ? (e.shatter ? 0.42 : 0.58) : 1.0;
    if (e.slowTimer > 0) e.slowTimer -= rawDt;

    const eDt = dt * chillMult;
    const toP = normalize(p.x - e.x, p.y - e.y);
    const angleToP = Math.atan2(p.y - e.y, p.x - e.x);

    if (e.isBoss) {
      updateBossAI(state, e, eDt, toP, angleToP, events);
    } else if (e.type === 'loot_drone') {
      e.lifeTimer -= rawDt;
      if (e.lifeTimer <= 0) {
        e.dead = true;
        spawnSparkBurst(state, e.x, e.y, '#ffe600', 10);
        state.enemies.splice(i, 1);
        continue;
      }
      // Flee perpendicular/away from player around arena
      const fleeAngle = angleToP + Math.PI + Math.sin(state.time * 2.4) * 0.7;
      e.vx = Math.cos(fleeAngle) * e.speed;
      e.vy = Math.sin(fleeAngle) * e.speed;
      e.facing = fleeAngle;
    } else if (e.type === 'dasher') {
      updateDasherAI(e, eDt, toP, angleToP);
    } else if (e.type === 'sniper') {
      updateSniperAI(state, e, eDt, toP, angleToP);
    } else if (e.type === 'shieldbearer') {
      // Turns slowly so player can dash behind shield arc!
      const turn = angleDiff(e.facing, angleToP);
      e.facing += clamp(turn, -1.65 * eDt, 1.65 * eDt);
      e.vx = Math.cos(e.facing) * e.speed;
      e.vy = Math.sin(e.facing) * e.speed;
    } else if (e.type === 'gravity') {
      e.facing += 2.2 * eDt;
      e.vx = toP.x * e.speed;
      e.vy = toP.y * e.speed;
      if (toP.len > 40 && toP.len < 250 && p.dashTimer <= 0) {
        p.x = clamp(p.x - toP.x * 78 * rawDt, p.radius + 12, state.arenaWidth - p.radius - 12);
        p.y = clamp(p.y - toP.y * 78 * rawDt, p.radius + 12, state.arenaHeight - p.radius - 12);
      }
    } else {
      // Swarmer, Splitter, Mini Splitter
      e.facing = angleToP;
      e.vx = toP.x * e.speed;
      e.vy = toP.y * e.speed;
    }

    // Soft separation from neighbors
    if (!e.isBoss && e.aiState !== 'dashing') {
      const neighbors = state.enemyGrid.query(e.x, e.y, e.radius * 2.1);
      for (let j = 0; j < neighbors.length; j++) {
        const other = neighbors[j];
        if (other === e || other.dead) continue;
        const dx = e.x - other.x;
        const dy = e.y - other.y;
        const d2 = dx * dx + dy * dy;
        const minD = e.radius + other.radius;
        if (d2 > 0.01 && d2 < minD * minD) {
          const d = Math.sqrt(d2);
          const push = ((minD - d) / minD) * 140;
          e.vx += (dx / d) * push;
          e.vy += (dy / d) * push;
        }
      }
    }

    e.x = clamp(e.x + e.vx * eDt, e.radius + 8, state.arenaWidth - e.radius - 8);
    e.y = clamp(e.y + e.vy * eDt, e.radius + 8, state.arenaHeight - e.radius - 8);

    // Player contact check + Perfect Dodge graze check for charging enemies
    const distToPlayer = Math.hypot(p.x - e.x, p.y - e.y);
    const contactR = p.radius + e.radius - 3;
    if (distToPlayer <= contactR) {
      if (p.dashTimer > 0) {
        if ((e.aiState === 'dashing' || e.isBoss) && !e.grazedThisDash) {
          e.grazedThisDash = true;
          triggerPerfectDodge(state, e.x, e.y, events);
        }
      } else if (e.damage > 0) {
        damagePlayer(state, e.damage, events);
      }
    } else if (p.dashTimer <= 0) {
      e.grazedThisDash = false;
    }
  }

  // Enemy bullets
  for (let i = state.enemyBullets.length - 1; i >= 0; i--) {
    const b = state.enemyBullets[i];
    b.x += b.vx * dt;
    b.y += b.vy * dt;
    b.life -= dt;

    if (b.life <= 0 || b.x < 0 || b.x > state.arenaWidth || b.y < 0 || b.y > state.arenaHeight) {
      state.enemyBullets.splice(i, 1);
      continue;
    }

    const d = Math.hypot(p.x - b.x, p.y - b.y);
    if (p.dashTimer > 0 && !b.grazed && d <= p.radius + b.radius + 26) {
      b.grazed = true;
      if ((p.dashBulletGrazes || 0) < 1) {
        p.dashBulletGrazes = (p.dashBulletGrazes || 0) + 1;
        triggerPerfectDodge(state, b.x, b.y, events);
      }
    } else if (p.dashTimer <= 0 && d <= p.radius + b.radius - 2) {
      damagePlayer(state, b.damage, events);
      state.enemyBullets.splice(i, 1);
    }
  }
  if (p.dashTimer <= 0) {
    p.dashBulletGrazes = 0;
  }
}

function updateDasherAI(e, dt, toP, angleToP) {
  e.aiTimer -= dt;
  if (e.aiState === 'chase') {
    e.facing = angleToP;
    e.vx = toP.x * e.speed;
    e.vy = toP.y * e.speed;
    e.telegraph = null;
    if (e.aiTimer <= 0 && toP.len < 360) {
      e.aiState = 'windup';
      e.aiTimer = 0.62;
      e.dashAngle = angleToP;
      e.vx = 0;
      e.vy = 0;
      e.telegraph = { angle: angleToP, length: 340 };
    }
  } else if (e.aiState === 'windup') {
    e.vx = 0;
    e.vy = 0;
    if (e.aiTimer <= 0) {
      e.aiState = 'dashing';
      e.aiTimer = 0.42;
      e.telegraph = null;
      e.vx = Math.cos(e.dashAngle) * 560;
      e.vy = Math.sin(e.dashAngle) * 560;
    }
  } else if (e.aiState === 'dashing') {
    if (e.aiTimer <= 0) {
      e.aiState = 'chase';
      e.aiTimer = 1.65;
    }
  }
}

function updateSniperAI(state, e, dt, toP, angleToP) {
  e.facing = angleToP;
  if (toP.len > 420) {
    e.vx = toP.x * e.speed;
    e.vy = toP.y * e.speed;
  } else if (toP.len < 270) {
    e.vx = -toP.x * e.speed * 0.85;
    e.vy = -toP.y * e.speed * 0.85;
  } else {
    e.vx = -toP.y * e.speed * 0.55;
    e.vy = toP.x * e.speed * 0.55;
  }

  e.aiTimer -= dt;
  if (e.aiTimer <= 0.45 && e.aiTimer > 0) {
    e.telegraph = { angle: angleToP, length: 440 };
  } else if (e.aiTimer <= 0) {
    e.telegraph = null;
    fireEnemyBullet(state, e.x, e.y, angleToP, 330, e.damage, '#f0abfc', 6.5);
    e.aiTimer = 2.3;
  }
}

function updateBossAI(state, boss, dt, toP, angleToP, events) {
  boss.spinAngle += 1.4 * dt;
  boss.facing = angleToP;

  if (boss.phase === 1 && boss.hp <= boss.maxHp * 0.5) {
    boss.phase = 2;
    state.banner = {
      text: `${boss.name} — PHASE 2!`,
      subtext: 'OVERCLOCKED ASSAULT',
      color: boss.color,
      timer: 2.6,
    };
    state.camera.shake = Math.max(state.camera.shake, 14);
    state.shockwaves.push({
      x: boss.x,
      y: boss.y,
      radius: boss.radius,
      maxRadius: 240,
      color: boss.color,
      life: 0.4,
      maxLife: 0.4,
      lineWidth: 6,
    });
    events.push({
      type: 'boss_phase',
      bossId: boss.bossId,
      name: boss.name,
      phase: 2,
      x: boss.x,
      y: boss.y,
    });
  }

  const enraged = boss.phase >= 2;
  const rate = enraged ? 1.35 : 1.0;

  boss.aiTimer -= dt * rate;
  if (boss.aiState === 'windup') {
    boss.vx = 0;
    boss.vy = 0;
    if (boss.aiTimer <= 0) {
      boss.aiState = 'dashing';
      boss.aiTimer = 0.55;
      boss.telegraph = null;
      const slamSpeed = enraged ? 580 : 520;
      boss.vx = Math.cos(boss.dashAngle) * slamSpeed;
      boss.vy = Math.sin(boss.dashAngle) * slamSpeed;
      state.camera.shake = Math.max(state.camera.shake, 10);
      events.push({ type: 'boss_attack' });
    }
    return;
  }
  if (boss.aiState === 'dashing') {
    if (boss.aiTimer <= 0) {
      boss.aiState = 'stalk';
      boss.aiTimer = 1.5;
    }
    return;
  }

  boss.vx = toP.x * boss.speed * (enraged ? 1.2 : 1.0);
  boss.vy = toP.y * boss.speed * (enraged ? 1.2 : 1.0);

  if (boss.aiTimer > 0) return;

  if (boss.type === 'hexa_warden') {
    const spokes = enraged ? 14 : 10;
    for (let k = 0; k < spokes; k++) {
      const a = boss.spinAngle + (k * Math.PI * 2) / spokes;
      fireEnemyBullet(state, boss.x, boss.y, a, 270, boss.damage, '#ff2e93', 7.5);
    }
    if (enraged) {
      for (let k = 0; k < 4; k++) {
        const a = angleToP + (k * Math.PI) / 2;
        fireEnemyBullet(state, boss.x, boss.y, a, 330, boss.damage, '#ffe600', 7);
      }
    }
    boss.aiTimer = 1.45;
  } else if (boss.type === 'prism_hydra') {
    // Aimed burst (5-way in phase 1, 7-way + ring in phase 2)
    const halfSpread = enraged ? 3 : 2;
    for (let k = -halfSpread; k <= halfSpread; k++) {
      fireEnemyBullet(state, boss.x, boss.y, angleToP + k * 0.18, 340, boss.damage, '#c084fc', 7);
    }
    if (enraged) {
      for (let k = 0; k < 6; k++) {
        const a = boss.spinAngle + (k * Math.PI * 2) / 6;
        fireEnemyBullet(state, boss.x, boss.y, a, 250, boss.damage, '#ff2e93', 6.5);
      }
      if (state.enemies.length < 14) {
        const sx = clamp(boss.x + 60, 22, state.arenaWidth - 22);
        const sy = clamp(boss.y, 22, state.arenaHeight - 22);
        spawnEnemy(state, 'swarmer', sx, sy);
      }
    }
    boss.aiTimer = 1.25;
  } else {
    // Singularity Core: spiral burst or telegraphed slam dash!
    if (state.rng.next() < (enraged ? 0.42 : 0.35)) {
      boss.aiState = 'windup';
      boss.aiTimer = enraged ? 0.48 : 0.62;
      boss.dashAngle = angleToP;
      boss.vx = 0;
      boss.vy = 0;
      boss.telegraph = { angle: angleToP, length: 340, kind: 'slam', width: boss.radius * 1.6 };
      return;
    } else {
      const arms = enraged ? 16 : 12;
      for (let k = 0; k < arms; k++) {
        const a = boss.spinAngle * 2 + (k * Math.PI * 2) / arms;
        fireEnemyBullet(state, boss.x, boss.y, a, 295, boss.damage, '#ffe600', 7.5);
      }
      if (enraged) {
        for (let k = 0; k < 8; k++) {
          const a = -boss.spinAngle * 2 + (k * Math.PI * 2) / 8;
          fireEnemyBullet(state, boss.x, boss.y, a, 345, boss.damage, '#ff9500', 6.5);
        }
      }
      boss.aiTimer = 1.1;
    }
  }
  events.push({ type: 'boss_attack' });
}
