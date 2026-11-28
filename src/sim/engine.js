// Core headless simulation engine: player physics, dash/graze, overdrive, XP/gems, drops, and stepGame().

import { ARENA_HEIGHT, ARENA_WIDTH, CHASSIS, WAVE_DURATION } from '../data/catalog.js';
import { angleDiff, clamp, createRng, distSq, normalize, SpatialHash } from './math.js';
import { advanceWave, spawnEnemy, updateEnemies, updateWaveDirector } from './enemies.js';
import { rollUpgradeChoices } from './upgrades.js';
import { spawnSparkBurst, updateProjectilesAndMortars, updateWeapons } from './weapons.js';

export function xpRequiredForLevel(level) {
  return Math.round(35 + level * 22 + Math.pow(level, 1.45) * 8);
}

export function createGameState({
  chassisId = 'interceptor',
  metaRanks = {},
  seed = Date.now(),
  arenaWidth = ARENA_WIDTH,
  arenaHeight = ARENA_HEIGHT,
  autoAim = true,
} = {}) {
  const chassis = CHASSIS[chassisId] || CHASSIS.interceptor;
  const hullRank = metaRanks.hull || 0;
  const coreRank = metaRanks.core || 0;
  const thrusterRank = metaRanks.thrusters || 0;
  const magnetRank = metaRanks.magnet || 0;
  const greedRank = metaRanks.greed || 0;

  const maxHp = chassis.stats.maxHp + hullRank * 15;
  const speed = chassis.stats.speed * (1 + thrusterRank * 0.05);
  const dashCooldown = chassis.stats.dashCooldown * Math.pow(0.94, thrusterRank);

  return {
    status: 'playing', // 'playing' | 'levelup' | 'paused' | 'gameover'
    chassisId: chassis.id,
    chassisColor: chassis.color,
    arenaWidth,
    arenaHeight,
    rng: createRng(seed),
    nextId: 1,
    time: 0,
    hitstop: 0,
    queuedDash: null,
    queuedOverdrive: false,
    autoAim,
    manualAimOverride: false,
    aimWorld: { x: arenaWidth / 2 + 120, y: arenaHeight / 2 },

    player: {
      x: arenaWidth / 2,
      y: arenaHeight / 2,
      vx: 0,
      vy: 0,
      radius: 16,
      facing: 0,
      hp: maxHp,
      maxHp,
      speed,
      fireRateMult: chassis.stats.fireRateMult,
      damageMult: chassis.stats.damageMult * (1 + coreRank * 0.08),
      critChance: chassis.stats.critChance,
      critMult: 1.85,
      magnetRadius: chassis.stats.magnetRadius + magnetRank * 25,
      xpMult: 1.0,
      shardMult: 1 + greedRank * 0.15,
      dashCharges: chassis.stats.dashCharges,
      maxDashCharges: chassis.stats.dashCharges,
      dashCooldown,
      dashRechargeTimer: 0,
      dashTimer: 0,
      dashDirX: 1,
      dashDirY: 0,
      dashBulletGrazes: 0,
      invulnTimer: 0,
      shieldReady: false,
      shieldTimer: 0,
      overdriveGainMult: 1.0,
      overdriveDuration: 5.5,
      hitFlash: 0,
    },

    weapons: [
      {
        id: chassis.weapon,
        level: 1,
        cooldownTimer: 0.1,
        orbitAngle: 0,
        blades: [],
      },
    ],
    passives: {},
    pendingUpgrades: [],
    pendingLevelUps: 0,
    rerolls: 2,

    wave: 1,
    waveTimer: WAVE_DURATION,
    spawnTimer: 0.4,
    bossSpawnedForWave: false,
    eventTriggeredForWave: false,
    activeBossId: null,

    level: 1,
    xp: 0,
    xpToNext: xpRequiredForLevel(1),
    score: 0,
    kills: 0,
    bossesSlain: 0,
    shardsEarned: 0,
    combo: 0,
    maxCombo: 0,
    comboTimer: 0,
    overdrive: 0, // 0..100
    overdriveTimer: 0,
    perfectDodges: 0,

    enemies: [],
    enemyGrid: new SpatialHash(96),
    projectiles: [],
    enemyBullets: [],
    mortars: [],
    gems: [],
    pickups: [],
    pylon: null,

    // Visual-only lists driven by sim
    beams: [],
    shockwaves: [],
    particles: [],
    afterimages: [],
    floatingTexts: [],
    banner: { text: 'WAVE 1', subtext: 'SURVIVE & OVERCLOCK', color: '#00f5ff', timer: 2.2 },
    camera: { x: arenaWidth / 2, y: arenaHeight / 2, shake: 0, chromatic: 0 },
  };
}

