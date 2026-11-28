// NEON OVERDRIVE — Zero-build ES Module Web Shell, Fixed-Timestep Loop & UI Controller

import { CHASSIS, META_UPGRADES, RARITY_COLORS, WEAPONS } from './data/catalog.js';
import { createGameState, stepGame } from './sim/engine.js';
import { applyUpgrade, rerollPendingUpgrades } from './sim/upgrades.js';
import { loadProfile, saveProfile } from './storage.js';
import { createRenderer } from './render/canvas.js';
import { createAudio } from './audio/synth.js';
import { createInputController } from './input/controller.js';

const FIXED_DT = 1 / 60;
const MAX_FRAME_DT = 0.05;
const MAX_SUBSTEPS = 4;
const HUD_INTERVAL_MS = 50;

const canvas = document.getElementById('game');
const hudEl = document.getElementById('hud');
const hudHpEl = document.getElementById('hud-hp');
const hudHpBarEl = document.getElementById('hud-hp-bar');
const hudXpEl = document.getElementById('hud-xp');
const hudXpBarEl = document.getElementById('hud-xp-bar');
const hudLevelEl = document.getElementById('hud-level');
const hudWaveEl = document.getElementById('hud-wave');
const hudTimerEl = document.getElementById('hud-timer');
const hudScoreEl = document.getElementById('hud-score');
const hudComboEl = document.getElementById('hud-combo');
const hudOverdriveEl = document.getElementById('hud-overdrive');
const hudOverdriveBarEl = document.getElementById('hud-overdrive-bar');
const hudShardsEl = document.getElementById('hud-shards');
const hudBossEl = document.getElementById('hud-boss');
const hudBossNameEl = document.getElementById('hud-boss-name');
const hudBossHpBarEl = document.getElementById('hud-boss-hp-bar');

const btnAim = document.getElementById('btn-aim');
const btnMuteSfx = document.getElementById('btn-mute-sfx');
const btnMuteMusic = document.getElementById('btn-mute-music');
const btnPause = document.getElementById('btn-pause');

const touchControlsEl = document.getElementById('touch-controls');
const touchDashBtn = document.getElementById('touch-dash');
const touchOverdriveBtn = document.getElementById('touch-overdrive');
const touchPauseBtn = document.getElementById('touch-pause');

const hangarModal = document.getElementById('hangar-modal');
const hangarHighScoreEl = document.getElementById('hangar-high-score');
const hangarBestWaveEl = document.getElementById('hangar-best-wave');
const hangarShardsEl = document.getElementById('hangar-shards');
const chassisListEl = document.getElementById('chassis-list');
const armoryListEl = document.getElementById('armory-list');
const btnPlay = document.getElementById('btn-play');

const levelupModal = document.getElementById('levelup-modal');
const upgradeCardsEl = document.getElementById('upgrade-cards');
const btnReroll = document.getElementById('btn-reroll');

const pauseModal = document.getElementById('pause-modal');
const btnResume = document.getElementById('btn-resume');
const btnRestartPause = document.getElementById('btn-restart-pause');
const btnHangarPause = document.getElementById('btn-hangar-pause');

const gameoverModal = document.getElementById('gameover-modal');
const gameoverStatsEl = document.getElementById('gameover-stats');
const gameoverShardsEl = document.getElementById('gameover-shards');
const btnRetry = document.getElementById('btn-retry');
const btnHangarGameover = document.getElementById('btn-hangar-gameover');

let profile = loadProfile();
let screen = 'hangar'; // 'hangar' | 'playing' | 'levelup' | 'paused' | 'gameover'
let runPersisted = false;
let touchDashQueued = false;
let touchOverdriveQueued = false;
let viewport = { width: 1024, height: 768, zoom: 1 };

let state = createGameState({
  chassisId: profile.selectedChassis,
  metaRanks: profile.metaRanks,
  autoAim: profile.autoAim,
});

const renderer = createRenderer(canvas);
const audio = createAudio({
  muted: profile.muted,
  musicMuted: profile.musicMuted,
});
const input = createInputController({
  canvas,
  onAction: handleAction,
});

