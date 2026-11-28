import test from 'node:test';
import assert from 'node:assert/strict';

import {
  ARENA_HEIGHT,
  ARENA_WIDTH,
  BOSSES,
  CHASSIS,
  ENEMIES,
  MAX_WEAPON_LEVEL,
  MAX_WEAPON_SLOTS,
  META_UPGRADES,
  PASSIVE_UPGRADES,
  WEAPONS,
} from '../src/data/catalog.js';
import { SpatialHash, clamp, createRng } from '../src/sim/math.js';
import {
  activateOverdrive,
  createGameState,
  damageEnemy,
  damagePlayer,
  stepGame,
  xpRequiredForLevel,
} from '../src/sim/engine.js';
import { advanceWave, spawnBoss, spawnEnemy, updateEnemies, updateWaveDirector } from '../src/sim/enemies.js';
import {
  applyUpgrade,
  getCandidateUpgrades,
  rerollPendingUpgrades,
  rollUpgradeChoices,
} from '../src/sim/upgrades.js';
import { updateProjectilesAndMortars, updateWeapons } from '../src/sim/weapons.js';
import { defaultProfile, loadProfile, saveProfile } from '../src/storage.js';

const NO_INPUT = {
  moveX: 0,
  moveY: 0,
  dashPressed: false,
  overdrivePressed: false,
  manualAimHold: false,
  aimWorld: { x: ARENA_WIDTH / 2 + 120, y: ARENA_HEIGHT / 2 },
};

test('deterministic seeded simulation produces identical trajectories and outcomes', () => {
  const runSim = (seed) => {
    const state = createGameState({
      chassisId: 'interceptor',
      seed,
      metaRanks: { hull: 2, core: 1, thrusters: 1, magnet: 1, greed: 1 },
    });
    const trace = [];
    for (let tick = 0; tick < 180; tick++) {
      const input = {
        moveX: Math.cos(tick * 0.08),
        moveY: Math.sin(tick * 0.08),
        dashPressed: tick === 30 || tick === 140,
        overdrivePressed: false,
        manualAimHold: false,
        aimWorld: { x: state.player.x + 150, y: state.player.y - 40 },
      };
      stepGame(state, input, 1 / 60);
      if (state.status === 'levelup') {
        applyUpgrade(state, state.pendingUpgrades[0].id);
      }
      if (tick % 30 === 0) {
        trace.push({
          x: state.player.x,
          y: state.player.y,
          hp: state.player.hp,
          score: state.score,
          kills: state.kills,
          enemies: state.enemies.length,
          rngNext: state.rng.next(),
        });
      }
    }
    return trace;
  };

  assert.deepEqual(runSim(424242), runSim(424242));
  assert.notDeepEqual(runSim(424242), runSim(999999));
});

test('movement clamps player to arena boundaries including during Gravity Well pull', () => {
  const state = createGameState({ seed: 101 });
  const p = state.player;
  p.x = p.radius + 14;
  p.y = p.radius + 14;

  for (let i = 0; i < 30; i++) {
    stepGame(state, { ...NO_INPUT, moveX: -1, moveY: -1 }, 1 / 60);
  }
  assert.equal(p.x, p.radius + 12);
  assert.equal(p.y, p.radius + 12);

  // Place a gravity well near the far right-bottom corner and pull player toward corner
  state.enemies.length = 0;
  p.x = state.arenaWidth - p.radius - 13;
  p.y = state.arenaHeight - p.radius - 13;
  spawnEnemy(state, 'gravity', state.arenaWidth - 20, state.arenaHeight - 20);
  for (let i = 0; i < 20; i++) {
    stepGame(state, { ...NO_INPUT, moveX: 1, moveY: 1 }, 1 / 60);
  }
  assert.ok(p.x <= state.arenaWidth - p.radius - 12);
  assert.ok(p.y <= state.arenaHeight - p.radius - 12);
  assert.ok(p.x >= p.radius + 12);
  assert.ok(p.y >= p.radius + 12);
});

test('dash grants invulnerability, consumes & recharges charges, and dash_nova pushes foes radially', () => {
  const state = createGameState({ chassisId: 'phantom', seed: 202 });
  const p = state.player;
  assert.equal(p.maxDashCharges, 2);

  // Unlock dash_nova directly and spawn an enemy within shockwave radius
  state.passives.dash_nova = 2;
  const foe = spawnEnemy(state, 'shieldbearer', p.x + 80, p.y);
  const startDist = Math.hypot(foe.x - p.x, foe.y - p.y);
  state.enemyGrid.clear();
  state.enemyGrid.insert(foe);

  const res = stepGame(state, { ...NO_INPUT, moveX: 1, moveY: 0, dashPressed: true }, 1 / 60);
  assert.ok(res.events.some((e) => e.type === 'dash'));
  assert.equal(p.dashCharges, 1);
  assert.ok(p.dashTimer > 0);
  assert.ok(foe.hp < foe.maxHp, 'dash_nova should damage nearby enemy');
  const postDist = Math.hypot(foe.x - p.x, foe.y - p.y);
  assert.ok(postDist > startDist + 20, `dash_nova should push enemy radially outward (before=${startDist}, after=${postDist})`);

  // While dashing, player takes zero damage
  const hitWhileDashing = damagePlayer(state, 50, []);
  assert.equal(hitWhileDashing, false);
  assert.equal(p.hp, p.maxHp);

  // Advance past dashCooldown to verify charge recharge
  for (let i = 0; i < Math.ceil((p.dashCooldown + 0.3) * 60); i++) {
    stepGame(state, NO_INPUT, 1 / 60);
  }
  assert.equal(p.dashCharges, 2);
});