export function triggerPerfectDodge(state, x, y, events) {
  const p = state.player;
  state.perfectDodges += 1;
  p.dashCharges = Math.min(p.maxDashCharges, p.dashCharges + 1);
  if (state.overdriveTimer <= 0) {
    state.overdrive = Math.min(100, state.overdrive + 25 * p.overdriveGainMult);
  }
  state.score += 150 * Math.max(1, Math.min(10, 1 + Math.floor(state.combo / 5)));
  state.hitstop = Math.max(state.hitstop, 0.045);
  state.shockwaves.push({
    x: p.x,
    y: p.y,
    radius: 16,
    maxRadius: 95,
    color: '#ffe600',
    life: 0.28,
    maxLife: 0.28,
    lineWidth: 4,
  });
  addFloatingText(state, p.x, p.y - 28, 'PERFECT DODGE!', '#ffe600', 16);
  events.push({ type: 'perfect_dodge', x, y });
}

export function damagePlayer(state, amount, events) {
  const p = state.player;
  if (p.invulnTimer > 0 || p.dashTimer > 0 || state.status !== 'playing') return false;

  // Aegis Capacitor shield absorbs 1 hit!
  if (state.passives.shield_cap > 0 && p.shieldReady) {
    p.shieldReady = false;
    p.shieldTimer = Math.max(6, 13 - state.passives.shield_cap * 2.5);
    p.invulnTimer = 0.7;
    state.shockwaves.push({
      x: p.x,
      y: p.y,
      radius: 20,
      maxRadius: 120,
      color: '#38bdf8',
      life: 0.3,
      maxLife: 0.3,
      lineWidth: 5,
    });
    addFloatingText(state, p.x, p.y - 24, 'SHIELD BLOCK!', '#38bdf8', 15);
    events.push({ type: 'shield_block' });
    return false;
  }

  p.hp = Math.max(0, p.hp - amount);
  p.invulnTimer = 0.65;
  p.hitFlash = 0.25;
  state.camera.shake = Math.max(state.camera.shake, 13);
  state.camera.chromatic = 0.35;
  state.combo = Math.floor(state.combo * 0.5);
  spawnSparkBurst(state, p.x, p.y, '#ff2e93', 14, 280);
  addFloatingText(state, p.x, p.y - 22, `-${amount}`, '#ff2e93', 16);
  events.push({ type: 'player_hit', amount });

  if (p.hp <= 0) {
    state.status = 'gameover';
    state.shardsEarned = Math.max(
      10,
      Math.round((state.wave * 12 + state.kills * 0.45 + state.bossesSlain * 55) * p.shardMult)
    );
    events.push({ type: 'gameover' });
  }
  return true;
}