const hudCache = Object.create(null);
function setCachedText(key, el, text) {
  if (hudCache[key] !== text) {
    hudCache[key] = text;
    el.textContent = text;
  }
}
function setCachedWidth(key, el, pct) {
  const val = `${pct.toFixed(1)}%`;
  if (hudCache[key] !== val) {
    hudCache[key] = val;
    el.style.width = val;
  }
}

function syncViewport() {
  const vv = window.visualViewport;
  const w = Math.max(1, Math.round(vv?.width || window.innerWidth || 1024));
  const h = Math.max(1, Math.round(vv?.height || window.innerHeight || 768));
  const dpr = window.devicePixelRatio || 1;
  viewport = { width: w, height: h, zoom: 1 };
  renderer.resize(w, h, dpr);
}

function flushPendingInputs() {
  input.getFrameInput(state.camera, viewport);
  input.consumeEdgeActions();
  touchDashQueued = false;
  touchOverdriveQueued = false;
}

function syncHudControls() {
  const aimText = state.autoAim ? 'AUTO' : 'MANUAL';
  setCachedText('aim', btnAim, aimText);

  const sfxText = profile.muted ? 'SFX OFF' : 'SFX ON';
  setCachedText('sfx', btnMuteSfx, sfxText);
  btnMuteSfx.setAttribute('aria-pressed', String(profile.muted));

  const bgmText = profile.musicMuted ? 'BGM OFF' : 'BGM ON';
  setCachedText('bgm', btnMuteMusic, bgmText);
  btnMuteMusic.setAttribute('aria-pressed', String(profile.musicMuted));
}

function updateHud(force = false, nowMs = 0) {
  if (!force && nowMs - (hudCache._lastMs || 0) < HUD_INTERVAL_MS) return;
  hudCache._lastMs = nowMs;

  const p = state.player;
  const hpCeil = Math.max(0, Math.ceil(p.hp));
  const hpMax = Math.max(1, Math.round(p.maxHp));
  setCachedText('hp', hudHpEl, `${hpCeil} / ${hpMax}`);
  setCachedWidth('hpBar', hudHpBarEl, Math.max(0, Math.min(100, (p.hp / hpMax) * 100)));

  const xpNext = Math.max(1, state.xpToNext);
  setCachedText('xp', hudXpEl, `${state.xp} / ${xpNext}`);
  setCachedWidth('xpBar', hudXpBarEl, Math.max(0, Math.min(100, (state.xp / xpNext) * 100)));

  setCachedText('level', hudLevelEl, `LV ${state.level}`);
  setCachedText('wave', hudWaveEl, `WAVE ${state.wave}`);

  const isBossWave = state.wave % 5 === 0;
  const timerStr = isBossWave ? 'BOSS' : `${Math.max(0, state.waveTimer).toFixed(1)}s`;
  setCachedText('timer', hudTimerEl, timerStr);

  setCachedText('score', hudScoreEl, `${state.score}`);
  const mult = Math.max(1, Math.min(10, 1 + Math.floor(state.combo / 5)));
  setCachedText('combo', hudComboEl, `x${mult} (${state.combo})`);
  setCachedText('shards', hudShardsEl, `${profile.shards}`);

  const odActive = state.overdriveTimer > 0;
  const odReady = !odActive && state.overdrive >= 100;
  const odText = odActive
    ? `ACTIVE (${state.overdriveTimer.toFixed(1)}s)`
    : `${Math.floor(state.overdrive)}%`;
  const odPct = odActive
    ? Math.max(0, Math.min(100, (state.overdriveTimer / Math.max(0.1, p.overdriveDuration)) * 100))
    : Math.max(0, Math.min(100, state.overdrive));
  setCachedText('od', hudOverdriveEl, odText);
  setCachedWidth('odBar', hudOverdriveBarEl, odPct);
  hudOverdriveEl.classList.toggle('ready', odReady);
  touchOverdriveBtn.classList.toggle('ready', odReady);

  const boss =
    state.activeBossId != null
      ? state.enemies.find((e) => e.id === state.activeBossId && !e.dead)
      : null;
  if (boss) {
    hudBossEl.classList.remove('hidden');
    const phaseTag = (boss.phase || 1) >= 2 ? ' [PHASE 2]' : '';
    setCachedText('bossName', hudBossNameEl, `${boss.name || 'BOSS'}${phaseTag}`);
    setCachedWidth('bossHp', hudBossHpBarEl, Math.max(0, Math.min(100, (boss.hp / Math.max(1, boss.maxHp)) * 100)));
  } else {
    hudBossEl.classList.add('hidden');
  }

  syncHudControls();
}