test('SpatialHash.query finds large entities whose centers lie across cell boundaries', () => {
  const grid = new SpatialHash(96);
  const boss = { id: 1, x: 90, y: 90, radius: 54 }; // cell (0,0)
  const small = { id: 2, x: 300, y: 300, radius: 14 }; // far away
  grid.insert(boss);
  grid.insert(small);

  // Query center at (150, 90) in cell (1,0) with radius 20 -> 20 + 54 = 74 >= 60 distance
  const hits = grid.query(150, 90, 20);
  assert.equal(hits.length, 1);
  assert.equal(hits[0].id, 1);

  grid.clear();
  assert.equal(grid.maxRadius, 0);
  assert.equal(grid.query(90, 90, 100).length, 0);
});

test('all 6 weapons and their Lv5 evolutions execute with expected mechanics', () => {
  // 1. Pulse Blaster -> Hyper Gatling (5 bolts, pierce 2)
  {
    const state = createGameState({ chassisId: 'interceptor', seed: 11 });
    state.weapons[0].level = MAX_WEAPON_LEVEL;
    state.weapons[0].cooldownTimer = 0;
    spawnEnemy(state, 'swarmer', state.player.x + 120, state.player.y);
    const { events } = stepGame(state, NO_INPUT, 1 / 60);
    assert.ok(events.some((e) => e.type === 'shot' && e.weapon === 'pulse' && e.evolved === true));
    assert.equal(state.projectiles.length, 5);
    assert.equal(state.projectiles[0].pierce, 2);
  }

  // 2. Arc Railgun -> Tesla Storm (chains across up to 6 targets + manual aim support)
  {
    const state = createGameState({ chassisId: 'phantom', seed: 12, autoAim: false });
    state.weapons[0].level = MAX_WEAPON_LEVEL;
    state.weapons[0].cooldownTimer = 0;
    // Close enemy to East (should be ignored in manual aim North)
    const eastEnemy = spawnEnemy(state, 'shieldbearer', state.player.x + 60, state.player.y);
    // Chain of 7 enemies to North
    const northEnemies = [];
    for (let i = 0; i < 7; i++) {
      northEnemies.push(spawnEnemy(state, 'shieldbearer', state.player.x, state.player.y - 120 - i * 80));
    }
    const { events } = stepGame(
      state,
      { ...NO_INPUT, aimWorld: { x: state.player.x, y: state.player.y - 200 } },
      1 / 60
    );
    assert.ok(events.some((e) => e.type === 'railgun' && e.evolved === true));
    assert.equal(eastEnemy.hp, eastEnemy.maxHp, 'manual aim railgun North must not snap to closer East enemy');
    assert.ok(northEnemies[0].hp < northEnemies[0].maxHp);
    assert.ok(state.beams[0].points.length >= 6);
  }

  // 3. Orbit Blades -> Saw Vortex (6 dual-ring blades, slices enemy bullets, scales with fireRateMult, blades initialized on unlock)
  {
    const state = createGameState({ chassisId: 'vanguard', seed: 13 });
    state.weapons[0].level = MAX_WEAPON_LEVEL;
    // Lv5 baseRadius = 92 + 4 * 10 = 132
    const foe = spawnEnemy(state, 'shieldbearer', state.player.x + 132, state.player.y);
    state.enemyBullets.push({
      id: 9001,
      x: state.player.x + 132,
      y: state.player.y,
      vx: 0,
      vy: 0,
      radius: 8,
      damage: 10,
      color: '#fff',
      life: 3,
      grazed: false,
    });
    stepGame(state, NO_INPUT, 1 / 60);
    assert.equal(state.weapons[0].blades.length, 6);
    assert.equal(state.enemyBullets.length, 0, 'evolved Saw Vortex should slice enemy bullets');
    assert.ok(foe.orbitHitTimer > 0);

    // Check fireRateMult scaling on Orbit spin & orbitHitTimer
    const stateFast = createGameState({ chassisId: 'vanguard', seed: 13 });
    stateFast.player.fireRateMult = 2.0;
    const foeFast = spawnEnemy(stateFast, 'shieldbearer', stateFast.player.x + 92, stateFast.player.y);
    stepGame(stateFast, NO_INPUT, 1 / 60);
    const stateSlow = createGameState({ chassisId: 'vanguard', seed: 13 });
    const foeSlow = spawnEnemy(stateSlow, 'shieldbearer', stateSlow.player.x + 92, stateSlow.player.y);
    stepGame(stateSlow, NO_INPUT, 1 / 60);
    assert.ok(stateFast.weapons[0].orbitAngle > stateSlow.weapons[0].orbitAngle);
    assert.ok(foeFast.orbitHitTimer < foeSlow.orbitHitTimer);

    // Check unlocking orbit via applyUpgrade initializes blades: []
    const unlockState = createGameState({ chassisId: 'interceptor', seed: 14 });
    unlockState.status = 'levelup';
    unlockState.pendingUpgrades = [{ id: 'weapon_new:orbit', kind: 'weapon_new', weaponId: 'orbit' }];
    assert.equal(applyUpgrade(unlockState, 'weapon_new:orbit'), true);
    const orbitWeapon = unlockState.weapons.find((w) => w.id === 'orbit');
    assert.ok(Array.isArray(orbitWeapon.blades));
  }

  // 4. Nova Mortar -> Solar Singularity (2 shells, manual aim clamped to range, pulls foes inward clamped, explodes)
  {
    const state = createGameState({ chassisId: 'interceptor', seed: 15, autoAim: false });
    state.weapons = [{ id: 'mortar', level: MAX_WEAPON_LEVEL, cooldownTimer: 0, orbitAngle: 0, blades: [] }];
    const farAim = { x: state.player.x + 1200, y: state.player.y };
    const { events } = stepGame(state, { ...NO_INPUT, aimWorld: farAim }, 1 / 60);
    assert.ok(events.some((e) => e.type === 'mortar_launch'));
    assert.equal(state.mortars.length, 2);
    const primaryMortar = state.mortars[0];
    assert.ok(
      Math.hypot(primaryMortar.targetX - state.player.x, primaryMortar.targetY - state.player.y) <= WEAPONS.mortar.range + 1,
      'manual mortar target must be clamped to weapon range'
    );

    // Spawn enemy near edge and near target to test Solar Singularity pull clamping and explosion
    const edgeEnemy = spawnEnemy(state, 'shieldbearer', state.arenaWidth - 10, primaryMortar.targetY);
    edgeEnemy.x = state.arenaWidth - edgeEnemy.radius - 8;
    primaryMortar.targetX = state.arenaWidth - 60;
    let exploded = false;
    for (let i = 0; i < 45; i++) {
      const r = stepGame(state, NO_INPUT, 1 / 60);
      if (r.events.some((e) => e.type === 'explosion' && e.large === true)) exploded = true;
      assert.ok(edgeEnemy.x <= state.arenaWidth - edgeEnemy.radius - 8);
    }
    assert.equal(exploded, true);
  }

  // 5. Prism Splitter -> Ricochet Prism (4 shards, 7 bounces, wall bounce)
  {
    const state = createGameState({ chassisId: 'interceptor', seed: 16, autoAim: false });
    state.weapons = [{ id: 'prism', level: MAX_WEAPON_LEVEL, cooldownTimer: 0, orbitAngle: 0, blades: [] }];
    state.player.x = state.arenaWidth - 35;
    stepGame(state, { ...NO_INPUT, aimWorld: { x: state.arenaWidth, y: state.player.y } }, 1 / 60);
    assert.equal(state.projectiles.length, 4);
    assert.equal(state.projectiles[0].bounces, 7);
    const initialBounces = state.projectiles[0].bounces;
    for (let i = 0; i < 6; i++) stepGame(state, NO_INPUT, 1 / 60);
    assert.ok(state.projectiles.some((pr) => pr.bounces < initialBounces), 'prism shard should bounce off arena wall');
  }

  // 6. Cryo Ring -> Absolute Zero (chills + shatter splinters on death)
  {
    const state = createGameState({ chassisId: 'interceptor', seed: 17 });
    state.weapons = [{ id: 'cryo', level: MAX_WEAPON_LEVEL, cooldownTimer: 0, orbitAngle: 0, blades: [] }];
    const weak = spawnEnemy(state, 'swarmer', state.player.x + 80, state.player.y);
    weak.hp = 1; // dies from cryo hit while slowTimer & shatter are set
    const sturdy = spawnEnemy(state, 'shieldbearer', state.player.x + 110, state.player.y);
    sturdy.hp = 500;
    const { events } = stepGame(state, NO_INPUT, 1 / 60);
    assert.ok(events.some((e) => e.type === 'cryo' && e.evolved === true));
    assert.ok(sturdy.slowTimer > 0);
    assert.equal(sturdy.shatter, true);
    assert.equal(state.projectiles.length, 4, 'evolved cryo kill should spawn 4 shatter splinters');
  }
});