export function damageEnemy(state, enemy, rawAmount, isCrit, sourceX, sourceY, events, sourceKind = 'generic') {
  if (enemy.dead) return;
  let amount = rawAmount;

  // Shieldbearer directional front armor & flank backstab bonus!
  if (enemy.type === 'shieldbearer' && sourceKind !== 'cryo' && sourceKind !== 'nova') {
    const dx = sourceX - enemy.x;
    const dy = sourceY - enemy.y;
    if (dx * dx + dy * dy > 1e-4) {
      const incomingAngle = Math.atan2(dy, dx);
      const delta = Math.abs(angleDiff(enemy.facing, incomingAngle));
      if (delta < 1.05) {
        amount = Math.max(1, Math.round(amount * 0.35));
        spawnSparkBurst(state, enemy.x + Math.cos(incomingAngle) * enemy.radius, enemy.y + Math.sin(incomingAngle) * enemy.radius, '#38bdf8', 4, 150);
      } else if (delta > 2.0) {
        amount = Math.round(amount * 1.75);
        isCrit = true;
      }
    }
  }

  enemy.hp -= amount;
  enemy.flashTimer = 0.08;

  // Subtle knockback
  if (!enemy.isBoss) {
    const kb = normalize(enemy.x - sourceX, enemy.y - sourceY);
    enemy.x = clamp(enemy.x + kb.x * 8, enemy.radius + 8, state.arenaWidth - enemy.radius - 8);
    enemy.y = clamp(enemy.y + kb.y * 8, enemy.radius + 8, state.arenaHeight - enemy.radius - 8);
  }

  addFloatingText(
    state,
    enemy.x + state.rng.range(-10, 10),
    enemy.y - enemy.radius - 6,
    isCrit ? `${amount}!` : `${amount}`,
    isCrit ? '#ffe600' : '#f8fafc',
    isCrit ? 16 : 12
  );
  events.push({ type: isCrit ? 'crit' : 'hit' });

  if (enemy.hp <= 0) {
    killEnemy(state, enemy, events);
  }
}