function showScreen(nextScreen) {
  screen = nextScreen;
  hangarModal.classList.toggle('hidden', screen !== 'hangar');
  levelupModal.classList.toggle('hidden', screen !== 'levelup');
  pauseModal.classList.toggle('hidden', screen !== 'paused');
  gameoverModal.classList.toggle('hidden', screen !== 'gameover');
  hudEl.classList.toggle('hidden', screen === 'hangar');
  touchControlsEl.classList.toggle('hidden', !(screen === 'playing' && input.isTouchActive()));
}

function renderHangar() {
  hangarHighScoreEl.textContent = String(profile.highScore);
  hangarBestWaveEl.textContent = String(profile.bestWave);
  hangarShardsEl.textContent = String(profile.shards);

  chassisListEl.replaceChildren();
  for (const c of Object.values(CHASSIS)) {
    const unlocked = profile.unlockedChassis.includes(c.id);
    const selected = unlocked && profile.selectedChassis === c.id;
    const affordable = !unlocked && profile.shards >= c.cost;
    const weaponDef = WEAPONS[c.weapon];

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'chassis-card';
    btn.dataset.chassisId = c.id;
    btn.dataset.unlocked = String(unlocked);
    btn.dataset.locked = String(!unlocked);
    btn.dataset.selected = String(selected);
    btn.setAttribute('aria-pressed', String(selected));
    btn.style.setProperty('--chassis-color', c.color);

    if (selected) btn.classList.add('selected');
    if (!unlocked) {
      btn.classList.add('locked');
      if (affordable) btn.classList.add('affordable');
      else btn.setAttribute('aria-disabled', 'true');
    }

    const top = document.createElement('div');
    top.className = 'chassis-top';

    const nameEl = document.createElement('span');
    nameEl.className = 'chassis-name';
    nameEl.textContent = c.name;

    const badgeEl = document.createElement('span');
    badgeEl.className = 'chassis-badge';
    badgeEl.textContent = selected
      ? 'SELECTED'
      : unlocked
        ? 'OWNED'
        : `LOCKED · ${c.cost}`;

    top.append(nameEl, badgeEl);

    const weaponEl = document.createElement('div');
    weaponEl.className = 'chassis-weapon';
    weaponEl.textContent = `WEAPON: ${weaponDef ? weaponDef.name : c.weapon.toUpperCase()}`;

    const descEl = document.createElement('p');
    descEl.className = 'chassis-desc';
    descEl.textContent = c.tagline;

    const statsEl = document.createElement('div');
    statsEl.className = 'chassis-stats';
    statsEl.textContent = `HP ${c.stats.maxHp} · SPD ${c.stats.speed} · DASH ${c.stats.dashCharges}`;

    btn.append(top, weaponEl, descEl, statsEl);
    btn.addEventListener('click', () => {
      audio.unlock();
      btn.blur();
      if (profile.unlockedChassis.includes(c.id)) {
        profile.selectedChassis = c.id;
        saveProfile(profile);
        renderHangar();
        return;
      }
      if (profile.shards >= c.cost) {
        profile.shards -= c.cost;
        profile.unlockedChassis = [...profile.unlockedChassis, c.id];
        profile.selectedChassis = c.id;
        saveProfile(profile);
        renderHangar();
      }
    });

    chassisListEl.appendChild(btn);
  }

  armoryListEl.replaceChildren();
  for (const upg of META_UPGRADES) {
    const rank = profile.metaRanks[upg.id] || 0;
    const isMax = rank >= upg.maxRank;
    const cost = upg.baseCost + rank * upg.costStep;
    const affordable = !isMax && profile.shards >= cost;

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'armory-item';
    btn.dataset.metaId = upg.id;
    btn.disabled = isMax || !affordable;
    if (isMax || !affordable) {
      btn.classList.add('locked');
      btn.setAttribute('aria-disabled', 'true');
    }

    const top = document.createElement('div');
    top.className = 'armory-top';

    const nameEl = document.createElement('span');
    nameEl.textContent = upg.name;

    const rankEl = document.createElement('span');
    rankEl.className = 'armory-rank';
    rankEl.textContent = `${rank}/${upg.maxRank}`;

    top.append(nameEl, rankEl);

    const descEl = document.createElement('div');
    descEl.className = 'armory-desc';
    descEl.textContent = upg.desc;

    const costEl = document.createElement('div');
    costEl.className = 'armory-cost';
    costEl.textContent = isMax ? 'MAXED' : `${cost} SHARDS`;

    btn.append(top, descEl, costEl);
    btn.addEventListener('click', () => {
      audio.unlock();
      btn.blur();
      const curRank = profile.metaRanks[upg.id] || 0;
      const curCost = upg.baseCost + curRank * upg.costStep;
      if (curRank < upg.maxRank && profile.shards >= curCost) {
        profile.shards -= curCost;
        profile.metaRanks = { ...profile.metaRanks, [upg.id]: curRank + 1 };
        saveProfile(profile);
        renderHangar();
      }
    });

    armoryListEl.appendChild(btn);
  }
}

