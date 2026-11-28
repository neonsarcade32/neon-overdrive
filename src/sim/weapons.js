// Weapon firing, evolutions, projectiles, beams, orbit blades, mortars, and cryo rings.

import { MAX_WEAPON_LEVEL, WEAPONS } from '../data/catalog.js';
import { clamp, distSq, normalize } from './math.js';

export function findNearestEnemy(state, x, y, maxRange = 9999, excludeSet = null) {
  let best = null;
  let bestD2 = maxRange * maxRange;
  for (let i = 0; i < state.enemies.length; i++) {
    const e = state.enemies[i];
    if (e.dead) continue;
    if (excludeSet && excludeSet.has(e.id)) continue;
    const d2 = distSq(x, y, e.x, e.y);
    if (d2 < bestD2) {
      bestD2 = d2;
      best = e;
    }
  }
  return best;
}

function getAimAngle(state, weaponRange) {
  const p = state.player;
  if (!state.autoAim || state.manualAimOverride) {
    return Math.atan2(state.aimWorld.y - p.y, state.aimWorld.x - p.x);
  }
  const target = findNearestEnemy(state, p.x, p.y, weaponRange);
  if (target) {
    return Math.atan2(target.y - p.y, target.x - p.x);
  }
  return p.facing;
}

export function computeHitDamage(state, baseDamage, bonusCrit = 0) {
  const p = state.player;
  const overdriveBonus = state.overdriveTimer > 0 ? 1.25 : 1.0;
  const critChance = clamp(p.critChance + bonusCrit + (state.overdriveTimer > 0 ? 0.15 : 0), 0, 0.95);
  const isCrit = state.rng.next() < critChance;
  const amount = Math.round(baseDamage * p.damageMult * overdriveBonus * (isCrit ? p.critMult : 1));
  return { amount: Math.max(1, amount), isCrit };
}

export function updateWeapons(state, dt, damageEnemy, events) {
  const p = state.player;
  const speedBoost = p.fireRateMult * (state.overdriveTimer > 0 ? 1.85 : 1.0);

  for (let i = 0; i < state.weapons.length; i++) {
    const w = state.weapons[i];
    const def = WEAPONS[w.id];
    const evolved = w.level >= MAX_WEAPON_LEVEL;

    if (w.id === 'orbit') {
      updateOrbitBlades(state, w, def, evolved, dt, damageEnemy, events);
      continue;
    }

    w.cooldownTimer -= dt * speedBoost;
    if (w.cooldownTimer > 0) continue;

    if (w.id === 'pulse') {
      firePulse(state, w, def, evolved, events);
    } else if (w.id === 'railgun') {
      fireRailgun(state, w, def, evolved, damageEnemy, events);
    } else if (w.id === 'mortar') {
      fireMortar(state, w, def, evolved, events);
    } else if (w.id === 'prism') {
      firePrism(state, w, def, evolved, events);
    } else if (w.id === 'cryo') {
      fireCryo(state, w, def, evolved, damageEnemy, events);
    }
  }
}

function firePulse(state, w, def, evolved, events) {
  const p = state.player;
  const angle = getAimAngle(state, def.range);
  const count = evolved ? 5 : 1 + Math.floor(w.level / 2);
  const spread = evolved ? 0.11 : 0.14;
  const dmg = def.damage * (1 + (w.level - 1) * 0.24) * (evolved ? 1.18 : 1);
  const pierce = evolved ? 2 : w.level >= 4 ? 1 : 0;

  for (let i = 0; i < count; i++) {
    const offset = (i - (count - 1) / 2) * spread;
    const a = angle + offset;
    state.projectiles.push({
      id: ++state.nextId,
      kind: 'pulse',
      x: p.x + Math.cos(a) * 18,
      y: p.y + Math.sin(a) * 18,
      vx: Math.cos(a) * (evolved ? def.speed * 1.2 : def.speed),
      vy: Math.sin(a) * (evolved ? def.speed * 1.2 : def.speed),
      radius: evolved ? 7 : 5.5,
      damage: dmg,
      pierce,
      bounces: 0,
      life: 1.05,
      color: evolved ? '#ffe600' : def.color,
      hitIds: new Set(),
    });
  }
  w.cooldownTimer = evolved ? def.cooldown * 0.56 : def.cooldown * Math.pow(0.92, w.level - 1);
  events.push({ type: 'shot', weapon: 'pulse', evolved });
}