function killEnemy(state, enemy, events) {
  enemy.dead = true;
  const p = state.player;
  state.kills += 1;
  state.combo += 1;
  state.comboTimer = 3.2;
  if (state.combo > state.maxCombo) state.maxCombo = state.combo;

  const comboMult = Math.min(10, 1 + Math.floor(state.combo / 5));
  state.score += enemy.score * comboMult;
  if (state.overdriveTimer <= 0) {
    const gain = (enemy.isBoss ? 50 : 4.2) * p.overdriveGainMult;
    state.overdrive = Math.min(100, state.overdrive + gain);
  }

  // Vampiric Core heal every 10 kills
  if (state.passives.vampiric_core > 0 && state.kills % 10 === 0) {
    const heal = state.passives.vampiric_core * 2;
    p.hp = Math.min(p.maxHp, p.hp + heal);
    addFloatingText(state, p.x, p.y - 26, `+${heal}`, '#39ff14', 13);
  }

  // Visual juice
  spawnSparkBurst(state, enemy.x, enemy.y, enemy.color, enemy.isBoss ? 40 : 11, enemy.isBoss ? 380 : 250);
  if (enemy.isBoss) {
    state.bossesSlain += 1;
    state.rerolls += 1;
    state.hitstop = 0.085;
    state.camera.shake = 18;
    state.shockwaves.push({
      x: enemy.x,
      y: enemy.y,
      radius: 25,
      maxRadius: 340,
      color: enemy.color,
      life: 0.5,
      maxLife: 0.5,
      lineWidth: 8,
    });
    // Boss reward: instant bonus level-up chest + full heal boost!
    p.hp = Math.min(p.maxHp, p.hp + Math.round(p.maxHp * 0.35));
    queueLevelUp(state, events);
    events.push({ type: 'boss_kill' });
  } else {
    if (enemy.type === 'loot_drone') {
      p.hp = Math.min(p.maxHp, p.hp + 25);
      state.rerolls += 1;
      state.score += 1000;
      addFloatingText(state, enemy.x, enemy.y - 20, 'OVERCLOCK CHEST!', '#ffe600', 18);
      queueLevelUp(state, events);
    }
    events.push({ type: 'kill' });
  }

  // Splitter splits into 3 mini cores
  if (enemy.type === 'splitter') {
    for (let k = 0; k < 3; k++) {
      const a = (k * Math.PI * 2) / 3 + state.rng.next();
      spawnEnemy(state, 'mini_splitter', enemy.x + Math.cos(a) * 20, enemy.y + Math.sin(a) * 20);
    }
  }

  // Evolved Cryo shatter splinters
  if (enemy.shatter && enemy.slowTimer > 0) {
    for (let k = 0; k < 4; k++) {
      const a = (k * Math.PI) / 2 + 0.4;
      state.projectiles.push({
        id: ++state.nextId,
        kind: 'pulse',
        x: enemy.x,
        y: enemy.y,
        vx: Math.cos(a) * 580,
        vy: Math.sin(a) * 580,
        radius: 5,
        damage: 24,
        pierce: 1,
        bounces: 0,
        life: 0.55,
        color: '#7dd3fc',
        hitIds: new Set([enemy.id]),
      });
    }
  }

  // Chain Overload passive explosion on death
  if (state.passives.chain_overload > 0 && !enemy.chainExploded) {
    const stacks = state.passives.chain_overload;
    const blastR = 88 + stacks * 22;
    const blastDmg = Math.round((24 + stacks * 16) * p.damageMult);
    state.shockwaves.push({
      x: enemy.x,
      y: enemy.y,
      radius: 12,
      maxRadius: blastR,
      color: '#ff9500',
      life: 0.24,
      maxLife: 0.24,
      lineWidth: 3.5,
    });
    const nearby = state.enemyGrid.query(enemy.x, enemy.y, blastR);
    for (let j = 0; j < nearby.length; j++) {
      const other = nearby[j];
      if (other.dead || other.id === enemy.id) continue;
      if (distSq(enemy.x, enemy.y, other.x, other.y) <= (blastR + other.radius) ** 2) {
        other.chainExploded = true;
        damageEnemy(state, other, blastDmg, false, enemy.x, enemy.y, events, 'nova');
      }
    }
  }

  // Drop XP gems
  const gemCount = enemy.isBoss ? 12 : 1;
  const xpPerGem = Math.max(4, Math.round(enemy.xp / gemCount));
  for (let g = 0; g < gemCount; g++) {
    const a = state.rng.next() * Math.PI * 2;
    const d = enemy.isBoss ? state.rng.range(10, 65) : 0;
    state.gems.push({
      id: ++state.nextId,
      x: clamp(enemy.x + Math.cos(a) * d, 20, state.arenaWidth - 20),
      y: clamp(enemy.y + Math.sin(a) * d, 20, state.arenaHeight - 20),
      value: xpPerGem,
      magnetized: false,
      color: xpPerGem >= 20 ? '#ffe600' : xpPerGem >= 14 ? '#a855f7' : '#39ff14',
    });
  }
  consolidateGems(state);

  // Rare tactical arena pickups (Magnet Orb / Med-Core / Nuke Core)
  if (!enemy.isBoss && state.pickups.length < 5 && state.rng.next() < 0.032) {
    const roll = state.rng.next();
    const kind = roll < 0.42 ? 'med' : roll < 0.78 ? 'magnet' : 'nuke';
    state.pickups.push({
      id: ++state.nextId,
      kind,
      x: enemy.x,
      y: enemy.y,
      life: 22,
    });
  }
}

export function queueLevelUp(state, events) {
  if (state.status === 'levelup') {
    state.pendingLevelUps += 1;
  } else if (state.status === 'playing') {
    state.pendingUpgrades = rollUpgradeChoices(state, 3);
    state.status = 'levelup';
    events.push({ type: 'levelup', level: state.level });
  }
}

export function addFloatingText(state, x, y, text, color = '#ffffff', size = 13) {
  if (state.floatingTexts.length > 48) state.floatingTexts.shift();
  state.floatingTexts.push({
    x,
    y,
    vy: -48,
    text,
    color,
    size,
    life: 0.65,
    maxLife: 0.65,
  });
}

