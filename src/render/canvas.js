// Retina Neon Canvas 2D renderer: 2-pass additive glow (zero per-particle blur), DPR<=2,
// reactive cyber-grid, telegraphs, 8 enemy archetypes, 3 bosses, player chassis, and overlays.

const BG_COLOR = '#07080f';
const CYAN = '#00f5ff';
const MAGENTA = '#ff2e93';
const GOLD = '#ffe600';
const LIME = '#39ff14';
const ICE = '#38bdf8';
const ICE_BRIGHT = '#7dd3fc';
const VIOLET = '#a855f7';
const FONT_FAMILY = '"JetBrains Mono", "SF Mono", Menlo, Consolas, monospace';

function clamp(v, min, max) {
  return v < min ? min : v > max ? max : v;
}

function safeRadius(v, fallback = 0) {
  return Number.isFinite(v) ? Math.max(0, v) : fallback;
}

function roundedRectPath(ctx, x, y, w, h, r) {
  const rad = Math.min(r, w * 0.5, h * 0.5);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.lineTo(x + w - rad, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rad);
  ctx.lineTo(x + w, y + h - rad);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
  ctx.lineTo(x + rad, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rad);
  ctx.lineTo(x, y + rad);
  ctx.quadraticCurveTo(x, y, x + rad, y);
  ctx.closePath();
}

function drawPolygon(ctx, points, close = true) {
  if (!points || points.length === 0) return;
  ctx.beginPath();
  ctx.moveTo(points[0][0], points[0][1]);
  for (let i = 1; i < points.length; i++) {
    ctx.lineTo(points[i][0], points[i][1]);
  }
  if (close) ctx.closePath();
}