function findEnemyAlongRay(state, ox, oy, angle, maxRange, extraTol = 16) {
  const dx = Math.cos(angle);
  const dy = Math.sin(angle);
  let best = null;
  let bestProj = Infinity;
  for (let i = 0; i < state.enemies.length; i++) {
    const e = state.enemies[i];
    if (e.dead) continue;
    const ex = e.x - ox;
    const ey = e.y - oy;
    const proj = ex * dx + ey * dy;
    if (proj < 0 || proj > maxRange) continue;
    const perpSq = ex * ex + ey * ey - proj * proj;
    const hitR = e.radius + extraTol;
    if (perpSq <= hitR * hitR && proj < bestProj) {
      bestProj = proj;
      best = e;
    }
  }
  return best;
}

function fireRailgun(state, w, def, evolved, damageEnemy, events) {
  const p = state.player;
  const manual = !state.autoAim || state.manualAimOverride;
  let first = null;
  let aimAngle = p.facing;

  if (manual) {
    aimAngle = getAimAngle(state, def.range);
    first = findEnemyAlongRay(state, p.x, p.y, aimAngle, def.range, evolved ? 20 : 14);
  } else {
    first = findNearestEnemy(state, p.x, p.y, def.range);
    if (!first) {
      w.cooldownTimer = 0.12;
      return;
    }
  }

  const dmg = def.damage * (1 + (w.level - 1) * 0.32) * (evolved ? 1.3 : 1);
  const maxChains = evolved ? 6 : def.chains + Math.floor((w.level - 1) * 0.8);
  const visited = new Set();
  const points = [{ x: p.x, y: p.y }];
  let current = first;
  let falloff = 1.0;

  if (!current && manual) {
    points.push({
      x: clamp(p.x + Math.cos(aimAngle) * def.range, 0, state.arenaWidth),
      y: clamp(p.y + Math.sin(aimAngle) * def.range, 0, state.arenaHeight),
    });
  } else {
    for (let hop = 0; hop <= maxChains && current; hop++) {
      visited.add(current.id);
      points.push({ x: current.x, y: current.y });
      const prevX = points[points.length - 2].x;
      const prevY = points[points.length - 2].y;
      const hit = computeHitDamage(state, dmg * falloff, 0.12);
      damageEnemy(state, current, hit.amount, hit.isCrit, prevX, prevY, events, 'railgun');
      falloff *= 0.86;
      current = findNearestEnemy(state, current.x, current.y, evolved ? def.chainRange * 1.35 : def.chainRange, visited);
    }
  }

  state.beams.push({
    points,
    color: evolved ? '#ffe600' : def.color,
    width: evolved ? 5.5 : 3.5,
    life: 0.22,
    maxLife: 0.22,
  });

  w.cooldownTimer = def.cooldown * Math.pow(0.91, w.level - 1);
  events.push({ type: 'railgun', evolved });
}