function triggerDash(state, moveX, moveY, events) {
  const p = state.player;
  if (p.dashCharges <= 0 || p.dashTimer > 0) return false;

  const dir = normalize(moveX, moveY);
  p.dashDirX = dir.len > 0.05 ? dir.x : Math.cos(p.facing);
  p.dashDirY = dir.len > 0.05 ? dir.y : Math.sin(p.facing);
  p.dashCharges -= 1;
  p.dashTimer = 0.19;
  p.dashBulletGrazes = 0;
  state.camera.shake = Math.max(state.camera.shake, 4.5);
  events.push({ type: 'dash' });

  // Dash Nova synergy!
  if (state.passives.dash_nova > 0) {
    const stacks = state.passives.dash_nova;
    const radius = 120 + stacks * 35;
    const dmg = Math.round((32 + stacks * 22) * p.damageMult);
    const pushDist = 42 + stacks * 16;
    state.shockwaves.push({
      x: p.x,
      y: p.y,
      radius: 18,
      maxRadius: radius,
      color: '#00f5ff',
      life: 0.3,
      maxLife: 0.3,
      lineWidth: 5,
    });
    const targets = state.enemyGrid.query(p.x, p.y, radius);
    for (let i = 0; i < targets.length; i++) {
      const e = targets[i];
      if (!e.dead && distSq(p.x, p.y, e.x, e.y) <= (radius + e.radius) ** 2) {
        if (!e.isBoss) {
          const dir = normalize(e.x - p.x, e.y - p.y);
          const px = dir.len > 0.001 ? dir.x : p.dashDirX;
          const py = dir.len > 0.001 ? dir.y : p.dashDirY;
          e.x = clamp(e.x + px * pushDist, e.radius + 8, state.arenaWidth - e.radius - 8);
          e.y = clamp(e.y + py * pushDist, e.radius + 8, state.arenaHeight - e.radius - 8);
        }
        damageEnemy(state, e, dmg, false, p.x, p.y, events, 'nova');
      }
    }
  }
  return true;
}

export function activateOverdrive(state, events) {
  if (state.status !== 'playing' || state.overdrive < 100 || state.overdriveTimer > 0) return false;
  state.overdrive = 0;
  state.overdriveTimer = state.player.overdriveDuration;
  state.camera.shake = Math.max(state.camera.shake, 14);
  state.camera.chromatic = 0.45;
  state.shockwaves.push({
    x: state.player.x,
    y: state.player.y,
    radius: 20,
    maxRadius: 360,
    color: '#ffe600',
    life: 0.45,
    maxLife: 0.45,
    lineWidth: 7,
  });
  // Clear immediate nearby bullets for epic feel
  for (let i = state.enemyBullets.length - 1; i >= 0; i--) {
    const b = state.enemyBullets[i];
    if (distSq(state.player.x, state.player.y, b.x, b.y) <= 260 * 260) {
      state.enemyBullets.splice(i, 1);
    }
  }
  state.banner = { text: 'OVERDRIVE ENGAGED!', subtext: 'BULLET TIME + 1.85x FIRE RATE', color: '#ffe600', timer: 1.9 };
  events.push({ type: 'overdrive' });
  return true;
}

