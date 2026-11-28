// Safe localStorage wrapper with Safari Private Mode fallback and defensive schema validation.

import { CHASSIS, META_UPGRADES } from './data/catalog.js';

const STORAGE_KEY = 'neon_overdrive_v1';

export function defaultProfile() {
  return {
    highScore: 0,
    bestWave: 0,
    bestCombo: 0,
    totalKills: 0,
    bossesSlain: 0,
    shards: 0,
    selectedChassis: 'interceptor',
    unlockedChassis: ['interceptor'],
    metaRanks: {
      hull: 0,
      core: 0,
      thrusters: 0,
      magnet: 0,
      greed: 0,
    },
    muted: false,
    musicMuted: false,
    autoAim: true,
  };
}

function nonNegInt(value, fallback = 0) {
  return typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.floor(value)) : fallback;
}

function sanitizeProfile(parsed) {
  const base = defaultProfile();
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return base;

  const unlockedSet = new Set(['interceptor']);
  if (Array.isArray(parsed.unlockedChassis)) {
    for (const id of parsed.unlockedChassis) {
      if (typeof id === 'string' && Object.prototype.hasOwnProperty.call(CHASSIS, id)) {
        unlockedSet.add(id);
      }
    }
  }
  const unlockedChassis = Array.from(unlockedSet);
  const selectedChassis =
    typeof parsed.selectedChassis === 'string' && unlockedSet.has(parsed.selectedChassis)
      ? parsed.selectedChassis
      : base.selectedChassis;

  const metaRanks = { ...base.metaRanks };
  const rawRanks = parsed.metaRanks && typeof parsed.metaRanks === 'object' && !Array.isArray(parsed.metaRanks)
    ? parsed.metaRanks
    : {};
  for (const upg of META_UPGRADES) {
    const raw = rawRanks[upg.id];
    const num = typeof raw === 'number' && Number.isFinite(raw) ? Math.floor(raw) : 0;
    metaRanks[upg.id] = Math.max(0, Math.min(upg.maxRank, num));
  }

  return {
    highScore: nonNegInt(parsed.highScore, base.highScore),
    bestWave: nonNegInt(parsed.bestWave, base.bestWave),
    bestCombo: nonNegInt(parsed.bestCombo, base.bestCombo),
    totalKills: nonNegInt(parsed.totalKills, base.totalKills),
    bossesSlain: nonNegInt(parsed.bossesSlain, base.bossesSlain),
    shards: nonNegInt(parsed.shards, base.shards),
    selectedChassis,
    unlockedChassis,
    metaRanks,
    muted: typeof parsed.muted === 'boolean' ? parsed.muted : base.muted,
    musicMuted: typeof parsed.musicMuted === 'boolean' ? parsed.musicMuted : base.musicMuted,
    autoAim: typeof parsed.autoAim === 'boolean' ? parsed.autoAim : base.autoAim,
  };
}

export function loadProfile(storage = undefined) {
  const base = defaultProfile();
  try {
    const targetStorage = storage === undefined ? globalThis.localStorage : storage;
    if (!targetStorage || typeof targetStorage.getItem !== 'function') return base;
    const raw = targetStorage.getItem(STORAGE_KEY);
    if (!raw) return base;
    return sanitizeProfile(JSON.parse(raw));
  } catch {
    return base;
  }
}

export function saveProfile(profile, storage = undefined) {
  try {
    const targetStorage = storage === undefined ? globalThis.localStorage : storage;
    if (!targetStorage || typeof targetStorage.setItem !== 'function') return false;
    targetStorage.setItem(STORAGE_KEY, JSON.stringify(sanitizeProfile(profile)));
    return true;
  } catch {
    return false;
  }
}
