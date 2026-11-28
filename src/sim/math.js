// Pure 2D vector helpers, deterministic PRNG, and spatial hash grid.

export function clamp(value, min, max) {
  return value < min ? min : value > max ? max : value;
}

export function lerp(a, b, t) {
  return a + (b - a) * t;
}

export function distSq(ax, ay, bx, by) {
  const dx = bx - ax;
  const dy = by - ay;
  return dx * dx + dy * dy;
}

export function dist(ax, ay, bx, by) {
  return Math.hypot(bx - ax, by - ay);
}

export function normalize(x, y) {
  const len = Math.hypot(x, y);
  if (len < 1e-6) return { x: 0, y: 0, len: 0 };
  return { x: x / len, y: y / len, len };
}

export function angleDiff(a, b) {
  let d = (b - a + Math.PI) % (Math.PI * 2);
  if (d < 0) d += Math.PI * 2;
  return d - Math.PI;
}

/**
 * Deterministic Mulberry32 PRNG for reproducible tests and runs.
 */
export function createRng(seed = 1337) {
  let s = (seed >>> 0) || 1;
  return {
    next() {
      s = (s + 0x6d2b79f5) >>> 0;
      let t = Math.imul(s ^ (s >>> 15), 1 | s);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    },
    range(min, max) {
      return min + this.next() * (max - min);
    },
    int(min, maxInclusive) {
      return Math.floor(this.range(min, maxInclusive + 1));
    },
    pick(list) {
      return list[Math.floor(this.next() * list.length)];
    },
  };
}

/**
 * Lightweight spatial hash grid for fast proximity queries at 60fps.
 */
export class SpatialHash {
  constructor(cellSize = 96) {
    this.cellSize = cellSize;
    this.cells = new Map();
    this.maxRadius = 0;
  }

  clear() {
    this.cells.clear();
    this.maxRadius = 0;
  }

  _key(cx, cy) {
    return (cx + 10000) * 20000 + (cy + 10000);
  }

  insert(entity) {
    const r = entity.radius || 0;
    if (r > this.maxRadius) this.maxRadius = r;
    const cx = Math.floor(entity.x / this.cellSize);
    const cy = Math.floor(entity.y / this.cellSize);
    const key = this._key(cx, cy);
    let bucket = this.cells.get(key);
    if (!bucket) {
      bucket = [];
      this.cells.set(key, bucket);
    }
    bucket.push(entity);
  }

  query(x, y, radius, out = []) {
    out.length = 0;
    const pad = this.maxRadius;
    const minX = Math.floor((x - radius - pad) / this.cellSize);
    const maxX = Math.floor((x + radius + pad) / this.cellSize);
    const minY = Math.floor((y - radius - pad) / this.cellSize);
    const maxY = Math.floor((y + radius + pad) / this.cellSize);
    const rSq = radius * radius;

    for (let cx = minX; cx <= maxX; cx++) {
      for (let cy = minY; cy <= maxY; cy++) {
        const bucket = this.cells.get(this._key(cx, cy));
        if (!bucket) continue;
        for (let i = 0; i < bucket.length; i++) {
          const item = bucket[i];
          const dx = item.x - x;
          const dy = item.y - y;
          const hitR = radius + (item.radius || 0);
          if (dx * dx + dy * dy <= hitR * hitR || dx * dx + dy * dy <= rSq) {
            out.push(item);
          }
        }
      }
    }
    return out;
  }
}
