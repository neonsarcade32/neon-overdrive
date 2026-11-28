// Procedural Web Audio API synthesizer & adaptive 16-step synthwave pulse.
// Zero external audio assets; handles iPadOS Safari gesture unlock & interrupted states.

const MAX_VOICES = 20;
const LOW_PRIORITY_LIMIT = 16;
const PENTATONIC_HZ = [523.25, 587.33, 659.25, 783.99, 880.0, 1046.5, 1174.66, 1318.51];
const AMINOR_BASS_HZ = [55.0, 43.65, 49.0, 41.2]; // A1, F1, G1, E1
const PHRYGIAN_BASS_HZ = [69.3, 73.42, 61.74, 55.0]; // C#2, D2, B1, A1
const ARP_RATIOS = [1, 1.5, 2, 2.5, 3, 2, 1.5, 2];

function clamp(v, min, max) {
  return v < min ? min : v > max ? max : v;
}

function setGainSmooth(gainParam, value, now, tau = 0.025) {
  if (!gainParam) return;
  if (typeof gainParam.setTargetAtTime === 'function') {
    gainParam.setTargetAtTime(value, now, tau);
  } else {
    gainParam.value = value;
  }
}

export class NeonAudio {
  constructor({ muted = false, musicMuted = false } = {}) {
    this.muted = Boolean(muted);
    this.musicMuted = Boolean(musicMuted);
    this.ctx = null;
    this.masterGain = null;
    this.compressor = null;
    this.sfxGain = null;
    this.musicGain = null;
    this.noiseBuffer = null;
    this.primed = false;
    this.activeVoices = 0;
    this.lastEventTime = new Map();
    this.xpStep = 0;
    this.lastXpAt = -10;
    this.musicTimer = 0;
    this.musicStep = 0;
    this._destroyed = false;
    this._gestureHandler = null;
    this._stateChangeHandler = () => {
      if (this._destroyed || !this.ctx) return;
      if (this.ctx.state === 'running') {
        this._detachGestureUnlock();
      } else if (this.ctx.state !== 'closed') {
        this._attachGestureUnlock();
      }
    };
    this._attachGestureUnlock();
  }

  _attachGestureUnlock() {
    if (this._destroyed) return;
    const win = globalThis.window;
    if (!win || typeof win.addEventListener !== 'function' || this._gestureHandler) return;
    this._gestureHandler = () => {
      this.unlock();
    };
    const opts = { passive: true, capture: true };
    win.addEventListener('pointerdown', this._gestureHandler, opts);
    win.addEventListener('keydown', this._gestureHandler, opts);
    win.addEventListener('touchstart', this._gestureHandler, opts);
  }

  _detachGestureUnlock() {
    const win = globalThis.window;
    if (!win || typeof win.removeEventListener !== 'function' || !this._gestureHandler) return;
    const opts = { capture: true };
    win.removeEventListener('pointerdown', this._gestureHandler, opts);
    win.removeEventListener('keydown', this._gestureHandler, opts);
    win.removeEventListener('touchstart', this._gestureHandler, opts);
    this._gestureHandler = null;
  }