function drawRegularPoly(ctx, x, y, r, sides, rot = 0) {
  ctx.beginPath();
  for (let i = 0; i < sides; i++) {
    const a = rot + (i * Math.PI * 2) / sides;
    const px = x + Math.cos(a) * r;
    const py = y + Math.sin(a) * r;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();
}

function drawChassisPath(ctx, chassisId, r) {
  if (chassisId === 'vanguard') {
    // Broad armored hexagonal gunship with side sponsons
    drawPolygon(ctx, [
      [r * 1.15, 0],
      [r * 0.45, -r * 0.9],
      [-r * 0.6, -r * 0.98],
      [-r * 0.95, -r * 0.48],
      [-r * 0.65, 0],
      [-r * 0.95, r * 0.48],
      [-r * 0.6, r * 0.98],
      [r * 0.45, r * 0.9],
    ]);
  } else if (chassisId === 'phantom') {
    // Razor-thin split-wing stealth assassin craft
    drawPolygon(ctx, [
      [r * 1.35, 0],
      [-r * 0.3, -r * 0.92],
      [-r * 1.05, -r * 0.62],
      [-r * 0.48, -r * 0.16],
      [-r * 0.92, 0],
      [-r * 0.48, r * 0.16],
      [-r * 1.05, r * 0.62],
      [-r * 0.3, r * 0.92],
    ]);
  } else {
    // Interceptor: sleek forward-swept delta dart
    drawPolygon(ctx, [
      [r * 1.25, 0],
      [-r * 0.72, -r * 0.88],
      [-r * 0.38, -r * 0.25],
      [-r * 0.85, 0],
      [-r * 0.38, r * 0.25],
      [-r * 0.72, r * 0.88],
    ]);
  }
}

function findNearestEnemyInRange(state, x, y, maxRange) {
  const enemies = state.enemies;
  if (!enemies || enemies.length === 0) return null;
  let best = null;
  let bestD2 = maxRange * maxRange;
  for (let i = 0; i < enemies.length; i++) {
    const e = enemies[i];
    if (e.dead) continue;
    const dx = e.x - x;
    const dy = e.y - y;
    const d2 = dx * dx + dy * dy;
    if (d2 < bestD2) {
      bestD2 = d2;
      best = e;
    }
  }
  return best;
}

export class NeonRenderer {
  constructor(canvas) {
    this.canvas = canvas || null;
    this.ctx = canvas?.getContext?.('2d') || null;
    this.width = 960;
    this.height = 600;
    this.dpr = 1;
  }

  resize(width, height, dpr) {
    const fallbackDpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
    const rawDpr = dpr ?? fallbackDpr;
    const safeDpr = Math.max(1, Math.min(Number.isFinite(rawDpr) ? rawDpr : 1, 2));

    const safeWidth = Number.isFinite(width) ? width : 1;
    const safeHeight = Number.isFinite(height) ? height : 1;
    this.width = Math.max(1, Math.floor(safeWidth));
    this.height = Math.max(1, Math.floor(safeHeight));
    this.dpr = safeDpr;

    if (this.canvas) {
      this.canvas.width = Math.round(this.width * safeDpr);
      this.canvas.height = Math.round(this.height * safeDpr);
    }
  }

  render(state, uiState = {}) {
    const ctx = this.ctx;
    if (!ctx || !state) return;
    const ui = uiState || {};

    const width = this.width;
    const height = this.height;
    const t = state.time || 0;
    const overdriveActive = (state.overdriveTimer || 0) > 0;
    const chromatic = state.camera?.chromatic || 0;

    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1;

    // 1. Deep obsidian backdrop (+ subtle overdrive gold wash)
    ctx.fillStyle = BG_COLOR;
    ctx.fillRect(0, 0, width, height);

    if (overdriveActive) {
      ctx.save();
      ctx.fillStyle = 'rgba(255, 230, 0, 0.045)';
      ctx.fillRect(0, 0, width, height);
      ctx.restore();
    }

    // 2. Camera & deterministic visual shake (never consumes state.rng)
    const shake = state.camera?.shake || 0;
    const shakeX = shake > 0.01 ? Math.sin(t * 97.3) * shake : 0;
    const shakeY = shake > 0.01 ? Math.cos(t * 131.7) * shake : 0;
    const baseCamX = state.camera?.x ?? state.player?.x ?? 0;
    const baseCamY = state.camera?.y ?? state.player?.y ?? 0;
    const camX = baseCamX + shakeX;
    const camY = baseCamY + shakeY;
    const view = {
      left: camX - width * 0.5,
      top: camY - height * 0.5,
      right: camX + width * 0.5,
      bottom: camY + height * 0.5,
      camX,
      camY,
    };

    ctx.save();
    ctx.translate(width * 0.5 - camX, height * 0.5 - camY);

    // 3. Reactive parallax cyber-grid & arena bounds
    this._drawCyberGridAndArena(ctx, state, view, t, overdriveActive, chromatic);

    // 4. Ground layer (pylon, mortar landing rings, enemy/boss telegraphs)
    this._drawGroundLayer(ctx, state, view, t);

    // 5. Additive FX & pickups
    this._drawAdditiveFx(ctx, state, view, t);

    // 6. Entities (orbit blades, enemies, bosses, player, enemy bullets)
    this._drawOrbitWeapons(ctx, state);
    this._drawEnemies(ctx, state, view, t);
    this._drawPlayer(ctx, state, t, overdriveActive, chromatic);
    this._drawEnemyBullets(ctx, state, view);

    // 7. World-space reticle & floating combat numbers
    this._drawReticle(ctx, state, ui, t);
    this._drawFloatingTexts(ctx, state);

    ctx.restore();

    // 8. Screen-space overlays
    this._drawScreenOverlays(ctx, state, ui, t, overdriveActive, chromatic);
  }

  _drawCyberGridAndArena(ctx, state, view, t, overdriveActive, chromatic) {
    const arenaW = state.arenaWidth || 2200;
    const arenaH = state.arenaHeight || 1500;

    // Distant parallax sub-grid (scrolls slower than foreground)
    const subStep = 160;
    const pxOffset = (view.camX * 0.18) % subStep;
    const pyOffset = (view.camY * 0.18) % subStep;
    ctx.save();
    ctx.strokeStyle = overdriveActive ? 'rgba(255, 230, 0, 0.055)' : 'rgba(168, 85, 247, 0.055)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    const subStartX = (Math.floor(view.left / subStep) - 1) * subStep - pxOffset;
    const subStartY = (Math.floor(view.top / subStep) - 1) * subStep - pyOffset;
    for (let x = subStartX; x <= view.right + subStep; x += subStep) {
      ctx.moveTo(x, view.top);
      ctx.lineTo(x, view.bottom);
    }
    for (let y = subStartY; y <= view.bottom + subStep; y += subStep) {
      ctx.moveTo(view.left, y);
      ctx.lineTo(view.right, y);
    }
    ctx.stroke();

    // Main arena reactive cyber-grid culled to viewport & arena bounds
    const step = 80;
    const startX = Math.max(0, Math.floor(view.left / step) * step);
    const endX = Math.min(arenaW, Math.ceil(view.right / step) * step);
    const startY = Math.max(0, Math.floor(view.top / step) * step);
    const endY = Math.min(arenaH, Math.ceil(view.bottom / step) * step);

    const pulse = 0.075 + 0.025 * Math.sin(t * 2.2) + (overdriveActive ? 0.05 : 0);
    ctx.strokeStyle = overdriveActive
      ? `rgba(255, 230, 0, ${pulse.toFixed(3)})`
      : `rgba(0, 245, 255, ${pulse.toFixed(3)})`;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let x = startX; x <= endX; x += step) {
      ctx.moveTo(x, startY);
      ctx.lineTo(x, endY);
    }
    for (let y = startY; y <= endY; y += step) {
      ctx.moveTo(startX, y);
      ctx.lineTo(endX, y);
    }
    ctx.stroke();

    // Reactive grid node pulses near pylon or active shockwaves
    const shockwaves = state.shockwaves || [];
    const pylon = state.pylon;
    if (shockwaves.length > 0 || pylon) {
      ctx.globalCompositeOperation = 'lighter';
      ctx.fillStyle = overdriveActive ? 'rgba(255, 230, 0, 0.35)' : 'rgba(0, 245, 255, 0.35)';
      for (let x = startX; x <= endX; x += step) {
        for (let y = startY; y <= endY; y += step) {
          let lit = false;
          if (pylon) {
            const dx = x - pylon.x;
            const dy = y - pylon.y;
            if (dx * dx + dy * dy <= (pylon.radius + 60) ** 2) lit = true;
          }
          if (!lit) {
            for (let s = 0; s < shockwaves.length; s++) {
              const sw = shockwaves[s];
              const d = Math.hypot(x - sw.x, y - sw.y);
              if (Math.abs(d - sw.radius) < 42) {
                lit = true;
                break;
              }
            }
          }
          if (lit) ctx.fillRect(x - 2, y - 2, 4, 4);
        }
      }
      ctx.globalCompositeOperation = 'source-over';
    }

    // Arena boundary border (2-pass neon + chromatic split)
    ctx.globalCompositeOperation = 'lighter';
    if (chromatic > 0.01) {
      const shift = chromatic * 14;
      ctx.lineWidth = 3;
      ctx.strokeStyle = 'rgba(255, 46, 147, 0.55)';
      ctx.strokeRect(-shift, 0, arenaW, arenaH);
      ctx.strokeStyle = 'rgba(0, 245, 255, 0.55)';
      ctx.strokeRect(shift, 0, arenaW, arenaH);
    }

    ctx.strokeStyle = 'rgba(0, 245, 255, 0.25)';
    ctx.lineWidth = 8;
    ctx.strokeRect(0, 0, arenaW, arenaH);

    ctx.strokeStyle = overdriveActive ? GOLD : CYAN;
    ctx.lineWidth = 2.5;
    ctx.strokeRect(0, 0, arenaW, arenaH);
    ctx.restore();
  }

  _drawGroundLayer(ctx, state, view, t) {
    // Overcharge Pylon capture zone
    const pylon = state.pylon;
    if (pylon) {
      const pylonR = safeRadius(pylon.radius, 0);
      const ratio = clamp((pylon.progress || 0) / Math.max(0.1, pylon.required || 3), 0, 1);
      ctx.save();
      ctx.fillStyle = 'rgba(0, 245, 255, 0.08)';
      ctx.beginPath();
      ctx.arc(pylon.x, pylon.y, pylonR, 0, Math.PI * 2);
      ctx.fill();

      ctx.strokeStyle = 'rgba(0, 245, 255, 0.5)';
      ctx.lineWidth = 2;
      ctx.setLineDash([8, 6]);
      ctx.beginPath();
      ctx.arc(pylon.x, pylon.y, pylonR, t * 0.8, t * 0.8 + Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);

      // Charge progress arc
      if (ratio > 0) {
        ctx.strokeStyle = GOLD;
        ctx.lineWidth = 5;
        ctx.beginPath();
        ctx.arc(pylon.x, pylon.y, Math.max(1, pylonR - 6), -Math.PI * 0.5, -Math.PI * 0.5 + Math.PI * 2 * ratio);
        ctx.stroke();
      }

      // Beacon core
      ctx.globalCompositeOperation = 'lighter';
      ctx.strokeStyle = CYAN;
      ctx.lineWidth = 2.5;
      drawRegularPoly(ctx, pylon.x, pylon.y, 14 + Math.sin(t * 6) * 2, 4, t * 1.5);
      ctx.stroke();
      ctx.restore();
    }

    // Mortar landing target rings
    const mortars = state.mortars || [];
    if (mortars.length > 0) {
      ctx.save();
      for (let i = 0; i < mortars.length; i++) {
        const m = mortars[i];
        const progress = clamp((m.elapsed || 0) / Math.max(0.01, m.flightTime || 0.62), 0, 1);
        const r = safeRadius(m.blastRadius ?? 100, 0);
        ctx.strokeStyle = m.color || '#ff9500';
        ctx.globalAlpha = 0.45;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(m.targetX, m.targetY, r, 0, Math.PI * 2);
        ctx.stroke();

        ctx.fillStyle = m.color || '#ff9500';
        ctx.globalAlpha = 0.14;
        ctx.beginPath();
        ctx.arc(m.targetX, m.targetY, safeRadius(r * progress, 0), 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }

    // Enemy & Boss telegraphs (Dasher, Sniper, Singularity slam)
    const enemies = state.enemies || [];
    if (enemies.length > 0) {
      ctx.save();
      for (let i = 0; i < enemies.length; i++) {
        const e = enemies[i];
        if (e.dead || !e.telegraph) continue;
        const tel = e.telegraph;
        const len = tel.length || 320;
        const angle = tel.angle || 0;
        const ex = e.x + Math.cos(angle) * len;
        const ey = e.y + Math.sin(angle) * len;

        // Rough bounds check
        if (
          Math.max(e.x, ex) < view.left - 80 ||
          Math.min(e.x, ex) > view.right + 80 ||
          Math.max(e.y, ey) < view.top - 80 ||
          Math.min(e.y, ey) > view.bottom + 80
        ) {
          continue;
        }

        const pulse = 0.55 + 0.45 * Math.sin(t * 28);
        if (e.type === 'sniper' && tel.kind !== 'slam') {
          ctx.strokeStyle = '#f0abfc';
          ctx.globalAlpha = 0.55 + 0.35 * pulse;
          ctx.lineWidth = tel.width || 2.5;
          ctx.setLineDash([10, 6]);
          ctx.beginPath();
          ctx.moveTo(e.x, e.y);
          ctx.lineTo(ex, ey);
          ctx.stroke();
          ctx.setLineDash([]);
        } else {
          const corridorWidth = tel.width || (e.isBoss ? e.radius * 1.6 : e.radius * 1.4);
          const color = tel.kind === 'slam' ? GOLD : e.color || '#ff5500';
          ctx.save();
          ctx.translate(e.x, e.y);
          ctx.rotate(angle);
          ctx.fillStyle = color;
          ctx.globalAlpha = 0.14 + 0.1 * pulse;
          ctx.fillRect(0, -corridorWidth * 0.5, len, corridorWidth);

          ctx.strokeStyle = color;
          ctx.globalAlpha = 0.65 + 0.3 * pulse;
          ctx.lineWidth = 2;
          ctx.setLineDash([12, 8]);
          ctx.strokeRect(0, -corridorWidth * 0.5, len, corridorWidth);
          ctx.setLineDash([]);
          ctx.restore();
        }
      }
      ctx.restore();
    }
  }

  _drawAdditiveFx(ctx, state, view, t) {
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';

    // Shockwaves (incl. Cryo Rings, Dash Nova, Boss Phase, Nuke, Mortar)
    const shockwaves = state.shockwaves || [];
    for (let i = 0; i < shockwaves.length; i++) {
      const sw = shockwaves[i];
      const alpha = clamp((sw.life || 0) / Math.max(0.001, sw.maxLife || 0.3), 0, 1);
      const r = safeRadius(sw.radius ?? 10, 0);
      const lw = sw.lineWidth || 4;
      ctx.strokeStyle = sw.color || CYAN;
      ctx.globalAlpha = alpha * 0.35;
      ctx.lineWidth = lw * 2.1;
      ctx.beginPath();
      ctx.arc(sw.x, sw.y, r, 0, Math.PI * 2);
      ctx.stroke();

      ctx.globalAlpha = alpha * 0.92;
      ctx.lineWidth = lw * 0.75;
      ctx.beginPath();
      ctx.arc(sw.x, sw.y, r, 0, Math.PI * 2);
      ctx.stroke();
    }

    // XP Gems
    const gems = state.gems || [];
    const p = state.player;
    for (let i = 0; i < gems.length; i++) {
      const g = gems[i];
      if (g.x < view.left - 30 || g.x > view.right + 30 || g.y < view.top - 30 || g.y > view.bottom + 30) continue;
      const r = g.value >= 20 ? 7.5 : g.value >= 14 ? 6 : 4.5;
      if (g.magnetized && p) {
        ctx.strokeStyle = g.color || LIME;
        ctx.globalAlpha = 0.45;
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(g.x, g.y);
        const dx = p.x - g.x;
        const dy = p.y - g.y;
        const d = Math.hypot(dx, dy) || 1;
        ctx.lineTo(g.x - (dx / d) * 12, g.y - (dy / d) * 12);
        ctx.stroke();
      }
      ctx.globalAlpha = 0.85;
      ctx.fillStyle = g.color || LIME;
      drawPolygon(ctx, [
        [g.x, g.y - r],
        [g.x + r * 0.75, g.y],
        [g.x, g.y + r],
        [g.x - r * 0.75, g.y],
      ]);
      ctx.fill();
      ctx.globalAlpha = 0.95;
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(g.x - 1.2, g.y - 1.2, 2.4, 2.4);
    }

    // Pickups (med, magnet, nuke) with low-life blink
    const pickups = state.pickups || [];
    for (let i = 0; i < pickups.length; i++) {
      const item = pickups[i];
      if ((item.life ?? 10) < 5 && Math.floor(t * 12) % 2 === 0) continue;
      const bob = Math.sin(t * 5 + i) * 3;
      const px = item.x;
      const py = item.y + bob;
      const col = item.kind === 'med' ? LIME : item.kind === 'magnet' ? CYAN : MAGENTA;

      ctx.globalAlpha = 0.35;
      ctx.strokeStyle = col;
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.arc(px, py, 14, 0, Math.PI * 2);
      ctx.stroke();

      ctx.globalAlpha = 0.95;
      ctx.strokeStyle = col;
      ctx.fillStyle = col;
      ctx.lineWidth = 2.5;
      if (item.kind === 'med') {
        ctx.fillRect(px - 2.5, py - 8, 5, 16);
        ctx.fillRect(px - 8, py - 2.5, 16, 5);
      } else if (item.kind === 'magnet') {
        ctx.beginPath();
        ctx.arc(px, py - 1, 7, Math.PI, 0, false);
        ctx.stroke();
        ctx.fillRect(px - 8, py - 1, 3, 7);
        ctx.fillRect(px + 5, py - 1, 3, 7);
      } else {
        drawRegularPoly(ctx, px, py, 9, 6, t * 2);
        ctx.stroke();
        ctx.fillStyle = '#ffffff';
        ctx.beginPath();
        ctx.arc(px, py, 3.5, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // Player dash afterimages (uses a.facing)
    const afterimages = state.afterimages || [];
    for (let i = 0; i < afterimages.length; i++) {
      const a = afterimages[i];
      const alpha = 0.45 * clamp((a.life || 0) / Math.max(0.001, a.maxLife || 0.22), 0, 1);
      ctx.save();
      ctx.translate(a.x, a.y);
      ctx.rotate(a.facing || 0);
      ctx.globalAlpha = alpha;
      ctx.strokeStyle = a.color || state.chassisColor || CYAN;
      ctx.lineWidth = 2;
      drawChassisPath(ctx, state.chassisId, state.player?.radius || 16);
      ctx.stroke();
      ctx.restore();
    }

    // Arc Railgun beams
    const beams = state.beams || [];
    for (let i = 0; i < beams.length; i++) {
      const b = beams[i];
      if (!b.points || b.points.length < 2) continue;
      const alpha = clamp((b.life || 0) / Math.max(0.001, b.maxLife || 0.22), 0, 1);
      const w = b.width || 3.5;

      ctx.beginPath();
      ctx.moveTo(b.points[0].x, b.points[0].y);
      for (let j = 1; j < b.points.length; j++) {
        ctx.lineTo(b.points[j].x, b.points[j].y);
      }
      ctx.strokeStyle = b.color || '#c084fc';
      ctx.globalAlpha = alpha * 0.42;
      ctx.lineWidth = w * 2.8;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.stroke();

      ctx.strokeStyle = '#ffffff';
      ctx.globalAlpha = alpha * 0.95;
      ctx.lineWidth = Math.max(1.5, w * 0.75);
      ctx.stroke();
    }

    // Player projectiles (pulse & prism)
    const projectiles = state.projectiles || [];
    for (let i = 0; i < projectiles.length; i++) {
      const pr = projectiles[i];
      if (pr.x < view.left - 30 || pr.x > view.right + 30 || pr.y < view.top - 30 || pr.y > view.bottom + 30) continue;
      const col = pr.color || CYAN;
      const r = pr.radius || 5.5;

      if (pr.kind === 'prism') {
        ctx.save();
        ctx.translate(pr.x, pr.y);
        ctx.rotate(t * 11 + (pr.id || i));
        ctx.globalAlpha = 0.55;
        ctx.fillStyle = col;
        drawRegularPoly(ctx, 0, 0, r * 1.45, 4, 0);
        ctx.fill();
        ctx.globalAlpha = 0.95;
        ctx.fillStyle = '#ffffff';
        drawRegularPoly(ctx, 0, 0, r * 0.7, 4, 0);
        ctx.fill();
        ctx.restore();
      } else {
        const ang = Math.atan2(pr.vy || 0, pr.vx || 1);
        ctx.save();
        ctx.translate(pr.x, pr.y);
        ctx.rotate(ang);
        ctx.globalAlpha = 0.45;
        ctx.fillStyle = col;
        ctx.fillRect(-r * 2.2, -r * 0.95, r * 3.6, r * 1.9);
        ctx.globalAlpha = 0.96;
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(-r * 1.4, -r * 0.42, r * 2.5, r * 0.84);
        ctx.restore();
      }
    }

    // Airborne Mortar shells (parabolic flight arc)
    const mortars = state.mortars || [];
    for (let i = 0; i < mortars.length; i++) {
      const m = mortars[i];
      const progress = clamp((m.elapsed || 0) / Math.max(0.01, m.flightTime || 0.62), 0, 1);
      const arcY = Math.sin(progress * Math.PI) * 92;
      const sx = m.x;
      const sy = m.y - arcY;

      ctx.globalAlpha = 0.3;
      ctx.strokeStyle = m.color || '#ff9500';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(m.x, m.y);
      ctx.lineTo(sx, sy);
      ctx.stroke();

      ctx.globalAlpha = 0.65;
      ctx.fillStyle = m.color || '#ff9500';
      ctx.beginPath();
      ctx.arc(sx, sy, m.evolved ? 11 : 8, 0, Math.PI * 2);
      ctx.fill();

      ctx.globalAlpha = 0.98;
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.arc(sx, sy, m.evolved ? 5 : 3.5, 0, Math.PI * 2);
      ctx.fill();
    }

    // Spark particles (short velocity streaks/rects, zero per-particle blur)
    const particles = state.particles || [];
    for (let i = 0; i < particles.length; i++) {
      const pt = particles[i];
      if (pt.x < view.left - 24 || pt.x > view.right + 24 || pt.y < view.top - 24 || pt.y > view.bottom + 24) continue;
      const alpha = clamp((pt.life || 0) / Math.max(0.001, pt.maxLife || 0.45), 0, 1);
      const sz = pt.size || 3;
      ctx.globalAlpha = alpha;
      const vx = pt.vx || 0;
      const vy = pt.vy || 0;
      if (vx * vx + vy * vy > 400) {
        ctx.strokeStyle = pt.color || '#ffffff';
        ctx.lineWidth = sz * 0.75;
        ctx.beginPath();
        ctx.moveTo(pt.x, pt.y);
        ctx.lineTo(pt.x - vx * 0.032, pt.y - vy * 0.032);
        ctx.stroke();
      } else {
        ctx.fillStyle = pt.color || '#ffffff';
        ctx.fillRect(pt.x - sz * 0.5, pt.y - sz * 0.5, sz, sz);
      }
    }

    ctx.restore();
  }

  _drawOrbitWeapons(ctx, state) {
    const weapons = state.weapons || [];
    for (let i = 0; i < weapons.length; i++) {
      const w = weapons[i];
      if (w.id !== 'orbit' || !Array.isArray(w.blades) || w.blades.length === 0) continue;
      for (let j = 0; j < w.blades.length; j++) {
        const b = w.blades[j];
        const col = b.outer ? GOLD : LIME;
        const r = safeRadius(b.r ?? 13, 0);
        ctx.save();
        ctx.translate(b.x, b.y);
        ctx.rotate((w.orbitAngle || 0) * (b.outer ? -2 : 2) + j);
        ctx.globalCompositeOperation = 'lighter';
        ctx.strokeStyle = col;
        ctx.lineWidth = 3.5;
        ctx.globalAlpha = 0.4;
        drawRegularPoly(ctx, 0, 0, r * 1.15, 4, 0);
        ctx.stroke();

        ctx.globalAlpha = 0.95;
        ctx.lineWidth = 2;
        drawRegularPoly(ctx, 0, 0, r, 4, 0);
        ctx.stroke();
        drawRegularPoly(ctx, 0, 0, r, 4, Math.PI * 0.25);
        ctx.stroke();

        ctx.fillStyle = '#ffffff';
        ctx.beginPath();
        ctx.arc(0, 0, r * 0.28, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
    }
  }

  _drawEnemies(ctx, state, view, t) {
    const enemies = state.enemies || [];
    for (let i = 0; i < enemies.length; i++) {
      const e = enemies[i];
      if (e.dead) continue;
      const r = safeRadius(e.radius ?? 16, 0);
      const pad = e.type === 'gravity' ? 260 : r + 80;
      if (
        e.x < view.left - pad ||
        e.x > view.right + pad ||
        e.y < view.top - pad ||
        e.y > view.bottom + pad
      ) {
        continue;
      }

      if (e.isBoss) {
        this._drawBoss(ctx, e, t);
      } else {
        this._drawRegularEnemy(ctx, e, t);
      }

      // Cryo chill / shatter indicator
      if ((e.slowTimer || 0) > 0) {
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.strokeStyle = e.shatter ? ICE_BRIGHT : ICE;
        ctx.lineWidth = e.shatter ? 2.2 : 1.5;
        ctx.globalAlpha = 0.78;
        ctx.beginPath();
        ctx.arc(e.x, e.y, r + 4, 0, Math.PI * 2);
        ctx.stroke();
        if (e.shatter) {
          drawRegularPoly(ctx, e.x, e.y, r + 7, 4, Math.PI * 0.25);
          ctx.stroke();
        }
        ctx.restore();
      }

      // Compact world-space HP bar for damaged bosses / elites / loot drone
      if (e.hp < e.maxHp && e.maxHp > 0 && (e.isBoss || r >= 17 || e.type === 'loot_drone')) {
        const bw = e.isBoss ? r * 1.8 : r * 2.1;
        const bh = e.isBoss ? 5 : 3.5;
        const bx = e.x - bw * 0.5;
        const by = e.y - r - (e.isBoss ? 18 : 11);
        const ratio = clamp(e.hp / e.maxHp, 0, 1);
        ctx.save();
        ctx.fillStyle = 'rgba(7, 8, 15, 0.85)';
        ctx.fillRect(bx - 1, by - 1, bw + 2, bh + 2);
        ctx.fillStyle = e.color || MAGENTA;
        ctx.fillRect(bx, by, bw * ratio, bh);
        ctx.restore();
      }
    }
  }

  _drawRegularEnemy(ctx, e, t) {
    const r = safeRadius(e.radius ?? 16, 0);
    const flash = (e.flashTimer || 0) > 0;
    const col = flash ? '#ffffff' : e.color || MAGENTA;

    ctx.save();

    // Gravity Well pull-field aura
    if (e.type === 'gravity') {
      ctx.save();
      ctx.strokeStyle = 'rgba(168, 85, 247, 0.22)';
      ctx.lineWidth = 1.5;
      ctx.setLineDash([8, 10]);
      ctx.beginPath();
      ctx.arc(e.x, e.y, 250, -t * 0.8, -t * 0.8 + Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.restore();
    }

    ctx.translate(e.x, e.y);

    if (e.type === 'swarmer') {
      ctx.rotate(e.facing || 0);
      drawPolygon(ctx, [
        [r * 1.15, 0],
        [-r * 0.85, -r * 0.82],
        [-r * 0.35, 0],
        [-r * 0.85, r * 0.82],
      ]);
    } else if (e.type === 'dasher') {
      ctx.rotate(e.facing || 0);
      drawPolygon(ctx, [
        [r * 1.35, 0],
        [-r * 0.2, -r * 0.85],
        [-r * 0.95, -r * 0.4],
        [-r * 0.55, 0],
        [-r * 0.95, r * 0.4],
        [-r * 0.2, r * 0.85],
      ]);
    } else if (e.type === 'sniper') {
      ctx.rotate(e.facing || 0);
      drawPolygon(ctx, [
        [r * 1.4, 0],
        [0, -r * 0.68],
        [-r * 0.95, 0],
        [0, r * 0.68],
      ]);
    } else if (e.type === 'splitter') {
      ctx.rotate(t * 1.8 + (e.id || 0));
      drawRegularPoly(ctx, 0, 0, r, 6, 0);
    } else if (e.type === 'mini_splitter') {
      ctx.rotate(e.facing || 0);
      drawRegularPoly(ctx, 0, 0, r, 3, 0);
    } else if (e.type === 'shieldbearer') {
      ctx.rotate(e.facing || 0);
      drawRegularPoly(ctx, 0, 0, r, 8, Math.PI / 8);
    } else if (e.type === 'gravity') {
      ctx.rotate(e.facing || 0);
      drawRegularPoly(ctx, 0, 0, r, 5, 0);
    } else if (e.type === 'loot_drone') {
      ctx.rotate(t * 3.2);
      drawRegularPoly(ctx, 0, 0, r, 4, 0);
    } else {
      drawRegularPoly(ctx, 0, 0, r, 6, e.facing || 0);
    }

    ctx.fillStyle = flash ? 'rgba(255, 255, 255, 0.85)' : 'rgba(7, 8, 15, 0.82)';
    ctx.fill();

    // 2-pass neon outline
    ctx.globalCompositeOperation = 'lighter';
    ctx.strokeStyle = col;
    ctx.globalAlpha = 0.35;
    ctx.lineWidth = 5;
    ctx.stroke();

    ctx.globalAlpha = 0.95;
    ctx.lineWidth = 2;
    ctx.stroke();

    // Archetype inner details
    if (e.type === 'splitter') {
      for (let k = 0; k < 3; k++) {
        const a = (k * Math.PI * 2) / 3;
        ctx.beginPath();
        ctx.arc(Math.cos(a) * r * 0.42, Math.sin(a) * r * 0.42, r * 0.22, 0, Math.PI * 2);
        ctx.fillStyle = col;
        ctx.fill();
      }
    } else if (e.type === 'gravity') {
      ctx.beginPath();
      ctx.arc(0, 0, r * 0.52, 0, Math.PI * 2);
      ctx.stroke();
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.arc(0, 0, r * 0.2, 0, Math.PI * 2);
      ctx.fill();
    } else if (e.type === 'loot_drone') {
      drawRegularPoly(ctx, 0, 0, r, 4, Math.PI * 0.25);
      ctx.stroke();
      ctx.rotate(-t * 3.2);
      const lifeRatio = clamp((e.lifeTimer ?? 16) / 16, 0, 1);
      ctx.strokeStyle = GOLD;
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.arc(0, 0, r + 6, -Math.PI * 0.5, -Math.PI * 0.5 + Math.PI * 2 * lifeRatio);
      ctx.stroke();
    } else if (e.type === 'shieldbearer') {
      // Front directional armor arc: [facing - 1.05, facing + 1.05] (already rotated by e.facing)
      ctx.strokeStyle = flash ? '#ffffff' : ICE_BRIGHT;
      ctx.globalAlpha = 0.4;
      ctx.lineWidth = 8;
      ctx.beginPath();
      ctx.arc(0, 0, r + 5, -1.05, 1.05);
      ctx.stroke();

      ctx.globalAlpha = 0.98;
      ctx.lineWidth = 3.5;
      ctx.beginPath();
      ctx.arc(0, 0, r + 5, -1.05, 1.05);
      ctx.stroke();
    }

    ctx.restore();
  }

  _drawBoss(ctx, boss, t) {
    const r = safeRadius(boss.radius ?? 46, 0);
    const flash = (boss.flashTimer || 0) > 0;
    const col = flash ? '#ffffff' : boss.color || MAGENTA;
    const spin = boss.spinAngle || t;
    const enraged = (boss.phase || 1) >= 2 || boss.hp < boss.maxHp * 0.5;

    ctx.save();
    ctx.translate(boss.x, boss.y);

    // Phase 2 enraged outer pulse ring
    if (enraged) {
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      ctx.strokeStyle = col;
      ctx.globalAlpha = 0.28 + 0.16 * Math.sin(t * 10);
      ctx.lineWidth = 3;
      ctx.setLineDash([12, 8]);
      ctx.beginPath();
      ctx.arc(0, 0, r + 14, spin * 0.7, spin * 0.7 + Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.restore();
    }

    if (boss.type === 'prism_hydra') {
      ctx.save();
      ctx.rotate(boss.facing || 0);
      drawPolygon(ctx, [
        [r * 1.12, -r * 0.35],
        [r * 0.4, -r * 0.9],
        [-r * 0.85, -r * 0.65],
        [-r * 0.55, 0],
        [-r * 0.85, r * 0.65],
        [r * 0.4, r * 0.9],
        [r * 1.12, r * 0.35],
        [r * 0.45, 0],
      ]);
      ctx.fillStyle = flash ? 'rgba(255,255,255,0.8)' : 'rgba(7, 8, 15, 0.86)';
      ctx.fill();
      ctx.globalCompositeOperation = 'lighter';
      ctx.strokeStyle = col;
      ctx.lineWidth = 6;
      ctx.globalAlpha = 0.32;
      ctx.stroke();
      ctx.lineWidth = 2.5;
      ctx.globalAlpha = 0.96;
      ctx.stroke();
      ctx.restore();

      // Orbiting satellite prism nodes
      ctx.globalCompositeOperation = 'lighter';
      ctx.strokeStyle = enraged ? MAGENTA : col;
      ctx.lineWidth = 2;
      for (let k = 0; k < 3; k++) {
        const a = spin + (k * Math.PI * 2) / 3;
        drawRegularPoly(ctx, Math.cos(a) * (r * 0.95), Math.sin(a) * (r * 0.95), 11, 3, a);
        ctx.stroke();
      }
    } else if (boss.type === 'singularity') {
      // Dark event horizon core + swirling golden accretion arcs
      ctx.fillStyle = flash ? 'rgba(255,255,255,0.8)' : BG_COLOR;
      ctx.beginPath();
      ctx.arc(0, 0, r * 0.78, 0, Math.PI * 2);
      ctx.fill();

      ctx.globalCompositeOperation = 'lighter';
      ctx.strokeStyle = col;
      ctx.lineWidth = 7;
      ctx.globalAlpha = 0.3;
      ctx.beginPath();
      ctx.arc(0, 0, r * 0.82, 0, Math.PI * 2);
      ctx.stroke();

      ctx.lineWidth = 3;
      ctx.globalAlpha = 0.95;
      ctx.stroke();

      const arcs = enraged ? 4 : 3;
      for (let k = 0; k < arcs; k++) {
        const a = spin * 2 + (k * Math.PI * 2) / arcs;
        ctx.strokeStyle = k % 2 === 0 ? GOLD : '#ff9500';
        ctx.beginPath();
        ctx.arc(0, 0, r + 4, a, a + 0.95);
        ctx.stroke();
      }
    } else {
      // Hexa-Warden: double counter-rotating neon hexagons + spoke nodes
      drawRegularPoly(ctx, 0, 0, r, 6, spin);
      ctx.fillStyle = flash ? 'rgba(255,255,255,0.8)' : 'rgba(7, 8, 15, 0.86)';
      ctx.fill();

      ctx.globalCompositeOperation = 'lighter';
      ctx.strokeStyle = col;
      ctx.lineWidth = 6;
      ctx.globalAlpha = 0.32;
      ctx.stroke();
      ctx.lineWidth = 2.5;
      ctx.globalAlpha = 0.98;
      ctx.stroke();

      drawRegularPoly(ctx, 0, 0, r * 0.62, 6, -spin * 1.4);
      ctx.strokeStyle = enraged ? GOLD : col;
      ctx.lineWidth = 2;
      ctx.stroke();

      const spokes = 6;
      for (let k = 0; k < spokes; k++) {
        const a = spin + (k * Math.PI * 2) / spokes;
        ctx.beginPath();
        ctx.moveTo(Math.cos(a) * r * 0.62, Math.sin(a) * r * 0.62);
        ctx.lineTo(Math.cos(a) * r * 1.05, Math.sin(a) * r * 1.05);
        ctx.stroke();
      }
    }

    ctx.restore();
  }

  _drawPlayer(ctx, state, t, overdriveActive, chromatic) {
    const p = state.player;
    if (!p) return;

    const r = safeRadius(p.radius ?? 16, 0);
    const color = overdriveActive ? GOLD : state.chassisColor || CYAN;
    const hitFlash = (p.hitFlash || 0) > 0;
    const flicker = (p.invulnTimer || 0) > 0 && Math.floor(t * 24) % 2 === 0;

    ctx.save();
    ctx.translate(p.x, p.y);
    if (flicker) ctx.globalAlpha = 0.42;

    // Overdrive aura ring
    if (overdriveActive) {
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      ctx.strokeStyle = GOLD;
      ctx.globalAlpha = 0.45 + 0.2 * Math.sin(t * 16);
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(0, 0, r + 11, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    // Chromatic phantom silhouettes on hit/overdrive
    if (chromatic > 0.01) {
      const offset = chromatic * 10;
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      ctx.globalAlpha = 0.5;
      ctx.lineWidth = 2;

      ctx.save();
      ctx.translate(-offset, 0);
      ctx.rotate(p.facing || 0);
      ctx.strokeStyle = MAGENTA;
      drawChassisPath(ctx, state.chassisId, r);
      ctx.stroke();
      ctx.restore();

      ctx.save();
      ctx.translate(offset, 0);
      ctx.rotate(p.facing || 0);
      ctx.strokeStyle = CYAN;
      drawChassisPath(ctx, state.chassisId, r);
      ctx.stroke();
      ctx.restore();

      ctx.restore();
    }

    // Main player ship silhouette
    ctx.save();
    ctx.rotate(p.facing || 0);
    drawChassisPath(ctx, state.chassisId, r);
    ctx.fillStyle = hitFlash ? '#ffffff' : 'rgba(7, 8, 15, 0.9)';
    ctx.fill();

    ctx.globalCompositeOperation = 'lighter';
    ctx.strokeStyle = hitFlash ? '#ffffff' : color;
    ctx.lineWidth = 6;
    ctx.globalAlpha *= 0.35;
    ctx.stroke();

    ctx.globalAlpha = flicker ? 0.55 : 0.98;
    ctx.lineWidth = 2.4;
    ctx.stroke();

    // Cockpit core accent
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(r * 0.22, 0, 3.2, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    // Aegis Capacitor shield bubble
    if (p.shieldReady) {
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      ctx.strokeStyle = ICE_BRIGHT;
      ctx.globalAlpha = 0.55 + 0.15 * Math.sin(t * 5);
      ctx.lineWidth = 2;
      drawRegularPoly(ctx, 0, 0, r + 9, 6, t * 0.6);
      ctx.stroke();
      ctx.restore();
    }

    // Dash charge pips beneath player
    const maxPips = p.maxDashCharges || 0;
    if (maxPips > 0) {
      const pipW = 7;
      const gap = 3;
      const totalW = maxPips * pipW + (maxPips - 1) * gap;
      const startX = -totalW * 0.5;
      const py = r + 10;
      for (let i = 0; i < maxPips; i++) {
        const filled = i < (p.dashCharges || 0);
        ctx.fillStyle = filled ? (overdriveActive ? GOLD : CYAN) : 'rgba(255, 255, 255, 0.2)';
        ctx.fillRect(startX + i * (pipW + gap), py, pipW, 3);
      }
    }

    ctx.restore();
  }

  _drawEnemyBullets(ctx, state, view) {
    const bullets = state.enemyBullets || [];
    if (bullets.length === 0) return;

    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    for (let i = 0; i < bullets.length; i++) {
      const b = bullets[i];
      if (b.x < view.left - 20 || b.x > view.right + 20 || b.y < view.top - 20 || b.y > view.bottom + 20) continue;
      const r = safeRadius(b.radius ?? 6.5, 0);
      ctx.globalAlpha = 0.45;
      ctx.fillStyle = b.color || MAGENTA;
      ctx.beginPath();
      ctx.arc(b.x, b.y, r * 1.45, 0, Math.PI * 2);
      ctx.fill();

      ctx.globalAlpha = 0.96;
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.arc(b.x, b.y, r * 0.58, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  _drawReticle(ctx, state, uiState, t) {
    const p = state.player;
    if (!p) return;

    const manual = !state.autoAim || state.manualAimOverride;
    const aim = state.aimWorld;

    if (manual && aim) {
      const col = state.manualAimOverride ? GOLD : CYAN;
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      ctx.strokeStyle = col;
      ctx.lineWidth = 2;
      ctx.globalAlpha = 0.9;

      ctx.beginPath();
      ctx.arc(aim.x, aim.y, 12, 0, Math.PI * 2);
      ctx.stroke();

      ctx.beginPath();
      ctx.moveTo(aim.x - 18, aim.y);
      ctx.lineTo(aim.x - 7, aim.y);
      ctx.moveTo(aim.x + 7, aim.y);
      ctx.lineTo(aim.x + 18, aim.y);
      ctx.moveTo(aim.x, aim.y - 18);
      ctx.lineTo(aim.x, aim.y - 7);
      ctx.moveTo(aim.x, aim.y + 7);
      ctx.lineTo(aim.x, aim.y + 18);
      ctx.stroke();
      ctx.restore();
      return;
    }

    // Auto-aim target lock bracket on nearest enemy
    const target = findNearestEnemyInRange(state, p.x, p.y, 720);
    if (target) {
      const br = (target.radius || 16) + 9 + Math.sin(t * 10) * 1.5;
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      ctx.strokeStyle = CYAN;
      ctx.lineWidth = 1.8;
      ctx.globalAlpha = 0.72;
      const arm = 6;
      const x0 = target.x - br;
      const x1 = target.x + br;
      const y0 = target.y - br;
      const y1 = target.y + br;
      ctx.beginPath();
      ctx.moveTo(x0, y0 + arm); ctx.lineTo(x0, y0); ctx.lineTo(x0 + arm, y0);
      ctx.moveTo(x1 - arm, y0); ctx.lineTo(x1, y0); ctx.lineTo(x1, y0 + arm);
      ctx.moveTo(x0, y1 - arm); ctx.lineTo(x0, y1); ctx.lineTo(x0 + arm, y1);
      ctx.moveTo(x1 - arm, y1); ctx.lineTo(x1, y1); ctx.lineTo(x1, y1 - arm);
      ctx.stroke();
      ctx.restore();
    }

    // Faint ghost cursor dot on desktop/mouse so pointer position stays discoverable
    if (aim && !uiState.isTouch && uiState.pointerActive !== false) {
      ctx.save();
      ctx.strokeStyle = 'rgba(0, 245, 255, 0.35)';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(aim.x, aim.y, 6, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }
  }

  _drawFloatingTexts(ctx, state) {
    const texts = state.floatingTexts || [];
    if (texts.length === 0) return;

    ctx.save();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    for (let i = 0; i < texts.length; i++) {
      const ft = texts[i];
      const alpha = clamp((ft.life || 0) / Math.max(0.001, ft.maxLife || 0.65), 0, 1);
      ctx.globalAlpha = alpha;
      ctx.font = `700 ${ft.size || 13}px ${FONT_FAMILY}`;
      ctx.lineWidth = 3;
      ctx.strokeStyle = 'rgba(7, 8, 15, 0.9)';
      ctx.strokeText(ft.text, ft.x, ft.y);
      ctx.fillStyle = ft.color || '#ffffff';
      ctx.fillText(ft.text, ft.x, ft.y);
    }
    ctx.restore();
  }

  _drawScreenOverlays(ctx, state, uiState, t, overdriveActive, chromatic) {
    const width = this.width;
    const height = this.height;

    // Overdrive vignette border
    if (overdriveActive) {
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      ctx.strokeStyle = GOLD;
      ctx.globalAlpha = 0.25 + 0.1 * Math.sin(t * 14);
      ctx.lineWidth = 10;
      ctx.strokeRect(5, 5, width - 10, height - 10);
      ctx.restore();
    }

    // Chromatic edge flash
    if (chromatic > 0.01) {
      const stripW = Math.max(4, chromatic * 26);
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      ctx.globalAlpha = clamp(chromatic * 1.1, 0, 0.45);
      ctx.fillStyle = MAGENTA;
      ctx.fillRect(0, 0, stripW, height);
      ctx.fillStyle = CYAN;
      ctx.fillRect(width - stripW, 0, stripW, height);
      ctx.restore();
    }

    // Pause dim
    if (uiState.paused || state.status === 'paused') {
      ctx.save();
      ctx.fillStyle = 'rgba(7, 8, 15, 0.55)';
      ctx.fillRect(0, 0, width, height);
      ctx.restore();
    }

    // Canvas Boss HP bar (unless DOM HUD explicitly hides it)
    if (state.activeBossId != null && !uiState.hideCanvasBossBar) {
      const boss = (state.enemies || []).find((e) => e.id === state.activeBossId && !e.dead);
      if (boss) {
        const barW = Math.min(460, width * 0.56);
        const barH = 12;
        const x = (width - barW) * 0.5;
        const y = 54;
        const ratio = clamp(boss.hp / Math.max(1, boss.maxHp), 0, 1);

        ctx.save();
        ctx.fillStyle = 'rgba(7, 8, 15, 0.85)';
        roundedRectPath(ctx, x - 6, y - 22, barW + 12, barH + 28, 6);
        ctx.fill();

        ctx.strokeStyle = boss.color || MAGENTA;
        ctx.lineWidth = 1.5;
        ctx.stroke();

        ctx.font = `700 12px ${FONT_FAMILY}`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillStyle = boss.color || MAGENTA;
        const phaseTag = (boss.phase || 1) >= 2 ? ' [PHASE 2]' : '';
        ctx.fillText(`${boss.name || 'BOSS'}${phaseTag}`, width * 0.5, y - 10);

        ctx.fillStyle = 'rgba(255, 255, 255, 0.12)';
        ctx.fillRect(x, y, barW, barH);
        ctx.fillStyle = boss.color || MAGENTA;
        ctx.fillRect(x, y, barW * ratio, barH);
        ctx.restore();
      }
    }

    // Cyber-arcade banner (guards optional subtext and clears visible HUD)
    if (state.banner && (state.banner.timer ?? 1) > 0) {
      const b = state.banner;
      const alpha = clamp((b.timer ?? 1) * 2.2, 0, 1);
      const col = b.color || CYAN;
      const boxW = Math.min(460, width * 0.82);
      const boxH = b.subtext ? 58 : 38;
      const hudBottom = Number.isFinite(uiState.hudBottom) ? Math.max(0, uiState.hudBottom) : 0;
      const rawBy = Math.max(height * 0.22, hudBottom + 14);
      const by = Math.min(rawBy, Math.max(8, height - boxH - 8));
      const bx = (width - boxW) * 0.5;

      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.fillStyle = 'rgba(7, 8, 15, 0.84)';
      roundedRectPath(ctx, bx, by, boxW, boxH, 8);
      ctx.fill();
      ctx.strokeStyle = col;
      ctx.lineWidth = 2;
      ctx.stroke();

      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = col;
      ctx.font = `800 20px ${FONT_FAMILY}`;
      ctx.fillText(b.text || '', width * 0.5, by + (b.subtext ? 21 : 19));

      if (b.subtext) {
        ctx.fillStyle = '#e2e8f0';
        ctx.font = `600 12px ${FONT_FAMILY}`;
        ctx.fillText(b.subtext, width * 0.5, by + 43);
      }
      ctx.restore();
    }

    // Touch virtual thumbstick overlay
    const stick = uiState.touchOverlay?.stick || uiState.stick;
    if (stick && stick.active) {
      const rad = safeRadius(stick.radius ?? 52, 0);
      ctx.save();
      ctx.strokeStyle = CYAN;
      ctx.fillStyle = 'rgba(0, 245, 255, 0.1)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(stick.originX, stick.originY, rad, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      ctx.globalCompositeOperation = 'lighter';
      ctx.fillStyle = 'rgba(0, 245, 255, 0.65)';
      ctx.beginPath();
      ctx.arc(stick.currentX, stick.currentY, 20, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
  }
}

export function createRenderer(canvas) {
  return new NeonRenderer(canvas);
}