export function stepGame(state, input, rawDt) {
  const events = [];
  if (state.status !== 'playing') return { events };

  const dt = Number.isFinite(rawDt) ? Math.max(0, Math.min(rawDt, 0.05)) : 0;
  state.time += dt;

  // Brief hitstop freeze for crispy impact feel (preserve edge-triggered dash/overdrive presses)
  if (state.hitstop > 0) {
    if (input?.dashPressed) {
      state.queuedDash = { moveX: input.moveX || 0, moveY: input.moveY || 0 };
    }
    if (input?.overdrivePressed) {
      state.queuedOverdrive = true;
    }
    state.hitstop = Math.max(0, state.hitstop - dt);
    updateVisualTimers(state, dt * 0.35);
    return { events };
  }

  const p = state.player;
  state.manualAimOverride = Boolean(input.manualAimHold);
  if (input.aimWorld) {
    state.aimWorld.x = input.aimWorld.x;
    state.aimWorld.y = input.aimWorld.y;
  }

  // Overdrive trigger
  const overdrivePressed = Boolean(input.overdrivePressed || state.queuedOverdrive);
  state.queuedOverdrive = false;
  if (overdrivePressed) {
    activateOverdrive(state, events);
  }
  if (state.overdriveTimer > 0) {
    state.overdriveTimer = Math.max(0, state.overdriveTimer - dt);
  }

  // Shield capacitor recharge
  if (state.passives.shield_cap > 0 && !p.shieldReady) {
    p.shieldTimer -= dt;
    if (p.shieldTimer <= 0) {
      p.shieldReady = true;
      addFloatingText(state, p.x, p.y - 24, 'SHIELD READY', '#38bdf8', 13);
    }
  }

  // Dash recharge & activation
  if (p.dashCharges < p.maxDashCharges) {
    p.dashRechargeTimer += dt;
    if (p.dashRechargeTimer >= p.dashCooldown) {
      p.dashRechargeTimer -= p.dashCooldown;
      p.dashCharges += 1;
    }
  } else {
    p.dashRechargeTimer = 0;
  }

  const queuedDash = state.queuedDash;
  state.queuedDash = null;
  if (input.dashPressed || queuedDash) {
    const hasCurrentMove = Math.abs(input.moveX || 0) > 0.01 || Math.abs(input.moveY || 0) > 0.01;
    const dashMoveX = hasCurrentMove ? input.moveX || 0 : queuedDash?.moveX || 0;
    const dashMoveY = hasCurrentMove ? input.moveY || 0 : queuedDash?.moveY || 0;
    triggerDash(state, dashMoveX, dashMoveY, events);
  }

  // Player movement
  if (p.invulnTimer > 0) p.invulnTimer = Math.max(0, p.invulnTimer - dt);
  if (p.hitFlash > 0) p.hitFlash = Math.max(0, p.hitFlash - dt);

  if (p.dashTimer > 0) {
    p.dashTimer = Math.max(0, p.dashTimer - dt);
    const dashSpeed = p.speed * 3.05;
    p.vx = p.dashDirX * dashSpeed;
    p.vy = p.dashDirY * dashSpeed;
    state.afterimages.push({ x: p.x, y: p.y, facing: p.facing, color: state.chassisColor, life: 0.22, maxLife: 0.22 });
  } else {
    const move = normalize(input.moveX || 0, input.moveY || 0);
    const spdMult = state.overdriveTimer > 0 ? 1.22 : 1.0;
    const targetVx = move.x * p.speed * spdMult;
    const targetVy = move.y * p.speed * spdMult;
    const accel = move.len > 0.01 ? 15 : 12;
    p.vx += (targetVx - p.vx) * Math.min(1, accel * dt);
    p.vy += (targetVy - p.vy) * Math.min(1, accel * dt);
    if (move.len > 0.05) {
      p.facing = Math.atan2(move.y, move.x);
    }
  }

  p.x = clamp(p.x + p.vx * dt, p.radius + 12, state.arenaWidth - p.radius - 12);
  p.y = clamp(p.y + p.vy * dt, p.radius + 12, state.arenaHeight - p.radius - 12);

  // Combo decay
  if (state.combo > 0) {
    state.comboTimer -= dt;
    if (state.comboTimer <= 0) state.combo = 0;
  }

  // Wave director, enemies, weapons, projectiles
  updateWaveDirector(state, dt, events);
  updateEnemies(state, dt, damagePlayer, triggerPerfectDodge, events);
  if (state.status !== 'playing') return { events };

  updateWeapons(state, dt, damageEnemy, events);
  if (state.status !== 'playing') return { events };

  updateProjectilesAndMortars(state, dt, damageEnemy, events);
  if (state.status !== 'playing') return { events };

  updateGemsAndPickups(state, dt, events);
  if (state.status !== 'playing') return { events };

  updatePylon(state, dt, events);
  updateVisualTimers(state, dt);

  // Smooth camera follow
  state.camera.x += (p.x - state.camera.x) * Math.min(1, 9.5 * dt);
  state.camera.y += (p.y - state.camera.y) * Math.min(1, 9.5 * dt);
  state.camera.shake = Math.max(0, state.camera.shake - 38 * dt);
  state.camera.chromatic = Math.max(0, state.camera.chromatic - 1.4 * dt);

  return { events };
}

