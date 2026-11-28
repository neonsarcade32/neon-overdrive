// Weighted upgrade generation (weapon unlocks, rank-ups, Lv5 evolutions, passives) and application.

import { MAX_WEAPON_LEVEL, MAX_WEAPON_SLOTS, PASSIVE_UPGRADES, WEAPONS } from '../data/catalog.js';

const RARITY_WEIGHTS = {
  common: 55,
  rare: 30,
  epic: 14,
  overclock: 18, // Evolutions & overclock perks feel exciting when eligible
};

export function getCandidateUpgrades(state) {
  const candidates = [];
  const ownedIds = new Set(state.weapons.map((w) => w.id));

  // 1. Existing weapons that can rank up (Lv5 triggers Evolution!)
  for (const weapon of state.weapons) {
    if (weapon.level >= MAX_WEAPON_LEVEL) continue;
    const def = WEAPONS[weapon.id];
    const nextLevel = weapon.level + 1;
    const isEvo = nextLevel === MAX_WEAPON_LEVEL;
    candidates.push({
      id: `weapon_up:${weapon.id}`,
      kind: 'weapon_upgrade',
      weaponId: weapon.id,
      name: isEvo ? `${def.evolvedName} ★` : `${def.name} LV.${nextLevel}`,
      desc: isEvo
        ? def.evolvedDesc
        : `Upgrade ${def.name} to Lv.${nextLevel} (+damage, faster cycle, stronger pattern).`,
      rarity: isEvo ? 'overclock' : nextLevel >= 4 ? 'epic' : 'rare',
      tag: isEvo ? 'EVOLUTION' : 'WEAPON UP',
      color: def.color,
      weight: isEvo ? 42 : 28,
    });
  }

  // 2. New weapon unlocks if player has free slots
  if (state.weapons.length < MAX_WEAPON_SLOTS) {
    for (const def of Object.values(WEAPONS)) {
      if (ownedIds.has(def.id)) continue;
      candidates.push({
        id: `weapon_new:${def.id}`,
        kind: 'weapon_new',
        weaponId: def.id,
        name: def.name,
        desc: `NEW WEAPON: ${def.desc}`,
        rarity: 'rare',
        tag: 'NEW WEAPON',
        color: def.color,
        weight: state.weapons.length < 2 ? 36 : 22,
      });
    }
  }

  // 3. Passive & synergy upgrades
  for (const passive of PASSIVE_UPGRADES) {
    const current = state.passives[passive.id] || 0;
    if (current >= passive.maxStacks) continue;
    // Skip Nano Repair if at full HP unless pool is tiny
    if (passive.id === 'nano_repair' && state.player.hp >= state.player.maxHp * 0.96) continue;
    candidates.push({
      id: `passive:${passive.id}`,
      kind: 'passive',
      passiveId: passive.id,
      name: current > 0 && passive.maxStacks < 50 ? `${passive.name} +${current + 1}` : passive.name,
      desc: passive.desc,
      rarity: passive.rarity,
      tag: passive.tag,
      weight: RARITY_WEIGHTS[passive.rarity] || 20,
    });
  }

  return candidates;
}

export function rollUpgradeChoices(state, count = 3) {
  const pool = getCandidateUpgrades(state);
  const picked = [];
  const available = [...pool];

  while (picked.length < count && available.length > 0) {
    let totalWeight = 0;
    for (const c of available) totalWeight += c.weight;
    let roll = state.rng.next() * totalWeight;
    let chosenIdx = available.length - 1;
    for (let i = 0; i < available.length; i++) {
      roll -= available[i].weight;
      if (roll <= 0) {
        chosenIdx = i;
        break;
      }
    }
    picked.push(available[chosenIdx]);
    available.splice(chosenIdx, 1);
  }

  // Fallback if everything maxed out in deep endless — never emit duplicate IDs
  const pickedIds = new Set(picked.map((c) => c.id));
  const endlessFallbacks = [
    {
      id: 'passive:nano_repair',
      kind: 'passive',
      passiveId: 'nano_repair',
      name: 'OVERCLOCK REPAIR',
      desc: 'Restore 45% Max HP immediately & +10 Max HP.',
      rarity: 'overclock',
      tag: 'ENDLESS',
      weight: 10,
    },
    {
      id: 'endless:overclock_surge',
      kind: 'endless',
      bonusType: 'damage',
      name: 'OVERCLOCK SURGE',
      desc: '+8% Global Damage & +500 Score Bonus.',
      rarity: 'overclock',
      tag: 'ENDLESS',
      weight: 10,
    },
    {
      id: 'endless:overclock_velocity',
      kind: 'endless',
      bonusType: 'speed',
      name: 'OVERCLOCK VELOCITY',
      desc: '+6% Fire Rate & +5% Move Speed.',
      rarity: 'overclock',
      tag: 'ENDLESS',
      weight: 10,
    },
    {
      id: 'endless:overclock_charge',
      kind: 'endless',
      bonusType: 'overdrive',
      name: 'OVERCLOCK CHARGE',
      desc: '+50% Overdrive Meter & +1 Reroll.',
      rarity: 'overclock',
      tag: 'ENDLESS',
      weight: 10,
    },
  ];
  for (let i = endlessFallbacks.length - 1; i > 0; i--) {
    const j = Math.floor(state.rng.next() * (i + 1));
    const tmp = endlessFallbacks[i];
    endlessFallbacks[i] = endlessFallbacks[j];
    endlessFallbacks[j] = tmp;
  }
  for (const fb of endlessFallbacks) {
    if (picked.length >= count) break;
    if (!pickedIds.has(fb.id)) {
      pickedIds.add(fb.id);
      picked.push(fb);
    }
  }

  return picked;
}