test('all 8 enemy archetypes behave cleanly including Splitter, Shieldbearer armor, Gravity, and Loot Drone expiry', () => {
  // 1. Splitter splits into 3 mini_splitter
  {
    const state = createGameState({ seed: 21 });
    const sp = spawnEnemy(state, 'splitter', state.player.x + 120, state.player.y);
    damageEnemy(state, sp, 9999, false, state.player.x, state.player.y, []);
    const minis = state.enemies.filter((e) => e.type === 'mini_splitter');
    assert.equal(minis.length, 3);
  }

  // 2. Shieldbearer directional armor + zero-distance edge case
  {
    const state = createGameState({ seed: 22 });
    const front = spawnEnemy(state, 'shieldbearer', 500, 500);
    front.facing = 0; // facing East
    const startHpFront = front.hp;
    damageEnemy(state, front, 100, false, 600, 500, [], 'pulse'); // hit from East (front)
    assert.equal(startHpFront - front.hp, 35);

    const back = spawnEnemy(state, 'shieldbearer', 500, 700);
    back.facing = 0; // facing East
    const startHpBack = back.hp;
    damageEnemy(state, back, 100, false, 400, 700, [], 'pulse'); // hit from West (back)
    assert.equal(startHpBack - back.hp, 175);

    // Zero-distance mortar explosion must give identical neutral damage regardless of facing
    const z1 = spawnEnemy(state, 'shieldbearer', 800, 800);
    z1.facing = 0;
    const z2 = spawnEnemy(state, 'shieldbearer', 900, 800);
    z2.facing = Math.PI;
    damageEnemy(state, z1, 100, false, z1.x, z1.y, [], 'mortar');
    damageEnemy(state, z2, 100, false, z2.x, z2.y, [], 'mortar');
    assert.equal(z1.maxHp - z1.hp, 100);
    assert.equal(z2.maxHp - z2.hp, 100);
  }

  // 3. Dasher telegraph & Sniper shot
  {
    const state = createGameState({ seed: 23 });
    state.weapons = [];
    const dasher = spawnEnemy(state, 'dasher', state.player.x + 200, state.player.y);
    dasher.aiTimer = 0.01;
    stepGame(state, NO_INPUT, 1 / 60);
    assert.equal(dasher.aiState, 'windup');
    assert.ok(dasher.telegraph && dasher.telegraph.length > 0);

    const sniper = spawnEnemy(state, 'sniper', state.player.x + 320, state.player.y);
    sniper.aiTimer = 0.3;
    stepGame(state, NO_INPUT, 1 / 60);
    assert.ok(sniper.telegraph && sniper.telegraph.length > 0);
    for (let i = 0; i < 25; i++) stepGame(state, NO_INPUT, 1 / 60);
    assert.ok(state.enemyBullets.length >= 1, 'sniper should fire bullet after windup');
  }

  // 4. Loot drone expiry marks e.dead = true so same-tick weapon queries ignore it
  {
    const state = createGameState({ seed: 24 });
    state.weapons = [{ id: 'cryo', level: 1, cooldownTimer: 0, orbitAngle: 0, blades: [] }];
    const drone = spawnEnemy(state, 'loot_drone', state.player.x + 60, state.player.y);
    drone.lifeTimer = 0.005;
    drone.hp = 1;
    stepGame(state, NO_INPUT, 1 / 60);
    assert.equal(drone.dead, true, 'expired loot drone must be marked dead');
    assert.equal(state.status, 'playing', 'expired loot drone must not grant Overclock Chest on same tick');
    assert.equal(state.kills, 0);
  }
});