function renderUpgradeCards() {
  upgradeCardsEl.replaceChildren();
  state.pendingUpgrades.forEach((choice, idx) => {
    const rarity = choice.rarity || 'common';
    const accent = choice.color || RARITY_COLORS[rarity] || '#00f5ff';

    const card = document.createElement('button');
    card.type = 'button';
    card.className = `upgrade-card rarity-${rarity}`;
    card.dataset.upgradeIndex = String(idx);
    card.style.setProperty('--card-accent', accent);

    const meta = document.createElement('div');
    meta.className = 'card-meta';

    const tagEl = document.createElement('span');
    tagEl.className = 'card-tag';
    tagEl.textContent = choice.tag || rarity.toUpperCase();

    const keyEl = document.createElement('span');
    keyEl.className = 'card-key';
    keyEl.textContent = String(idx + 1);

    meta.append(tagEl, keyEl);

    const titleEl = document.createElement('h3');
    titleEl.className = 'card-title';
    titleEl.textContent = choice.name;

    const descEl = document.createElement('p');
    descEl.className = 'card-desc';
    descEl.textContent = choice.desc;

    card.append(meta, titleEl, descEl);
    card.addEventListener('click', () => {
      audio.unlock();
      card.blur();
      handleUpgradePick(choice.id);
    });

    upgradeCardsEl.appendChild(card);
  });

  btnReroll.textContent = `REROLL (${state.rerolls})`;
  btnReroll.disabled = state.rerolls <= 0;
}

function openLevelUp() {
  renderUpgradeCards();
  showScreen('levelup');
  updateHud(true);
}

function handleUpgradePick(choiceId) {
  if (screen !== 'levelup') return;
  const evts = [];
  if (!applyUpgrade(state, choiceId, evts)) return;
  audio.playEvents(evts, state);

  if (state.status === 'levelup') {
    openLevelUp();
  } else {
    flushPendingInputs();
    showScreen('playing');
    updateHud(true);
  }
}