function consolidateGems(state, maxGems = 250) {
  if (state.gems.length <= maxGems) return;
  const overflow = state.gems.length - maxGems;
  const toMergeCount = Math.max(2, overflow + 1);
  let mergedValue = 0;
  let sumX = 0;
  let sumY = 0;
  let count = 0;

  for (let i = 0; i < state.gems.length && count < toMergeCount; ) {
    if (!state.gems[i].magnetized) {
      const g = state.gems[i];
      mergedValue += g.value;
      sumX += g.x;
      sumY += g.y;
      count += 1;
      state.gems.splice(i, 1);
    } else {
      i += 1;
    }
  }

  if (count > 0) {
    state.gems.unshift({
      id: ++state.nextId,
      x: sumX / count,
      y: sumY / count,
      value: mergedValue,
      magnetized: false,
      color: mergedValue >= 20 ? '#ffe600' : mergedValue >= 14 ? '#a855f7' : '#39ff14',
    });
  }
}

function updateGemsAndPickups(state, dt, events) {
  consolidateGems(state);
  const p = state.player;
  const magnetR2 = p.magnetRadius * p.magnetRadius;

  for (let i = state.gems.length - 1; i >= 0; i--) {
    const g = state.gems[i];
    const d2 = distSq(p.x, p.y, g.x, g.y);
    if (d2 <= magnetR2) g.magnetized = true;

    if (g.magnetized) {
      const dir = normalize(p.x - g.x, p.y - g.y);
      g.x += dir.x * 640 * dt;
      g.y += dir.y * 640 * dt;
    }

    if (d2 <= (p.radius + 14) ** 2) {
      const gained = Math.round(g.value * p.xpMult);
      state.xp += gained;
      state.gems.splice(i, 1);
      events.push({ type: 'xp' });

      while (state.xp >= state.xpToNext) {
        state.xp -= state.xpToNext;
        state.level += 1;
        state.xpToNext = xpRequiredForLevel(state.level);
        if (state.level % 3 === 0) state.rerolls += 1;
        queueLevelUp(state, events);
      }
      if (state.status !== 'playing') return;
    }
  }

  for (let i = state.pickups.length - 1; i >= 0; i--) {
    const item = state.pickups[i];
    item.life -= dt;
    if (item.life <= 0) {
      state.pickups.splice(i, 1);
      continue;
    }
    if (distSq(p.x, p.y, item.x, item.y) <= (p.radius + 22) ** 2) {
      if (item.kind === 'med') {
        const heal = Math.round(p.maxHp * 0.3);
        p.hp = Math.min(p.maxHp, p.hp + heal);
        addFloatingText(state, p.x, p.y - 26, `+${heal} HP`, '#39ff14', 16);
      } else if (item.kind === 'magnet') {
        for (let j = 0; j < state.gems.length; j++) state.gems[j].magnetized = true;
        addFloatingText(state, p.x, p.y - 26, 'MEGA MAGNET!', '#00f5ff', 16);
      } else if (item.kind === 'nuke') {
        state.enemyBullets.length = 0;
        state.shockwaves.push({
          x: p.x,
          y: p.y,
          radius: 20,
          maxRadius: 460,
          color: '#ff2e93',
          life: 0.45,
          maxLife: 0.45,
          lineWidth: 8,
        });
        state.camera.shake = 16;
        const blasted = state.enemyGrid.query(p.x, p.y, 460);
        for (let j = 0; j < blasted.length; j++) {
          const e = blasted[j];
          if (!e.dead && distSq(p.x, p.y, e.x, e.y) <= 460 * 460) {
            damageEnemy(state, e, e.isBoss ? 220 : 9999, true, p.x, p.y, events, 'nova');
          }
        }
        addFloatingText(state, p.x, p.y - 26, 'EMP NUKE!', '#ff2e93', 18);
      }
      events.push({ type: 'pickup', kind: item.kind });
      state.pickups.splice(i, 1);
      if (state.status !== 'playing') return;
    }
  }
}