test('Wave 5/10/15 bosses spawn in order, emit boss_phase at <=50% HP, Singularity telegraphs slam, Hydra clamps spawns', () => {
  // Verify boss order across waves 5, 10, 15
  const bossIds = [];
  for (const waveNum of [5, 10, 15]) {
    const state = createGameState({ seed: 30 + waveNum });
    state.wave = waveNum;
    const events = [];
    updateWaveDirector(state, 1 / 60, events);
    const boss = state.enemies.find((e) => e.isBoss);
    assert.ok(boss);
    assert.equal(boss.phase, 1);
    assert.ok(events.some((e) => e.type === 'boss_spawn'));
    bossIds.push(boss.bossId);
  }
  assert.deepEqual(bossIds, ['hexa_warden', 'prism_hydra', 'singularity']);

  // Phase 1 -> 2 transition & boss_phase event + Prism Hydra edge spawn clamp
  {
    const state = createGameState({ seed: 31 });
    state.weapons = [];
    state.wave = 10; // prism_hydra
    const boss = spawnBoss(state, []);
    boss.x = state.arenaWidth - 10;
    boss.y = 10;
    boss.hp = Math.floor(boss.maxHp * 0.45);
    boss.aiTimer = 0.01;
    const { events } = stepGame(state, NO_INPUT, 1 / 60);
    assert.equal(boss.phase, 2);
    const phaseEvt = events.find((e) => e.type === 'boss_phase');
    assert.ok(phaseEvt);
    assert.equal(phaseEvt.bossId, 'prism_hydra');
    assert.equal(phaseEvt.phase, 2);
    const spawned = state.enemies.filter((e) => !e.isBoss);
    assert.ok(spawned.length >= 1);
    for (const s of spawned) {
      assert.ok(s.x >= 22 && s.x <= state.arenaWidth - 22);
      assert.ok(s.y >= 22 && s.y <= state.arenaHeight - 22);
    }
  }

  // Singularity slam windup telegraph before dashing
  {
    let observedWindup = false;
    let observedDash = false;
    // Try deterministic seeds until slam branch triggers
    for (let seed = 1; seed <= 25 && !observedWindup; seed++) {
      const state = createGameState({ seed });
      state.weapons = [];
      state.wave = 15;
      const boss = spawnBoss(state, []);
      boss.aiTimer = 0.01;
      stepGame(state, NO_INPUT, 1 / 60);
      if (boss.aiState === 'windup') {
        observedWindup = true;
        assert.ok(boss.telegraph && boss.telegraph.kind === 'slam' && boss.telegraph.width > 0);
        for (let t = 0; t < 50; t++) {
          stepGame(state, NO_INPUT, 1 / 60);
          if (boss.aiState === 'dashing') {
            observedDash = true;
            assert.equal(boss.telegraph, null);
            break;
          }
        }
      }
    }
    assert.equal(observedWindup, true, 'Singularity should enter windup with slam telegraph');
    assert.equal(observedDash, true, 'Singularity should transition from windup to dashing');
  }
});

test('level-up halts same-tick post-weapon updates, rollUpgradeChoices never duplicates, rerolls & queued level-ups work', () => {
  // 1. stepGame exits cleanly if updateWeapons triggers levelup
  {
    const state = createGameState({ seed: 41 });
    state.weapons = [{ id: 'cryo', level: 1, cooldownTimer: 0, orbitAngle: 0, blades: [] }];
    const drone = spawnEnemy(state, 'loot_drone', state.player.x + 40, state.player.y);
    drone.hp = 1;
    // Place a pickup right on top of player that would otherwise be collected by updateGemsAndPickups
    state.pickups.push({ id: 999, kind: 'med', x: state.player.x, y: state.player.y, life: 10 });
    const { events } = stepGame(state, NO_INPUT, 1 / 60);
    assert.equal(state.status, 'levelup');
    assert.ok(events.some((e) => e.type === 'levelup'));
    assert.equal(state.pickups.length, 1, 'pickups must NOT be processed on the same tick after status becomes levelup');
  }

  // 2. rollUpgradeChoices never returns duplicate IDs even in deep endless fallback
  {
    const state = createGameState({ seed: 42 });
    state.weapons = [
      { id: 'pulse', level: MAX_WEAPON_LEVEL, cooldownTimer: 0, orbitAngle: 0, blades: [] },
      { id: 'railgun', level: MAX_WEAPON_LEVEL, cooldownTimer: 0, orbitAngle: 0, blades: [] },
      { id: 'orbit', level: MAX_WEAPON_LEVEL, cooldownTimer: 0, orbitAngle: 0, blades: [] },
      { id: 'mortar', level: MAX_WEAPON_LEVEL, cooldownTimer: 0, orbitAngle: 0, blades: [] },
    ];
    for (const p of PASSIVE_UPGRADES) {
      state.passives[p.id] = p.maxStacks;
    }
    const choices = rollUpgradeChoices(state, 3);
    assert.equal(choices.length, 3);
    const ids = new Set(choices.map((c) => c.id));
    assert.equal(ids.size, 3, 'endless fallback upgrade choices must all have distinct IDs');

    // Verify endless choices apply cleanly
    state.status = 'levelup';
    state.pendingUpgrades = choices;
    const endlessChoice = choices.find((c) => c.kind === 'endless') || choices[0];
    assert.equal(applyUpgrade(state, endlessChoice.id), true);
    assert.equal(state.status, 'playing');
  }

  // 3. Reroll decrements state.rerolls and queued levelups emit levelup event
  {
    const state = createGameState({ seed: 43 });
    state.status = 'levelup';
    state.pendingLevelUps = 1;
    state.pendingUpgrades = rollUpgradeChoices(state, 3);
    const startRerolls = state.rerolls;
    assert.equal(rerollPendingUpgrades(state), true);
    assert.equal(state.rerolls, startRerolls - 1);

    const events = [];
    assert.equal(applyUpgrade(state, state.pendingUpgrades[0].id, events), true);
    assert.equal(state.status, 'levelup');
    assert.ok(events.some((e) => e.type === 'levelup'));

    state.rerolls = 0;
    assert.equal(rerollPendingUpgrades(state), false);
  }
});