function updateOrbitBlades(state, w, def, evolved, dt, damageEnemy, events) {
  const p = state.player;
  const speedMult = p.fireRateMult * (state.overdriveTimer > 0 ? 1.55 : 1.0);
  w.orbitAngle += def.spinSpeed * (1 + (w.level - 1) * 0.14) * speedMult * dt;

  const bladeCount = evolved ? 6 : def.count + (w.level - 1);
  const baseRadius = def.orbitRadius + (w.level - 1) * 10;
  const dmg = def.damage * (1 + (w.level - 1) * 0.28) * (evolved ? 1.25 : 1);

  w.blades = [];
  for (let i = 0; i < bladeCount; i++) {
    const outer = evolved && i % 2 === 1;
    const radius = outer ? baseRadius + 46 : baseRadius;
    const dir = outer ? -1.15 : 1;
    const a = w.orbitAngle * dir + (i * Math.PI * 2) / bladeCount;
    const bx = p.x + Math.cos(a) * radius;
    const by = p.y + Math.sin(a) * radius;
    w.blades.push({ x: bx, y: by, r: evolved ? 15 : 13, outer });

    // Damage nearby enemies with per-enemy cooldown
    const nearby = state.enemyGrid.query(bx, by, 26);
    for (let j = 0; j < nearby.length; j++) {
      const e = nearby[j];
      if (e.dead) continue;
      if ((e.orbitHitTimer || 0) > 0) continue;
      const d2 = distSq(bx, by, e.x, e.y);
      const hitR = (evolved ? 15 : 13) + e.radius;
      if (d2 <= hitR * hitR) {
        const baseHitCd = evolved ? 0.16 : 0.24;
        e.orbitHitTimer = baseHitCd / Math.max(0.5, p.fireRateMult * (state.overdriveTimer > 0 ? 1.35 : 1.0));
        const hit = computeHitDamage(state, dmg);
        damageEnemy(state, e, hit.amount, hit.isCrit, bx, by, events, 'orbit');
      }
    }

    // Evolved Saw Vortex slices enemy projectiles!
    if (evolved) {
      for (let k = state.enemyBullets.length - 1; k >= 0; k--) {
        const b = state.enemyBullets[k];
        if (distSq(bx, by, b.x, b.y) <= (18 + b.radius) ** 2) {
          state.enemyBullets.splice(k, 1);
          spawnSparkBurst(state, b.x, b.y, '#39ff14', 4);
        }
      }
    }
  }
}

function fireMortar(state, w, def, evolved, events) {
  const p = state.player;
  const manual = !state.autoAim || state.manualAimOverride;
  let baseTargetX;
  let baseTargetY;

  if (manual) {
    const dx = state.aimWorld.x - p.x;
    const dy = state.aimWorld.y - p.y;
    const d = Math.hypot(dx, dy);
    if (d > def.range && d > 1e-6) {
      const scale = def.range / d;
      baseTargetX = p.x + dx * scale;
      baseTargetY = p.y + dy * scale;
    } else {
      baseTargetX = state.aimWorld.x;
      baseTargetY = state.aimWorld.y;
    }
  } else {
    const target = findNearestEnemy(state, p.x, p.y, def.range);
    if (!target) {
      w.cooldownTimer = 0.15;
      return;
    }
    baseTargetX = target.x;
    baseTargetY = target.y;
  }

  const shells = evolved ? 2 : w.level >= 4 ? 2 : 1;
  const dmg = def.damage * (1 + (w.level - 1) * 0.3) * (evolved ? 1.35 : 1);
  const blastRadius = def.blastRadius + (w.level - 1) * 16 + (evolved ? 30 : 0);

  for (let i = 0; i < shells; i++) {
    const jitterX = i === 0 ? 0 : state.rng.range(-95, 95);
    const jitterY = i === 0 ? 0 : state.rng.range(-95, 95);
    state.mortars.push({
      id: ++state.nextId,
      startX: p.x,
      startY: p.y,
      x: p.x,
      y: p.y,
      targetX: clamp(baseTargetX + jitterX, 60, state.arenaWidth - 60),
      targetY: clamp(baseTargetY + jitterY, 60, state.arenaHeight - 60),
      elapsed: 0,
      flightTime: def.flightTime,
      damage: dmg,
      blastRadius,
      evolved,
      color: evolved ? '#ffe600' : def.color,
    });
  }

  w.cooldownTimer = def.cooldown * Math.pow(0.9, w.level - 1);
  events.push({ type: 'mortar_launch' });
}