function updatePylon(state, dt, events) {
  const py = state.pylon;
  if (!py) return;
  py.life -= dt;
  const p = state.player;
  const inside = distSq(p.x, p.y, py.x, py.y) <= py.radius * py.radius;
  if (inside) {
    py.progress += dt;
    if (py.progress >= py.required) {
      state.enemyBullets.length = 0;
      if (state.overdriveTimer <= 0) {
        state.overdrive = Math.min(100, state.overdrive + 45 * p.overdriveGainMult);
      }
      state.score += 750;
      state.shockwaves.push({
        x: py.x,
        y: py.y,
        radius: 24,
        maxRadius: 420,
        color: '#00f5ff',
        life: 0.45,
        maxLife: 0.45,
        lineWidth: 7,
      });
      const near = state.enemyGrid.query(py.x, py.y, 420);
      for (let i = 0; i < near.length; i++) {
        const e = near[i];
        if (!e.dead && distSq(py.x, py.y, e.x, e.y) <= 420 * 420) {
          damageEnemy(state, e, e.isBoss ? 260 : 180, true, py.x, py.y, events, 'nova');
        }
      }
      addFloatingText(state, py.x, py.y - 24, 'PYLON CHARGED!', '#00f5ff', 18);
      events.push({ type: 'overdrive' });
      state.pylon = null;
      return;
    }
  }
  if (py.life <= 0) {
    state.pylon = null;
  }
}

function updateVisualTimers(state, dt) {
  if (state.banner) {
    state.banner.timer -= dt;
    if (state.banner.timer <= 0) state.banner = null;
  }
  for (let i = state.beams.length - 1; i >= 0; i--) {
    state.beams[i].life -= dt;
    if (state.beams[i].life <= 0) state.beams.splice(i, 1);
  }
  for (let i = state.shockwaves.length - 1; i >= 0; i--) {
    const sw = state.shockwaves[i];
    sw.life -= dt;
    const maxLife = Math.max(0.001, Number.isFinite(sw.maxLife) ? sw.maxLife : 0.3);
    const ratio = Number.isFinite(sw.life) ? Math.max(0, Math.min(1, sw.life / maxLife)) : 0;
    const t = Math.max(0, Math.min(1, 1 - ratio));
    const maxR = Math.max(0, Number.isFinite(sw.maxRadius) ? sw.maxRadius : 0);
    sw.radius = Math.max(0, maxR * (0.15 + 0.85 * Math.sqrt(t)));
    if (!Number.isFinite(sw.life) || sw.life <= 0) state.shockwaves.splice(i, 1);
  }
  for (let i = state.particles.length - 1; i >= 0; i--) {
    const pt = state.particles[i];
    pt.x += pt.vx * dt;
    pt.y += pt.vy * dt;
    pt.vx *= 0.92;
    pt.vy *= 0.92;
    pt.life -= dt;
    if (pt.life <= 0) state.particles.splice(i, 1);
  }
  for (let i = state.afterimages.length - 1; i >= 0; i--) {
    state.afterimages[i].life -= dt;
    if (state.afterimages[i].life <= 0) state.afterimages.splice(i, 1);
  }
  for (let i = state.floatingTexts.length - 1; i >= 0; i--) {
    const ft = state.floatingTexts[i];
    ft.y += ft.vy * dt;
    ft.life -= dt;
    if (ft.life <= 0) state.floatingTexts.splice(i, 1);
  }
}

export { advanceWave };