test('Perfect Dodge bullet-graze caps per dash, Overdrive & Pylon obey overdriveGainMult, Swarm Surge gives 2x XP', () => {
  // 1. Bullet ring graze cap per dash
  {
    const state = createGameState({ seed: 51 });
    state.weapons = [];
    for (let k = 0; k < 12; k++) {
      const a = (k * Math.PI * 2) / 12;
      state.enemyBullets.push({
        id: 500 + k,
        x: state.player.x + Math.cos(a) * 20,
        y: state.player.y + Math.sin(a) * 20,
        vx: 0,
        vy: 0,
        radius: 6,
        damage: 10,
        color: '#fff',
        life: 4,
        grazed: false,
      });
    }
    const { events } = stepGame(state, { ...NO_INPUT, moveX: 1, dashPressed: true }, 1 / 60);
    const dodges = events.filter((e) => e.type === 'perfect_dodge');
    assert.equal(dodges.length, 1, 'single dash through bullet ring must trigger at most 1 Perfect Dodge');
    assert.equal(state.perfectDodges, 1);
    assert.equal(state.overdrive, 25);
    assert.ok(state.enemyBullets.every((b) => b.grazed === true), 'all touched bullets should be marked grazed');
  }

  // 2. Overdrive activation + Pylon gain scaling & skip when active
  {
    const state = createGameState({ seed: 52 });
    state.player.overdriveGainMult = 1.3;
    state.pylon = { x: state.player.x, y: state.player.y, radius: 86, progress: 2.99, required: 3.0, life: 10 };
    stepGame(state, NO_INPUT, 1 / 60);
    assert.equal(state.pylon, null);
    assert.ok(Math.abs(state.overdrive - 58.5) < 0.01);

    state.overdrive = 100;
    assert.equal(activateOverdrive(state, []), true);
    assert.ok(state.overdriveTimer > 0);
    assert.equal(state.overdrive, 0);

    // Pylon during active Overdrive must not accumulate meter
    state.pylon = { x: state.player.x, y: state.player.y, radius: 86, progress: 2.99, required: 3.0, life: 10 };
    stepGame(state, NO_INPUT, 1 / 60);
    assert.equal(state.overdrive, 0);
  }

  // 3. Swarm Surge XP matches DOUBLE XP VALUE banner
  {
    let surgeChecked = false;
    for (let seed = 1; seed <= 30 && !surgeChecked; seed++) {
      const state = createGameState({ seed });
      state.weapons = [];
      state.wave = 2;
      state.waveTimer = 10;
      const events = [];
      updateWaveDirector(state, 1 / 60, events);
      if (state.banner && state.banner.text === 'SWARM SURGE!') {
        surgeChecked = true;
        assert.equal(state.banner.subtext, 'DOUBLE XP VALUE');
        assert.ok(state.enemies.every((e) => e.xp === ENEMIES.swarmer.xp * 2));
      }
    }
    assert.equal(surgeChecked, true);
  }
});