  unlock() {
    if (this._destroyed) return false;
    const AudioCtx = globalThis.AudioContext || globalThis.webkitAudioContext;
    if (!AudioCtx) return false;

    if (!this.ctx) {
      try {
        const ctx = new AudioCtx();
        this.ctx = ctx;
        ctx.onstatechange = this._stateChangeHandler;

        this.masterGain = ctx.createGain();
        this.masterGain.gain.value = 0.85;
        this.masterGain.connect(ctx.destination);

        if (typeof ctx.createDynamicsCompressor === 'function') {
          this.compressor = ctx.createDynamicsCompressor();
          this.compressor.threshold.value = -14;
          this.compressor.knee.value = 18;
          this.compressor.ratio.value = 6;
          this.compressor.attack.value = 0.003;
          this.compressor.release.value = 0.15;
          this.compressor.connect(this.masterGain);
        } else {
          this.compressor = this.masterGain;
        }

        this.sfxGain = ctx.createGain();
        this.sfxGain.gain.value = this.muted ? 0 : 0.9;
        this.sfxGain.connect(this.compressor);

        this.musicGain = ctx.createGain();
        this.musicGain.gain.value = this.musicMuted ? 0 : 0.22;
        this.musicGain.connect(this.compressor);

        // Shared pre-allocated 0.5s white noise buffer
        const sr = ctx.sampleRate || 44100;
        const length = Math.max(1, Math.floor(sr * 0.5));
        this.noiseBuffer = ctx.createBuffer(1, length, sr);
        const data = this.noiseBuffer.getChannelData(0);
        for (let i = 0; i < length; i++) {
          data[i] = Math.random() * 2 - 1;
        }
      } catch {
        this.ctx = null;
        this.masterGain = null;
        this.compressor = null;
        this.sfxGain = null;
        this.musicGain = null;
        this.noiseBuffer = null;
        return false;
      }
    }

    const ctx = this.ctx;
    if (ctx.state === 'suspended' || ctx.state === 'interrupted') {
      try {
        const p = ctx.resume?.();
        if (p && typeof p.then === 'function') {
          Promise.resolve(p)
            .then(() => {
              if (this._destroyed || this.ctx !== ctx) return;
              if (this.ctx.state === 'running') {
                this._detachGestureUnlock();
              } else if (this.ctx.state !== 'closed') {
                this._attachGestureUnlock();
              }
            })
            .catch(() => {
              if (!this._destroyed && this.ctx === ctx && this.ctx.state !== 'running' && this.ctx.state !== 'closed') {
                this._attachGestureUnlock();
              }
            });
        } else if (p && typeof p.catch === 'function') {
          p.catch(() => {});
        }
      } catch {
        // Ignore resume rejection outside user gesture
      }
    }

    if (!this.primed && typeof ctx.createBufferSource === 'function') {
      try {
        const silentBuf = ctx.createBuffer(1, 1, ctx.sampleRate || 44100);
        const src = ctx.createBufferSource();
        const zeroGain = ctx.createGain();
        zeroGain.gain.value = 0;
        src.buffer = silentBuf;
        src.connect(zeroGain);
        zeroGain.connect(ctx.destination);
        src.start(0);
        this.primed = true;
      } catch {
        // Ignore priming errors on restricted mocks
      }
    }

    if (ctx.state === 'running') {
      this._detachGestureUnlock();
    } else if (ctx.state !== 'closed') {
      this._attachGestureUnlock();
    }
    return true;
  }

  setMuted(muted) {
    this.muted = Boolean(muted);
    if (this.ctx && this.sfxGain) {
      setGainSmooth(this.sfxGain.gain, this.muted ? 0 : 0.9, this.ctx.currentTime || 0, 0.015);
    }
  }

  setMusicMuted(musicMuted) {
    this.musicMuted = Boolean(musicMuted);
    if (this.ctx && this.musicGain) {
      setGainSmooth(this.musicGain.gain, this.musicMuted ? 0 : 0.22, this.ctx.currentTime || 0, 0.03);
    }
  }

  isMuted() {
    return this.muted;
  }

  isMusicMuted() {
    return this.musicMuted;
  }

  destroy() {
    this._destroyed = true;
    this._detachGestureUnlock();
    if (this.ctx) {
      if (this.ctx.onstatechange === this._stateChangeHandler) {
        this.ctx.onstatechange = null;
      }
      if (typeof this.ctx.close === 'function') {
        try {
          const p = this.ctx.close();
          if (p && typeof p.catch === 'function') p.catch(() => {});
        } catch {
          // Ignore close errors
        }
      }
    }
    this.ctx = null;
    this.masterGain = null;
    this.compressor = null;
    this.sfxGain = null;
    this.musicGain = null;
    this.noiseBuffer = null;
    this.primed = false;
    this.activeVoices = 0;
    this._stateChangeHandler = null;
  }

  _canPlay(category, cooldown, highPriority = false) {
    if (this.muted || !this.ctx || this.ctx.state !== 'running') return false;
    const cap = highPriority ? MAX_VOICES : LOW_PRIORITY_LIMIT;
    if (this.activeVoices >= cap) return false;
    const now = this.ctx.currentTime || 0;
    const prev = this.lastEventTime.get(category);
    if (prev !== undefined && now - prev < cooldown) return false;
    this.lastEventTime.set(category, now);
    return true;
  }