function firePrism(state, w, def, evolved, events) {
  const p = state.player;
  const angle = getAimAngle(state, def.range);
  const count = evolved ? 4 : def.projectiles + Math.floor((w.level - 1) / 2);
  const dmg = def.damage * (1 + (w.level - 1) * 0.25) * (evolved ? 1.2 : 1);
  const bounces = evolved ? 7 : def.bounces + Math.floor(w.level / 2);

  for (let i = 0; i < count; i++) {
    const offset = (i - (count - 1) / 2) * 0.26;
    const a = angle + offset;
    state.projectiles.push({
      id: ++state.nextId,
      kind: 'prism',
      x: p.x + Math.cos(a) * 18,
      y: p.y + Math.sin(a) * 18,
      vx: Math.cos(a) * def.speed,
      vy: Math.sin(a) * def.speed,
      radius: evolved ? 7.5 : 6,
      damage: dmg,
      pierce: 0,
      bounces,
      life: evolved ? 2.4 : 1.75,
      color: evolved ? '#ffe600' : def.color,
      hitIds: new Set(),
    });
  }

  w.cooldownTimer = def.cooldown * Math.pow(0.91, w.level - 1);
  events.push({ type: 'shot', weapon: 'prism', evolved });
}

function fireCryo(state, w, def, evolved, damageEnemy, events) {
  const p = state.player;
  const maxR = def.maxRadius + (w.level - 1) * 26 + (evolved ? 45 : 0);
  const dmg = def.damage * (1 + (w.level - 1) * 0.28) * (evolved ? 1.35 : 1);
  const slowDur = def.slowDuration + (w.level - 1) * 0.35 + (evolved ? 1.0 : 0);

  state.shockwaves.push({
    x: p.x,
    y: p.y,
    radius: 18,
    maxRadius: maxR,
    color: evolved ? '#7dd3fc' : def.color,
    life: 0.35,
    maxLife: 0.35,
    lineWidth: evolved ? 6 : 4,
  });

  const hits = state.enemyGrid.query(p.x, p.y, maxR);
  for (let i = 0; i < hits.length; i++) {
    const e = hits[i];
    if (e.dead) continue;
    if (distSq(p.x, p.y, e.x, e.y) <= (maxR + e.radius) ** 2) {
      e.slowTimer = Math.max(e.slowTimer || 0, slowDur);
      e.shatter = evolved;
      const hit = computeHitDamage(state, dmg);
      damageEnemy(state, e, hit.amount, hit.isCrit, p.x, p.y, events, 'cryo');
    }
  }

  w.cooldownTimer = def.cooldown * Math.pow(0.9, w.level - 1);
  events.push({ type: 'cryo', evolved });
}