export function applyUpgrade(state, choiceId, events = null) {
  const choice = state.pendingUpgrades.find((c) => c.id === choiceId);
  if (!choice) return false;

  const p = state.player;
  if (choice.kind === 'weapon_new') {
    if (state.weapons.length < MAX_WEAPON_SLOTS && !state.weapons.some((w) => w.id === choice.weaponId)) {
      state.weapons.push({
        id: choice.weaponId,
        level: 1,
        cooldownTimer: 0.05,
        orbitAngle: 0,
        blades: [],
      });
    }
  } else if (choice.kind === 'weapon_upgrade') {
    const weapon = state.weapons.find((w) => w.id === choice.weaponId);
    if (weapon && weapon.level < MAX_WEAPON_LEVEL) {
      weapon.level += 1;
      if (weapon.level === MAX_WEAPON_LEVEL) {
        state.banner = {
          text: `${WEAPONS[weapon.id].evolvedName} EVOLVED!`,
          color: '#ffe600',
          timer: 2.6,
          priority: true,
        };
      }
    }
  } else if (choice.kind === 'endless') {
    if (choice.bonusType === 'damage') {
      p.damageMult *= 1.08;
      state.score += 500;
    } else if (choice.bonusType === 'speed') {
      p.fireRateMult *= 1.06;
      p.speed *= 1.05;
    } else if (choice.bonusType === 'overdrive') {
      if (state.overdriveTimer <= 0) {
        state.overdrive = Math.min(100, state.overdrive + 50);
      }
      state.rerolls += 1;
    }
  } else if (choice.kind === 'passive') {
    const pid = choice.passiveId;
    state.passives[pid] = (state.passives[pid] || 0) + 1;
    switch (pid) {
      case 'rapid_fire':
        p.fireRateMult *= 1.15;
        break;
      case 'high_voltage':
        p.damageMult *= 1.18;
        break;
      case 'crit_surge':
        p.critChance = Math.min(0.85, p.critChance + 0.1);
        p.critMult += 0.3;
        break;
      case 'twin_engines':
        p.maxDashCharges += 1;
        p.dashCharges = Math.min(p.maxDashCharges, p.dashCharges + 1);
        p.speed *= 1.1;
        p.dashCooldown *= 0.88;
        break;
      case 'vampiric_core':
        p.maxHp += 20;
        p.hp = Math.min(p.maxHp, p.hp + 20);
        break;
      case 'shield_cap':
        p.shieldReady = true;
        p.shieldTimer = 0;
        break;
      case 'overdrive_amp':
        p.overdriveGainMult *= 1.3;
        p.overdriveDuration += 1.8;
        break;
      case 'nano_repair':
        p.maxHp += 10;
        p.hp = Math.min(p.maxHp, p.hp + Math.round(p.maxHp * 0.45));
        break;
      case 'magnet_surge':
        p.magnetRadius *= 1.45;
        p.xpMult *= 1.15;
        break;
      default:
        break;
    }
  }

  state.pendingUpgrades = [];
  if (state.pendingLevelUps > 0) {
    state.pendingLevelUps -= 1;
    state.pendingUpgrades = rollUpgradeChoices(state, 3);
    state.status = 'levelup';
    const evt = { type: 'levelup', level: state.level };
    if (Array.isArray(events)) {
      events.push(evt);
    } else {
      state.pendingLevelUpEvent = evt;
    }
  } else {
    state.status = 'playing';
    state.pendingLevelUpEvent = null;
  }
  return true;
}

export function rerollPendingUpgrades(state) {
  if (state.status !== 'levelup' || state.rerolls <= 0) return false;
  state.rerolls -= 1;
  state.pendingUpgrades = rollUpgradeChoices(state, 3);
  return true;
}