test('storage.js handles corrupted JSON, out-of-range fields, and Safari Private Browsing throwing storage', () => {
  const fresh = defaultProfile();
  assert.equal(fresh.selectedChassis, 'interceptor');
  assert.deepEqual(fresh.unlockedChassis, ['interceptor']);

  // In-memory mock Storage
  const mem = new Map();
  const mockStorage = {
    getItem: (k) => (mem.has(k) ? mem.get(k) : null),
    setItem: (k, v) => mem.set(k, String(v)),
  };

  // Corrupted JSON
  mockStorage.setItem('neon_overdrive_v1', '{not valid json');
  assert.deepEqual(loadProfile(mockStorage), defaultProfile());

  // Malformed / out-of-range values
  mockStorage.setItem(
    'neon_overdrive_v1',
    JSON.stringify({
      highScore: -500,
      bestWave: Infinity,
      shards: 'invalid',
      selectedChassis: 'hacked_ship',
      unlockedChassis: ['phantom', 'nonexistent', 123],
      metaRanks: { hull: 99, core: -3, thrusters: 2.7, magnet: 'bad' },
      muted: 'yes',
      autoAim: false,
    })
  );
  const loaded = loadProfile(mockStorage);
  assert.equal(loaded.highScore, 0);
  assert.equal(loaded.bestWave, 0);
  assert.equal(loaded.shards, 0);
  assert.equal(loaded.selectedChassis, 'interceptor');
  assert.deepEqual(loaded.unlockedChassis, ['interceptor', 'phantom']);
  assert.equal(loaded.metaRanks.hull, META_UPGRADES.find((u) => u.id === 'hull').maxRank);
  assert.equal(loaded.metaRanks.core, 0);
  assert.equal(loaded.metaRanks.thrusters, 2);
  assert.equal(loaded.metaRanks.magnet, 0);
  assert.equal(loaded.muted, false);
  assert.equal(loaded.autoAim, false);

  // Valid round-trip
  loaded.shards = 250;
  loaded.selectedChassis = 'phantom';
  assert.equal(saveProfile(loaded, mockStorage), true);
  const roundTrip = loadProfile(mockStorage);
  assert.equal(roundTrip.shards, 250);
  assert.equal(roundTrip.selectedChassis, 'phantom');

  // Safari Private Browsing throwing getItem/setItem
  const throwingStorage = {
    getItem: () => {
      throw new Error('SecurityError');
    },
    setItem: () => {
      throw new Error('QuotaExceededError');
    },
  };
  assert.deepEqual(loadProfile(throwingStorage), defaultProfile());
  assert.equal(saveProfile(loaded, throwingStorage), false);
  assert.equal(saveProfile(loaded, null), false);
});

test('chassis selection and metaRanks apply exact stat scaling in createGameState', () => {
  const base = createGameState({ chassisId: 'interceptor', seed: 77, metaRanks: {} });
  const upgraded = createGameState({
    chassisId: 'interceptor',
    seed: 77,
    metaRanks: { hull: 3, core: 2, thrusters: 2, magnet: 2, greed: 2 },
  });
  assert.equal(upgraded.player.maxHp, base.player.maxHp + 45);
  assert.ok(Math.abs(upgraded.player.damageMult - base.player.damageMult * 1.16) < 1e-9);
  assert.ok(Math.abs(upgraded.player.speed - base.player.speed * 1.1) < 1e-9);
  assert.ok(Math.abs(upgraded.player.dashCooldown - base.player.dashCooldown * Math.pow(0.94, 2)) < 1e-9);
  assert.equal(upgraded.player.magnetRadius, base.player.magnetRadius + 50);
  assert.ok(Math.abs(upgraded.player.shardMult - 1.3) < 1e-9);

  const vanguard = createGameState({ chassisId: 'vanguard', seed: 78 });
  assert.equal(vanguard.weapons[0].id, 'orbit');
  assert.equal(vanguard.player.maxHp, CHASSIS.vanguard.stats.maxHp);

  const phantom = createGameState({ chassisId: 'phantom', seed: 79 });
  assert.equal(phantom.weapons[0].id, 'railgun');
  assert.equal(phantom.player.maxDashCharges, 2);
});

test('storage.js safely handles throwing globalThis.localStorage getter', () => {
  const origDesc = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    get() {
      const err = new Error('access to localStorage denied');
      err.name = 'SecurityError';
      throw err;
    },
  });

  try {
    assert.deepEqual(loadProfile(), defaultProfile());
    assert.equal(saveProfile(defaultProfile()), false);
    assert.deepEqual(loadProfile(null), defaultProfile());
    assert.equal(saveProfile(defaultProfile(), null), false);
  } finally {
    if (origDesc) {
      Object.defineProperty(globalThis, 'localStorage', origDesc);
    } else {
      delete globalThis.localStorage;
    }
  }
});

test('XP gem magnet/collection triggers levelup and halts same-tick post-levelup pickups', () => {
  const state = createGameState({ seed: 88 });
  state.weapons = [];
  const p = state.player;
  p.hp = 10;
  state.xp = state.xpToNext - 5;

  // Uncollected trailing gem (index 0) and leading gem within magnet radius (index 1, iterated first)
  state.gems.push(
    { id: 9101, x: p.x, y: p.y, value: 12, magnetized: false, color: '#39ff14' },
    { id: 9102, x: p.x + p.radius + 32, y: p.y, value: 10, magnetized: false, color: '#39ff14' }
  );
  // Overlapping med pickup that must NOT be consumed once levelup triggers on the gem
  state.pickups.push({ id: 9103, kind: 'med', x: p.x, y: p.y, life: 20 });

  // Remove index 0 briefly while verifying magnet pull on gem 9102, then re-add gem 9101 and med pickup before collection tick
  const trailingGem = state.gems.shift();
  const medPickup = state.pickups.pop();

  let leveled = false;
  let lastEvents = [];
  for (let tick = 0; tick < 15; tick++) {
    const dist = Math.hypot(state.gems[0].x - p.x, state.gems[0].y - p.y);
    if (dist <= p.radius + 14) {
      // Put trailing gem and med pickup directly on player right on the collection tick
      state.gems.unshift(trailingGem);
      state.pickups.push(medPickup);
    }
    const res = stepGame(state, NO_INPUT, 1 / 60);
    lastEvents = res.events;
    if (tick === 0) {
      assert.equal(state.gems[0].magnetized, true, 'gem inside magnetRadius must magnetize toward player');
    }
    if (state.status === 'levelup') {
      leveled = true;
      break;
    }
  }

  assert.equal(leveled, true, 'magnetized gem collection must transition state.status to levelup');
  assert.equal(state.level, 2);
  assert.ok(lastEvents.some((e) => e.type === 'xp'));
  assert.ok(lastEvents.some((e) => e.type === 'levelup' && e.level === 2));
  assert.equal(state.gems.length, 1, 'remaining gems must not be collected in same tick after levelup');
  assert.equal(state.gems[0].id, 9101);
  assert.equal(state.pickups.length, 1, 'pickups must not be consumed in same tick after gem levelup');
  assert.equal(p.hp, 10, 'player HP must remain unchanged when med pickup is halted by levelup');
});