  _trackVoice(node) {
    this.activeVoices += 1;
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      this.activeVoices = Math.max(0, this.activeVoices - 1);
    };
    node.onended = release;
  }

  _tone({
    type = 'triangle',
    startFreq = 440,
    endFreq = 220,
    duration = 0.1,
    volume = 0.2,
    delay = 0,
    dest = this.sfxGain,
    expFreq = true,
  }) {
    const ctx = this.ctx;
    if (!ctx || !dest || this.activeVoices >= MAX_VOICES) return;
    const t0 = (ctx.currentTime || 0) + delay;
    const t1 = t0 + Math.max(0.015, duration);

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(Math.max(20, startFreq), t0);
    if (expFreq && endFreq > 20 && startFreq > 20) {
      osc.frequency.exponentialRampToValueAtTime(endFreq, t1);
    } else {
      osc.frequency.linearRampToValueAtTime(Math.max(20, endFreq), t1);
    }

    gain.gain.setValueAtTime(0.0001, t0);
    gain.gain.linearRampToValueAtTime(Math.max(0.001, volume), t0 + Math.min(0.008, duration * 0.2));
    gain.gain.exponentialRampToValueAtTime(0.0001, t1);

    osc.connect(gain);
    gain.connect(dest);
    this._trackVoice(osc);
    osc.start(t0);
    osc.stop(t1 + 0.01);
  }

  _noise({
    filterType = 'bandpass',
    startFreq = 1000,
    endFreq = 300,
    q = 1.2,
    duration = 0.15,
    volume = 0.22,
    delay = 0,
    dest = this.sfxGain,
  }) {
    const ctx = this.ctx;
    if (!ctx || !dest || !this.noiseBuffer || this.activeVoices >= MAX_VOICES) return;
    const t0 = (ctx.currentTime || 0) + delay;
    const t1 = t0 + Math.max(0.02, duration);

    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;

    const filter = ctx.createBiquadFilter();
    filter.type = filterType;
    filter.Q.value = q;
    filter.frequency.setValueAtTime(Math.max(40, startFreq), t0);
    filter.frequency.exponentialRampToValueAtTime(Math.max(40, endFreq), t1);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(Math.max(0.001, volume), t0);
    gain.gain.exponentialRampToValueAtTime(0.0001, t1);

    src.connect(filter);
    filter.connect(gain);
    gain.connect(dest);
    this._trackVoice(src);
    src.start(t0);
    src.stop(t1 + 0.01);
  }

  playEvents(events, state) {
    if (this.ctx && this.ctx.state !== 'running' && this.ctx.state !== 'closed') {
      this._attachGestureUnlock();
    }
    if (!Array.isArray(events) || events.length === 0) return;
    if (this.muted || !this.ctx || this.ctx.state !== 'running') return;

    const now = this.ctx.currentTime || 0;
    const stateCombo = state?.combo || 0;

    for (let i = 0; i < events.length; i++) {
      const ev = events[i];
      if (!ev || !ev.type) continue;

      switch (ev.type) {
        case 'shot': {
          const weapon = ev.weapon || 'pulse';
          const cat = `shot:${weapon}`;
          const cd = weapon === 'prism' ? 0.07 : 0.055;
          if (!this._canPlay(cat, cd, false)) break;
          if (weapon === 'prism') {
            this._tone({ type: 'triangle', startFreq: 980, endFreq: 1320, duration: 0.075, volume: 0.12 });
            if (ev.evolved) {
              this._tone({ type: 'sine', startFreq: 1470, endFreq: 1980, duration: 0.07, volume: 0.08 });
            }
          } else {
            this._tone({
              type: ev.evolved ? 'sawtooth' : 'square',
              startFreq: ev.evolved ? 860 : 680,
              endFreq: ev.evolved ? 310 : 240,
              duration: ev.evolved ? 0.05 : 0.06,
              volume: 0.09,
            });
          }
          break;
        }

        case 'railgun': {
          if (!this._canPlay('railgun', 0.06, false)) break;
          this._tone({ type: 'sawtooth', startFreq: 1120, endFreq: 180, duration: 0.14, volume: 0.18 });
          this._noise({ filterType: 'highpass', startFreq: 2200, endFreq: 700, duration: 0.09, volume: 0.12 });
          if (ev.evolved) {
            this._tone({ type: 'triangle', startFreq: 240, endFreq: 85, duration: 0.18, volume: 0.2 });
          }
          break;
        }

        case 'mortar_launch': {
          if (!this._canPlay('mortar_launch', 0.08, false)) break;
          this._tone({ type: 'sine', startFreq: 140, endFreq: 270, duration: 0.11, volume: 0.18 });
          break;
        }

        case 'explosion': {
          if (!this._canPlay('explosion', 0.07, Boolean(ev.large))) break;
          const dur = ev.large ? 0.36 : 0.22;
          const vol = ev.large ? 0.32 : 0.22;
          this._noise({ filterType: 'lowpass', startFreq: 950, endFreq: 140, duration: dur, volume: vol });
          this._tone({ type: 'sine', startFreq: 135, endFreq: 36, duration: dur, volume: vol * 0.9 });
          break;
        }

        case 'cryo': {
          if (!this._canPlay('cryo', 0.06, false)) break;
          this._tone({ type: 'sine', startFreq: 1560, endFreq: 2120, duration: 0.18, volume: 0.14 });
          this._noise({
            filterType: 'highpass',
            startFreq: ev.evolved ? 3200 : 2400,
            endFreq: 1600,
            duration: ev.evolved ? 0.22 : 0.16,
            volume: 0.12,
          });
          break;
        }

        case 'hit': {
          if (!this._canPlay('hit', 0.045, false)) break;
          this._tone({ type: 'triangle', startFreq: 320, endFreq: 180, duration: 0.035, volume: 0.08 });
          break;
        }

        case 'crit': {
          if (!this._canPlay('crit', 0.055, false)) break;
          this._tone({ type: 'triangle', startFreq: 880, endFreq: 1260, duration: 0.065, volume: 0.13 });
          break;
        }

        case 'kill': {
          if (!this._canPlay('kill', 0.05, false)) break;
          const combo = clamp(ev.combo ?? stateCombo, 0, 12);
          const pitchMult = 1 + combo * 0.035;
          this._tone({ type: 'square', startFreq: 300 * pitchMult, endFreq: 95, duration: 0.09, volume: 0.1 });
          this._noise({ filterType: 'bandpass', startFreq: 900, endFreq: 350, duration: 0.06, volume: 0.08 });
          break;
        }

        case 'boss_kill': {
          if (!this._canPlay('boss_kill', 0.2, true)) break;
          this._tone({ type: 'sine', startFreq: 160, endFreq: 28, duration: 0.55, volume: 0.35 });
          this._noise({ filterType: 'lowpass', startFreq: 1200, endFreq: 120, duration: 0.48, volume: 0.3 });
          const notes = [523.25, 659.25, 783.99, 1046.5, 1174.66];
          for (let n = 0; n < notes.length; n++) {
            this._tone({ type: 'triangle', startFreq: notes[n], endFreq: notes[n] * 1.01, duration: 0.18, volume: 0.15, delay: n * 0.06 });
          }
          break;
        }

        case 'xp': {
          if (!this._canPlay('xp', 0.04, false)) break;
          if (now - this.lastXpAt > 0.6) this.xpStep = 0;
          this.lastXpAt = now;
          const idx = this.xpStep % PENTATONIC_HZ.length;
          this.xpStep += 1;
          const combo = ev.combo ?? stateCombo;
          const mult = combo >= 15 ? 1.5 : 1.0;
          const hz = PENTATONIC_HZ[idx] * mult;
          this._tone({ type: 'sine', startFreq: hz, endFreq: hz * 1.04, duration: 0.07, volume: 0.1 });
          break;
        }

        case 'pickup': {
          if (!this._canPlay('pickup', 0.05, true)) break;
          if (ev.kind === 'med') {
            this._tone({ type: 'sine', startFreq: 440, endFreq: 520, duration: 0.1, volume: 0.18 });
            this._tone({ type: 'sine', startFreq: 660, endFreq: 740, duration: 0.14, volume: 0.18, delay: 0.06 });
          } else if (ev.kind === 'magnet') {
            this._tone({ type: 'triangle', startFreq: 330, endFreq: 660, duration: 0.12, volume: 0.16 });
            this._tone({ type: 'triangle', startFreq: 660, endFreq: 990, duration: 0.14, volume: 0.16, delay: 0.07 });
          } else {
            this._tone({ type: 'sine', startFreq: 140, endFreq: 32, duration: 0.42, volume: 0.34 });
            this._noise({ filterType: 'bandpass', startFreq: 1400, endFreq: 180, duration: 0.36, volume: 0.28 });
          }
          break;
        }

        case 'dash': {
          if (!this._canPlay('dash', 0.06, true)) break;
          this._noise({ filterType: 'highpass', startFreq: 600, endFreq: 2400, duration: 0.13, volume: 0.18 });
          this._tone({ type: 'sine', startFreq: 260, endFreq: 110, duration: 0.12, volume: 0.14 });
          break;
        }

        case 'perfect_dodge': {
          if (!this._canPlay('perfect_dodge', 0.08, true)) break;
          this._tone({ type: 'triangle', startFreq: 880, endFreq: 920, duration: 0.15, volume: 0.2 });
          this._tone({ type: 'triangle', startFreq: 1320, endFreq: 1380, duration: 0.18, volume: 0.16, delay: 0.03 });
          break;
        }

        case 'shield_block': {
          if (!this._canPlay('shield_block', 0.08, true)) break;
          this._tone({ type: 'sine', startFreq: 540, endFreq: 1080, duration: 0.18, volume: 0.22 });
          this._noise({ filterType: 'bandpass', startFreq: 1800, endFreq: 900, duration: 0.14, volume: 0.16 });
          break;
        }

        case 'player_hit': {
          if (!this._canPlay('player_hit', 0.08, true)) break;
          const scale = clamp((ev.amount || 15) / 25, 0.7, 1.3);
          this._tone({ type: 'sawtooth', startFreq: 155, endFreq: 52, duration: 0.18, volume: 0.25 * scale });
          this._noise({ filterType: 'lowpass', startFreq: 800, endFreq: 180, duration: 0.14, volume: 0.22 * scale });
          break;
        }

        case 'overdrive': {
          if (!this._canPlay('overdrive', 0.12, true)) break;
          this._tone({ type: 'sine', startFreq: 110, endFreq: 38, duration: 0.45, volume: 0.32 });
          this._tone({ type: 'sawtooth', startFreq: 220, endFreq: 440, duration: 0.35, volume: 0.14 });
          this._tone({ type: 'sawtooth', startFreq: 330, endFreq: 660, duration: 0.35, volume: 0.12, delay: 0.04 });
          break;
        }

        case 'levelup': {
          if (!this._canPlay('levelup', 0.12, true)) break;
          const notes = [523.25, 659.25, 783.99, 987.77];
          for (let n = 0; n < notes.length; n++) {
            this._tone({ type: 'triangle', startFreq: notes[n], endFreq: notes[n] * 1.01, duration: 0.12, volume: 0.16, delay: n * 0.055 });
          }
          break;
        }

        case 'boss_spawn': {
          if (!this._canPlay('boss_spawn', 0.2, true)) break;
          this._tone({ type: 'sawtooth', startFreq: 110, endFreq: 220, duration: 0.22, volume: 0.22 });
          this._tone({ type: 'sawtooth', startFreq: 113, endFreq: 226, duration: 0.22, volume: 0.18 });
          this._tone({ type: 'sawtooth', startFreq: 220, endFreq: 110, duration: 0.28, volume: 0.22, delay: 0.22 });
          break;
        }

        case 'boss_phase': {
          if (!this._canPlay('boss_phase', 0.2, true)) break;
          this._tone({ type: 'sawtooth', startFreq: 165, endFreq: 440, duration: 0.28, volume: 0.22 });
          this._tone({ type: 'sine', startFreq: 120, endFreq: 40, duration: 0.32, volume: 0.28 });
          break;
        }

        case 'boss_attack': {
          if (!this._canPlay('boss_attack', 0.12, false)) break;
          this._tone({ type: 'sawtooth', startFreq: 210, endFreq: 95, duration: 0.11, volume: 0.14 });
          break;
        }

        case 'event_alert': {
          if (!this._canPlay('event_alert', 0.12, true)) break;
          this._tone({ type: 'sine', startFreq: 1046.5, endFreq: 1046.5, duration: 0.09, volume: 0.16 });
          this._tone({ type: 'sine', startFreq: 1318.51, endFreq: 1318.51, duration: 0.12, volume: 0.16, delay: 0.1 });
          break;
        }

        case 'wave_clear': {
          if (!this._canPlay('wave_clear', 0.15, true)) break;
          this._tone({ type: 'triangle', startFreq: 440, endFreq: 442, duration: 0.22, volume: 0.14 });
          this._tone({ type: 'triangle', startFreq: 554.37, endFreq: 556, duration: 0.22, volume: 0.14, delay: 0.03 });
          this._tone({ type: 'triangle', startFreq: 659.25, endFreq: 662, duration: 0.24, volume: 0.14, delay: 0.06 });
          break;
        }

        case 'gameover': {
          if (!this._canPlay('gameover', 0.25, true)) break;
          this._tone({ type: 'sawtooth', startFreq: 320, endFreq: 42, duration: 0.65, volume: 0.28 });
          this._tone({ type: 'sine', startFreq: 160, endFreq: 36, duration: 0.65, volume: 0.24 });
          break;
        }

        default:
          break;
      }
    }
  }

  updateMusic(state, dt, isPlaying) {
    if (!this.ctx || !this.musicGain) return;
    if (this.ctx.state !== 'running' && this.ctx.state !== 'closed') {
      this._attachGestureUnlock();
    }
    const now = this.ctx.currentTime || 0;

    if (!isPlaying || this.musicMuted || this.ctx.state !== 'running') {
      setGainSmooth(this.musicGain.gain, 0, now, 0.06);
      return;
    }

    setGainSmooth(this.musicGain.gain, 0.22, now, 0.05);

    const wave = state?.wave || 1;
    const hasBoss = state?.activeBossId != null;
    const isOverdrive = (state?.overdriveTimer || 0) > 0;
    const combo = state?.combo || 0;

    const bpm = Math.min(156, 118 + Math.min(22, (wave - 1) * 2) + (hasBoss ? 10 : 0) + (isOverdrive ? 12 : 0));
    const stepDur = 60 / bpm / 4;

    this.musicTimer += Math.min(Math.max(0, dt || 0), 0.05);
    let stepsThisFrame = 0;
    while (this.musicTimer >= stepDur && stepsThisFrame < 2) {
      this.musicTimer -= stepDur;
      stepsThisFrame += 1;
      this._playMusicStep(this.musicStep, wave, hasBoss, isOverdrive, combo, stepDur);
      this.musicStep = (this.musicStep + 1) % 64;
    }
  }

  _playMusicStep(stepIdx, wave, hasBoss, isOverdrive, combo, stepDur) {
    if (!this.ctx || !this.musicGain || this.activeVoices >= MAX_VOICES) return;
    const step16 = stepIdx % 16;
    const bar = Math.floor(stepIdx / 16) % 4;
    const rootTable = hasBoss ? PHRYGIAN_BASS_HZ : AMINOR_BASS_HZ;
    const bassHz = rootTable[bar];
    const cutoff = isOverdrive ? 760 : hasBoss ? 560 : 420;

    // Driving 16th bass pulse on musicGain via filtered sawtooth
    const ctx = this.ctx;
    const t0 = ctx.currentTime || 0;
    const dur = Math.min(0.18, stepDur * 0.9);
    const accent = step16 % 4 === 0 ? 1.0 : 0.72;

    const osc = ctx.createOscillator();
    const filter = ctx.createBiquadFilter();
    const gain = ctx.createGain();

    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(step16 % 4 === 2 ? bassHz * 2 : bassHz, t0);
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(cutoff, t0);

    gain.gain.setValueAtTime(0.001, t0);
    gain.gain.linearRampToValueAtTime(0.28 * accent, t0 + 0.008);
    gain.gain.exponentialRampToValueAtTime(0.001, t0 + dur);

    osc.connect(filter);
    filter.connect(gain);
    gain.connect(this.musicGain);
    this._trackVoice(osc);
    osc.start(t0);
    osc.stop(t0 + dur + 0.01);

    // Off-beat synthwave arpeggio layer
    if (step16 % 2 === 1 && (wave >= 2 || hasBoss || isOverdrive || combo >= 5)) {
      const ratio = ARP_RATIOS[((step16 - 1) >> 1) % ARP_RATIOS.length];
      const arpHz = bassHz * 4 * ratio * (isOverdrive ? 2 : 1);
      this._tone({
        type: 'triangle',
        startFreq: arpHz,
        endFreq: arpHz,
        duration: Math.min(0.14, stepDur * 0.85),
        volume: 0.14,
        dest: this.musicGain,
        expFreq: false,
      });
    }

    // Percussion layer (kick on 0/4/8/12, closed hat on 2/6/10/14)
    if (wave >= 3 || hasBoss || isOverdrive) {
      if (step16 % 4 === 0) {
        this._tone({
          type: 'sine',
          startFreq: 120,
          endFreq: 42,
          duration: 0.09,
          volume: 0.34,
          dest: this.musicGain,
        });
      } else if (step16 % 4 === 2) {
        this._noise({
          filterType: 'highpass',
          startFreq: 5200,
          endFreq: 4200,
          duration: 0.04,
          volume: 0.1,
          dest: this.musicGain,
        });
      }
    }
  }
}

export function createAudio({ muted = false, musicMuted = false } = {}) {
  return new NeonAudio({ muted, musicMuted });
}