function handleGameOver() {
  if (!runPersisted) {
    runPersisted = true;
    profile = {
      ...profile,
      shards: profile.shards + state.shardsEarned,
      highScore: Math.max(profile.highScore, state.score),
      bestWave: Math.max(profile.bestWave, state.wave),
      bestCombo: Math.max(profile.bestCombo, state.maxCombo),
      totalKills: profile.totalKills + state.kills,
      bossesSlain: profile.bossesSlain + state.bossesSlain,
    };
    saveProfile(profile);
  }

  gameoverShardsEl.textContent = `+${state.shardsEarned} SHARDS`;
  gameoverStatsEl.replaceChildren();
  const rows = [
    ['SCORE', String(state.score)],
    ['WAVE REACHED', String(state.wave)],
    ['LEVEL', String(state.level)],
    ['ELIMINATIONS', String(state.kills)],
    ['MAX COMBO', `x${Math.max(1, Math.min(10, 1 + Math.floor(state.maxCombo / 5)))} (${state.maxCombo})`],
    ['PERFECT DODGES', String(state.perfectDodges)],
  ];
  for (const [label, val] of rows) {
    const box = document.createElement('div');
    box.className = 'go-stat';
    const lbl = document.createElement('span');
    lbl.className = 'go-stat-label';
    lbl.textContent = label;
    const v = document.createElement('span');
    v.className = 'go-stat-val';
    v.textContent = val;
    box.append(lbl, v);
    gameoverStatsEl.appendChild(box);
  }

  showScreen('gameover');
  updateHud(true);
}

function startRun() {
  audio.unlock();
  runPersisted = false;
  state = createGameState({
    chassisId: profile.selectedChassis,
    metaRanks: profile.metaRanks,
    autoAim: profile.autoAim,
  });
  flushPendingInputs();
  showScreen('playing');
  updateHud(true);
}

function pauseRun() {
  if (screen !== 'playing') return;
  flushPendingInputs();
  showScreen('paused');
  updateHud(true);
}

function resumeRun() {
  if (screen !== 'paused') return;
  audio.unlock();
  flushPendingInputs();
  showScreen('playing');
  updateHud(true);
}

function returnToHangar() {
  flushPendingInputs();
  state = createGameState({
    chassisId: profile.selectedChassis,
    metaRanks: profile.metaRanks,
    autoAim: profile.autoAim,
  });
  renderHangar();
  showScreen('hangar');
}

function toggleSfxMute() {
  audio.unlock();
  profile.muted = !profile.muted;
  audio.setMuted(profile.muted);
  saveProfile(profile);
  syncHudControls();
}

function toggleMusicMute() {
  audio.unlock();
  profile.musicMuted = !profile.musicMuted;
  audio.setMusicMuted(profile.musicMuted);
  saveProfile(profile);
  syncHudControls();
}

function toggleAimMode() {
  if (screen !== 'playing' && screen !== 'paused') return;
  state.autoAim = !state.autoAim;
  profile.autoAim = state.autoAim;
  saveProfile(profile);
  syncHudControls();
}

function handleAction(action) {
  if (!action) return;
  switch (action.type) {
    case 'toggleMute':
      toggleSfxMute();
      break;
    case 'toggleAim':
      toggleAimMode();
      break;
    case 'togglePause':
      if (screen === 'playing') pauseRun();
      else if (screen === 'paused') resumeRun();
      break;
    case 'pickUpgrade':
      if (screen === 'levelup') {
        const choice = state.pendingUpgrades[action.index];
        if (choice) handleUpgradePick(choice.id);
      }
      break;
    case 'restart':
      if (screen === 'playing' || screen === 'paused' || screen === 'gameover' || screen === 'levelup') {
        startRun();
      }
      break;
    default:
      break;
  }
}

// Button & Touch Bindings (blur on click so Space triggers Dash rather than re-clicking focused UI)
btnPlay.addEventListener('click', () => {
  btnPlay.blur();
  startRun();
});

btnAim.addEventListener('click', () => {
  btnAim.blur();
  audio.unlock();
  toggleAimMode();
});

btnMuteSfx.addEventListener('click', () => {
  btnMuteSfx.blur();
  toggleSfxMute();
});

btnMuteMusic.addEventListener('click', () => {
  btnMuteMusic.blur();
  toggleMusicMute();
});

btnPause.addEventListener('click', () => {
  btnPause.blur();
  audio.unlock();
  if (screen === 'playing') pauseRun();
  else if (screen === 'paused') resumeRun();
});

btnReroll.addEventListener('click', () => {
  btnReroll.blur();
  audio.unlock();
  if (screen === 'levelup' && rerollPendingUpgrades(state)) {
    renderUpgradeCards();
    updateHud(true);
  }
});