test('wall-adjacent splitter death spawns mini_splitters strictly inside arena bounds', () => {
  const corners = [
    { x: 28, y: 28, srcX: 100, srcY: 100 },
    { x: ARENA_WIDTH - 28, y: ARENA_HEIGHT - 28, srcX: ARENA_WIDTH - 100, srcY: ARENA_HEIGHT - 100 },
  ];

  for (const c of corners) {
    const state = createGameState({ seed: 92 });
    state.weapons = [];
    const sp = spawnEnemy(state, 'splitter', c.x, c.y);
    damageEnemy(state, sp, 9999, false, c.srcX, c.srcY, []);
    const minis = state.enemies.filter((e) => e.type === 'mini_splitter');
    assert.equal(minis.length, 3);
    for (const m of minis) {
      assert.ok(
        m.x >= m.radius + 8 && m.x <= state.arenaWidth - m.radius - 8,
        `mini_splitter x=${m.x} must be clamped inside [${m.radius + 8}, ${state.arenaWidth - m.radius - 8}] immediately at spawn`
      );
      assert.ok(
        m.y >= m.radius + 8 && m.y <= state.arenaHeight - m.radius - 8,
        `mini_splitter y=${m.y} must be clamped inside [${m.radius + 8}, ${state.arenaHeight - m.radius - 8}] immediately at spawn`
      );
    }
  }
});

test('all 11 passives apply via applyUpgrade and runtime vampiric_core, chain_overload, shield_cap trigger cleanly', () => {
  const state = createGameState({ seed: 111 });
  state.weapons = [];
  const p = state.player;
  p.hp = 50;

  for (const passive of PASSIVE_UPGRADES) {
    state.status = 'levelup';
    state.pendingUpgrades = [{ id: `passive:${passive.id}`, kind: 'passive', passiveId: passive.id }];
    assert.equal(applyUpgrade(state, `passive:${passive.id}`), true, `applyUpgrade should apply ${passive.id}`);
    assert.equal(state.passives[passive.id], 1, `${passive.id} stack count should be 1`);
  }

  // shield_cap absorbs lethal hit
  p.shieldReady = true;
  const hpBeforeShield = p.hp;
  const shieldEvents = [];
  const tookDmg = damagePlayer(state, 999, shieldEvents);
  assert.equal(tookDmg, false);
  assert.equal(p.hp, hpBeforeShield);
  assert.equal(p.shieldReady, false);
  assert.ok(shieldEvents.some((e) => e.type === 'shield_block'));

  // vampiric_core heals on every 10th kill
  p.invulnTimer = 0;
  p.hp = 40;
  state.kills = 9;
  const fodder = spawnEnemy(state, 'swarmer', p.x + 120, p.y);
  damageEnemy(state, fodder, 9999, false, p.x, p.y, []);
  assert.equal(state.kills, 10);
  assert.equal(p.hp, 42, 'vampiric_core Lv1 should heal +2 HP on 10th kill');

  // chain_overload damages neighboring enemy on death
  const primary = spawnEnemy(state, 'swarmer', 900, 900);
  const neighbor = spawnEnemy(state, 'shieldbearer', 940, 900);
  const neighborStartHp = neighbor.hp;
  state.enemyGrid.clear();
  state.enemyGrid.insert(primary);
  state.enemyGrid.insert(neighbor);
  damageEnemy(state, primary, 9999, false, 800, 900, []);
  assert.ok(neighbor.hp < neighborStartHp, 'chain_overload explosion should damage neighboring enemy');
});

test('Wave 20+ endlessScale scales boss HP, damage, and score', () => {
  const s15 = createGameState({ seed: 120 });
  s15.wave = 15; // tier 2 -> endlessScale = 1.0
  const b15 = spawnBoss(s15, []);
  assert.equal(b15.bossId, 'singularity');
  assert.equal(b15.maxHp, BOSSES.singularity.hp);

  const s20 = createGameState({ seed: 120 });
  s20.wave = 20; // tier 3 -> endlessScale = 1.55
  const b20 = spawnBoss(s20, []);
  assert.equal(b20.bossId, 'hexa_warden');
  assert.equal(b20.maxHp, Math.round(BOSSES.hexa_warden.hp * 1.55));
  assert.equal(b20.damage, Math.round(BOSSES.hexa_warden.damage * 1.55));
  assert.equal(b20.score, Math.round(BOSSES.hexa_warden.score * 1.55));
});

test('stepGame guards extreme dt (0, NaN, -0.1, 100) and keeps shockwave radius finite and >= 0', () => {
  for (const badDt of [0, Number.NaN, -0.1]) {
    const state = createGameState({ seed: 130 });
    state.weapons = [];
    const startX = state.player.x;
    const startWaveTimer = state.waveTimer;
    state.shockwaves.push({
      x: 500,
      y: 500,
      radius: 20,
      maxRadius: 100,
      color: '#00f5ff',
      life: 0.3,
      maxLife: 0.3,
      lineWidth: 4,
    });
    stepGame(state, { ...NO_INPUT, moveX: 1, moveY: 0 }, badDt);
    assert.equal(state.time, 0, `time must remain 0 for dt=${badDt}`);
    assert.equal(state.player.x, startX, `player.x must remain unchanged for dt=${badDt}`);
    assert.equal(state.waveTimer, startWaveTimer, `waveTimer must remain unchanged for dt=${badDt}`);
    assert.ok(Number.isFinite(state.shockwaves[0].radius) && state.shockwaves[0].radius >= 0);
  }

  // dt = 100 clamps to 0.05
  const clamped = createGameState({ seed: 131 });
  stepGame(clamped, NO_INPUT, 100);
  assert.ok(Math.abs(clamped.time - 0.05) < 1e-9);
});

