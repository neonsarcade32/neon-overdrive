# NEON OVERDRIVE

A fast, replayable **Neon Arena Roguelite** built with zero external dependencies, zero build steps, and zero CDN requests — engineered for iPadOS Safari (hardware keyboard + mouse/trackpad with automatic touch fallback) and desktop browsers.

**Live Playable URL:** [https://neonsarcade32.github.io/neon-overdrive/](https://neonsarcade32.github.io/neon-overdrive/)

## Features

- **3 Unlockable Starter Chassis:** `INTERCEPTOR` (Pulse Blaster), `VANGUARD` (Orbit Blades), and `PHANTOM` (Arc Railgun + twin dashes).
- **6 Weapons with Lv.5 Evolutions:** Pulse Blaster → Hyper Gatling, Arc Railgun → Tesla Storm, Orbit Blades → Saw Vortex, Nova Mortar → Solar Singularity, Prism Splitter → Ricochet Prism, and Cryo Ring → Absolute Zero.
- **11 Passives & Synergies + Rerolls:** Overclocked Trigger, High Voltage, Crit Surge, Twin Thrusters, Dash Nova, Chain Overload, Vampiric Core, Aegis Capacitor, Overdrive Amp, Nano Repair, and Grav-Magnet.
- **5 Permanent Armory Upgrades:** Hull Plating, Weapon Core, Thrusters, Magnet Coil, and Shard Chip persisted safely in `localStorage` (`neon_overdrive_v1`, with Safari Private Browsing fallback).
- **8 Enemy Archetypes & 3 Multi-Phase Bosses:** Swarmers, Dashers, Snipers, Splitters, directional Shieldbearers, Gravity Wells, Golden Loot Drones, plus Hexa-Warden, Prism Hydra, and Singularity Core on Wave 5+ encounters.
- **Perfect Dodge & Overdrive:** Graze enemy bullets during a dash to recharge Dash + build Overdrive (`100%` activates bullet-time + 1.85× fire rate).
- **Retina Canvas & Procedural Web Audio:** `DPR <= 2` Canvas 2D renderer with additive neon glow, enemy telegraphs, and synthesized SFX + adaptive synthwave pulse.

## Controls

| Action | Keyboard / Mouse / Trackpad | Touch Fallback (Auto-Detected) |
| --- | --- | --- |
| Move | `W A S D` or Arrow Keys | Left-side floating virtual thumbstick |
| Dash (Invulnerable + Graze) | `Space`, `Shift`, or Right-Click | `DASH` button (bottom-right) |
| Overdrive (at 100%) | `E` | `OVERDRIVE` button (bottom-right) |
| Aim Mode (Auto / Manual) | `Q` (or click HUD `AUTO`/`MANUAL`), Hold Left-Click for manual aim | Auto-Aim + HUD toggle |
| Pick Level-Up Module | `1`, `2`, `3` or Click Card | Tap Upgrade Card |
| Pause / Resume | `P` or `Esc` (or HUD `PAUSE`) | `PAUSE` button |
| Quick Restart | `R` | Pause / Game Over buttons |
| Quick Mute SFX / Music | `M` (SFX), HUD `SFX` / `BGM` buttons | HUD `SFX` / `BGM` buttons |

## Local Development & Verification

Serve the project over any static HTTP server (ES modules require HTTP, not `file://`):

```bash
npx serve .
# or
python -m http.server 8080
```

Run the deterministic simulation & storage unit suite:

```bash
npm test
```

Run the full opaque-box Playwright E2E suite (requires local Playwright + Chromium):

```bash
node tests/e2e.mjs --tier=all
```