export function updateProjectilesAndMortars(state, dt, damageEnemy, events) {
  // Player projectiles
  for (let i = state.projectiles.length - 1; i >= 0; i--) {
    const pr = state.projectiles[i];
    pr.x += pr.vx * dt;
    pr.y += pr.vy * dt;
    pr.life -= dt;

    // Arena wall bounce for prism shards
    let hitWall = false;
    if (pr.x < pr.radius || pr.x > state.arenaWidth - pr.radius) {
      if (pr.bounces > 0) {
        pr.vx = -pr.vx;
        pr.x = clamp(pr.x, pr.radius, state.arenaWidth - pr.radius);
        pr.bounces -= 1;
        pr.hitIds.clear();
      } else {
        hitWall = true;
      }
    }
    if (pr.y < pr.radius || pr.y > state.arenaHeight - pr.radius) {
      if (pr.bounces > 0) {
        pr.vy = -pr.vy;
        pr.y = clamp(pr.y, pr.radius, state.arenaHeight - pr.radius);
        pr.bounces -= 1;
        pr.hitIds.clear();
      } else {
        hitWall = true;
      }
    }

    if (hitWall || pr.life <= 0) {
      state.projectiles.splice(i, 1);
      continue;
    }

    const candidates = state.enemyGrid.query(pr.x, pr.y, pr.radius + 54);
    let consumed = false;
    for (let j = 0; j < candidates.length; j++) {
      const e = candidates[j];
      if (e.dead || pr.hitIds.has(e.id)) continue;
      const rSum = pr.radius + e.radius;
      if (distSq(pr.x, pr.y, e.x, e.y) <= rSum * rSum) {
        pr.hitIds.add(e.id);
        const hit = computeHitDamage(state, pr.damage);
        damageEnemy(state, e, hit.amount, hit.isCrit, pr.x - pr.vx * 0.02, pr.y - pr.vy * 0.02, events, pr.kind);

        if (pr.kind === 'prism' && pr.bounces > 0) {
          pr.bounces -= 1;
          const nextTarget = findNearestEnemy(state, pr.x, pr.y, 380, pr.hitIds);
          if (nextTarget) {
            const dir = normalize(nextTarget.x - pr.x, nextTarget.y - pr.y);
            const spd = Math.hypot(pr.vx, pr.vy);
            pr.vx = dir.x * spd;
            pr.vy = dir.y * spd;
          } else {
            pr.vx = -pr.vx;
          }
          break;
        } else if (pr.pierce > 0) {
          pr.pierce -= 1;
        } else {
          consumed = true;
          break;
        }
      }
    }

    if (consumed) {
      state.projectiles.splice(i, 1);
    }
  }

  // Mortar shells
  for (let i = state.mortars.length - 1; i >= 0; i--) {
    const m = state.mortars[i];
    m.elapsed += dt;
    const t = clamp(m.elapsed / m.flightTime, 0, 1);
    m.x = m.startX + (m.targetX - m.startX) * t;
    m.y = m.startY + (m.targetY - m.startY) * t;

    // Evolved Solar Singularity pulls enemies toward impact zone during second half of flight
    if (m.evolved && t > 0.45) {
      const pullTargets = state.enemyGrid.query(m.targetX, m.targetY, m.blastRadius * 1.4);
      for (let j = 0; j < pullTargets.length; j++) {
        const e = pullTargets[j];
        if (e.dead || e.isBoss) continue;
        const dir = normalize(m.targetX - e.x, m.targetY - e.y);
        e.x = clamp(e.x + dir.x * 210 * dt, e.radius + 8, state.arenaWidth - e.radius - 8);
        e.y = clamp(e.y + dir.y * 210 * dt, e.radius + 8, state.arenaHeight - e.radius - 8);
      }
    }

    if (t >= 1) {
      state.shockwaves.push({
        x: m.targetX,
        y: m.targetY,
        radius: 16,
        maxRadius: m.blastRadius,
        color: m.color,
        life: 0.32,
        maxLife: 0.32,
        lineWidth: m.evolved ? 6 : 4,
      });
      spawnSparkBurst(state, m.targetX, m.targetY, m.color, m.evolved ? 22 : 14);
      const targets = state.enemyGrid.query(m.targetX, m.targetY, m.blastRadius);
      for (let j = 0; j < targets.length; j++) {
        const e = targets[j];
        if (e.dead) continue;
        if (distSq(m.targetX, m.targetY, e.x, e.y) <= (m.blastRadius + e.radius) ** 2) {
          const hit = computeHitDamage(state, m.damage);
          damageEnemy(state, e, hit.amount, hit.isCrit, m.targetX, m.targetY, events, 'mortar');
        }
      }
      state.camera.shake = Math.max(state.camera.shake, m.evolved ? 11 : 7);
      events.push({ type: 'explosion', large: m.evolved });
      state.mortars.splice(i, 1);
    }
  }
}

export function spawnSparkBurst(state, x, y, color, count = 8, speedMax = 240) {
  if (state.particles.length > 260) return;
  for (let i = 0; i < count; i++) {
    const a = state.rng.next() * Math.PI * 2;
    const spd = state.rng.range(45, speedMax);
    state.particles.push({
      x,
      y,
      vx: Math.cos(a) * spd,
      vy: Math.sin(a) * spd,
      life: state.rng.range(0.18, 0.45),
      maxLife: 0.45,
      size: state.rng.range(2.2, 4.8),
      color,
    });
  }
}