test('boss-kill Lv5 evolution banner is preserved across advanceWave', () => {
  const state = createGameState({ seed: 140 });
  state.wave = 5;
  state.bossSpawnedForWave = true;
  state.weapons = [{ id: 'pulse', level: MAX_WEAPON_LEVEL - 1, cooldownTimer: 1, orbitAngle: 0, blades: [] }];
  const boss = spawnBoss(state, []);
  damageEnemy(state, boss, 999999, true, state.player.x, state.player.y, []);
  assert.equal(state.status, 'levelup');

  state.pendingUpgrades = [{ id: 'weapon_up:pulse', kind: 'weapon_upgrade', weaponId: 'pulse' }];
  assert.equal(applyUpgrade(state, 'weapon_up:pulse'), true);
  assert.equal(state.banner?.text, `${WEAPONS.pulse.evolvedName} EVOLVED!`);
  assert.equal(state.banner?.priority, true);

  for (let i = 0; i < 12; i++) {
    stepGame(state, NO_INPUT, 1 / 60);
  }
  assert.equal(state.wave, 6);
  assert.equal(state.banner?.text, `${WEAPONS.pulse.evolvedName} EVOLVED!`);
});

test('endless:overclock_charge is reachable when upgrade pool is exhausted', () => {
  const state = createGameState({ seed: 150 });
  state.weapons = [
    { id: 'pulse', level: MAX_WEAPON_LEVEL, cooldownTimer: 0, orbitAngle: 0, blades: [] },
    { id: 'railgun', level: MAX_WEAPON_LEVEL, cooldownTimer: 0, orbitAngle: 0, blades: [] },
    { id: 'orbit', level: MAX_WEAPON_LEVEL, cooldownTimer: 0, orbitAngle: 0, blades: [] },
    { id: 'mortar', level: MAX_WEAPON_LEVEL, cooldownTimer: 0, orbitAngle: 0, blades: [] },
  ];
  for (const p of PASSIVE_UPGRADES) {
    state.passives[p.id] = p.maxStacks;
  }

  let sawCharge = false;
  for (let i = 0; i < 40; i++) {
    const choices = rollUpgradeChoices(state, 3);
    assert.equal(choices.length, 3);
    if (choices.some((c) => c.id === 'endless:overclock_charge')) {
      sawCharge = true;
      break;
    }
  }
  assert.equal(sawCharge, true, 'endless:overclock_charge must be reachable in endless fallback rolls');
});

test('state.gems consolidates oldest unmagnetized gems above 250 while preserving total XP', () => {
  const state = createGameState({ seed: 160 });
  state.weapons = [];
  let expectedXp = 0;
  for (let i = 0; i < 280; i++) {
    const value = 5 + (i % 7);
    expectedXp += value;
    state.gems.push({
      id: ++state.nextId,
      x: 100 + (i % 10) * 15,
      y: 100 + Math.floor(i / 10) * 15,
      value,
      magnetized: false,
      color: '#39ff14',
    });
  }

  stepGame(state, NO_INPUT, 1 / 60);
  assert.ok(state.gems.length <= 250, `Expected gems.length <= 250, got ${state.gems.length}`);
  const actualXp = state.gems.reduce((sum, g) => sum + g.value, 0);
  assert.equal(actualXp, expectedXp, 'gem consolidation must preserve exact total XP');
});

test('edge-triggered dashPressed and overdrivePressed during hitstop execute immediately once hitstop expires', () => {
  const state = createGameState({ chassisId: 'phantom', seed: 170 });
  state.weapons = [];
  state.hitstop = 0.04; // ~2.4 frames at 1/60s
  state.overdrive = 100;
  const startCharges = state.player.dashCharges;

  // Tick 1 (during hitstop): press dash downward and overdrive
  const tick1 = stepGame(
    state,
    { ...NO_INPUT, moveX: 0, moveY: 1, dashPressed: true, overdrivePressed: true },
    1 / 60
  );
  assert.equal(tick1.events.length, 0, 'hitstop tick must defer dash/overdrive execution');
  assert.equal(state.player.dashCharges, startCharges);
  assert.equal(state.overdrive, 100);
  assert.equal(state.overdriveTimer, 0);
  assert.ok(state.hitstop > 0);

  // Tick 2 (still in hitstop): NO_INPUT
  const tick2 = stepGame(state, NO_INPUT, 1 / 60);
  assert.equal(tick2.events.length, 0, 'second hitstop tick still counts down hitstop');
  assert.equal(state.player.dashCharges, startCharges);
  assert.equal(state.overdrive, 100);

  // Tick 3 (hitstop reaches 0 on this tick and finishes freeze)
  const tick3 = stepGame(state, NO_INPUT, 1 / 60);
  assert.equal(state.hitstop, 0);
  assert.equal(tick3.events.length, 0, 'final hitstop countdown tick still completes hitstop freeze');

  // Tick 4 (first post-hitstop tick): queued overdrive and dash must fire immediately
  const tick4 = stepGame(state, NO_INPUT, 1 / 60);
  assert.ok(tick4.events.some((e) => e.type === 'overdrive'), 'queued overdrive must trigger after hitstop');
  assert.ok(tick4.events.some((e) => e.type === 'dash'), 'queued dash must trigger after hitstop');
  assert.equal(state.overdrive, 0);
  assert.ok(state.overdriveTimer > 0);
  assert.equal(state.player.dashCharges, startCharges - 1);
  assert.ok(state.player.dashTimer > 0);
  assert.ok(state.player.dashDirY > 0.9, 'buffered dash direction must be preserved');
});