btnResume.addEventListener('click', () => {
  btnResume.blur();
  resumeRun();
});

btnRestartPause.addEventListener('click', () => {
  btnRestartPause.blur();
  startRun();
});

btnHangarPause.addEventListener('click', () => {
  btnHangarPause.blur();
  returnToHangar();
});

btnRetry.addEventListener('click', () => {
  btnRetry.blur();
  startRun();
});

btnHangarGameover.addEventListener('click', () => {
  btnHangarGameover.blur();
  returnToHangar();
});

touchDashBtn.addEventListener('pointerdown', (e) => {
  e.stopPropagation();
  e.preventDefault();
  audio.unlock();
  touchDashBtn.blur();
  if (screen === 'playing') touchDashQueued = true;
});

touchOverdriveBtn.addEventListener('pointerdown', (e) => {
  e.stopPropagation();
  e.preventDefault();
  audio.unlock();
  touchOverdriveBtn.blur();
  if (screen === 'playing') touchOverdriveQueued = true;
});

touchPauseBtn.addEventListener('click', (e) => {
  e.stopPropagation();
  touchPauseBtn.blur();
  audio.unlock();
  if (screen === 'playing') pauseRun();
  else if (screen === 'paused') resumeRun();
});

// Viewport & iPadOS Safari guards
window.addEventListener('resize', syncViewport);
window.addEventListener('orientationchange', syncViewport);
window.visualViewport?.addEventListener('resize', syncViewport);

document.addEventListener(
  'gesturestart',
  (e) => {
    e.preventDefault();
  },
  { passive: false }
);
document.addEventListener(
  'touchmove',
  (e) => {
    if (!e.target?.closest?.('.hangar-body, .modal-panel')) {
      e.preventDefault();
    }
  },
  { passive: false }
);
document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    if (screen === 'playing') {
      pauseRun();
    } else {
      flushPendingInputs();
    }
  } else {
    audio.unlock();
  }
});

// Fixed-Timestep 60Hz Loop
let lastTimeMs = null;
let accumulator = 0;

function frame(nowMs) {
  if (lastTimeMs === null) lastTimeMs = nowMs;
  const frameDt = Math.max(0, Math.min((nowMs - lastTimeMs) / 1000, MAX_FRAME_DT));
  lastTimeMs = nowMs;

  if (screen === 'playing') {
    accumulator = Math.min(accumulator + frameDt, FIXED_DT * MAX_SUBSTEPS);
    while (accumulator >= FIXED_DT) {
      const frameInput = input.getFrameInput(state.camera, viewport);
      if (touchDashQueued) {
        frameInput.dashPressed = true;
        touchDashQueued = false;
      }
      if (touchOverdriveQueued) {
        frameInput.overdrivePressed = true;
        touchOverdriveQueued = false;
      }
      input.consumeEdgeActions();

      const { events } = stepGame(state, frameInput, FIXED_DT);
      audio.playEvents(events, state);
      accumulator -= FIXED_DT;

      if (state.status === 'levelup') {
        openLevelUp();
        break;
      }
      if (state.status === 'gameover') {
        handleGameOver();
        break;
      }
    }
  } else {
    accumulator = 0;
    flushPendingInputs();
  }

  const isPlaying = screen === 'playing';
  audio.updateMusic(state, frameDt, isPlaying);

  touchControlsEl.classList.toggle('hidden', !(isPlaying && input.isTouchActive()));

  const hudBottom = hudEl.classList.contains('hidden')
    ? 0
    : Math.max(0, hudEl.getBoundingClientRect().bottom || 0);

  renderer.render(state, {
    paused: screen === 'paused',
    hideCanvasBossBar: true,
    hudBottom,
    isTouch: input.isTouchActive(),
    pointerActive: Boolean(input.pointerClient),
    touchOverlay: input.getTouchOverlayState(),
  });

  if (screen !== 'hangar') {
    updateHud(false, nowMs);
  }

  window.requestAnimationFrame(frame);
}

syncViewport();
renderHangar();
syncHudControls();
showScreen('hangar');
window.requestAnimationFrame(frame);
