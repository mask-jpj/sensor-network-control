import { WORLD, TERRAIN_ORDER } from '../core/config.js';
import { Rng } from '../core/rng.js';

const CELL = 20; // metres
const COLS = Math.ceil(WORLD.width / CELL);
const ROWS = Math.ceil(WORLD.height / CELL);
const INDEX = Object.fromEntries(TERRAIN_ORDER.map((type, i) => [type, i]));

/** Smooth fractal noise in the range 0..1, one value per terrain cell. */
function noiseField(rng, scale, octaves = 4) {
  const field = new Float32Array(COLS * ROWS);
  let amplitude = 1;
  let total = 0;
  for (let o = 0; o < octaves; o++) {
    const step = scale / 2 ** o;
    const gridCols = Math.ceil(COLS / step) + 2;
    const gridRows = Math.ceil(ROWS / step) + 2;
    const lattice = Float32Array.from({ length: gridCols * gridRows }, () => rng.next());
    for (let r = 0; r < ROWS; r++) {
      for (let c = 0; c < COLS; c++) {
        const gx = c / step;
        const gy = r / step;
        const x0 = Math.floor(gx);
        const y0 = Math.floor(gy);
        const sx = smooth(gx - x0);
        const sy = smooth(gy - y0);
        const at = (x, y) => lattice[y * gridCols + x];
        const top = at(x0, y0) * (1 - sx) + at(x0 + 1, y0) * sx;
        const bottom = at(x0, y0 + 1) * (1 - sx) + at(x0 + 1, y0 + 1) * sx;
        field[r * COLS + c] += amplitude * (top * (1 - sy) + bottom * sy);
      }
    }
    total += amplitude;
    amplitude *= 0.5;
  }
  return field.map((v) => v / total);
}

const smooth = (t) => t * t * (3 - 2 * t);

function quantile(field, q) {
  const sorted = Float32Array.from(field).sort();
  return sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];
}

function blur(field, passes = 3) {
  let source = field;
  for (let p = 0; p < passes; p++) {
    const target = new Float32Array(source.length);
    for (let r = 0; r < ROWS; r++) {
      for (let c = 0; c < COLS; c++) {
        let sum = 0;
        let n = 0;
        for (let dr = -2; dr <= 2; dr++) {
          for (let dc = -2; dc <= 2; dc++) {
            const rr = r + dr;
            const cc = c + dc;
            if (rr < 0 || cc < 0 || rr >= ROWS || cc >= COLS) continue;
            sum += source[rr * COLS + cc];
            n++;
          }
        }
        target[r * COLS + c] = sum / n;
      }
    }
    source = target;
  }
  return source;
}

/**
 * Each preset is a base type plus layers. A layer covers the given share of the
 * map, taken from the top of a noise field ("ridge" folds the noise into lines).
 */
const PRESETS = {
  mixed: { base: 'open', layers: [['farmland', 0.2, 'b'], ['forest', 0.22, 'a'], ['urban', 0.1, 'c'], ['mountain', 0.08, 'ridge'], ['water', 0.05, 'd']] },
  forest: { base: 'open', layers: [['forest', 0.62, 'a'], ['water', 0.05, 'd']] },
  mountainous: { base: 'open', layers: [['forest', 0.25, 'a'], ['mountain', 0.2, 'ridge'], ['water', 0.03, 'd']] },
  urban: { base: 'open', layers: [['farmland', 0.12, 'b'], ['urban', 0.55, 'a'], ['water', 0.05, 'river']] },
  open: { base: 'open', layers: [['farmland', 0.12, 'b'], ['forest', 0.05, 'a']] },
  agricultural: { base: 'farmland', layers: [['open', 0.2, 'b'], ['forest', 0.1, 'a'], ['urban', 0.05, 'c'], ['water', 0.05, 'river']] },
};

export class Terrain {
  constructor() {
    this.cell = CELL;
    this.cols = COLS;
    this.rows = ROWS;
    this.cells = new Uint8Array(COLS * ROWS);
    this.roughness = new Float32Array(COLS * ROWS).fill(0.5);
    this.elevation = new Float32Array(COLS * ROWS);
    this.preset = 'open';
    this.version = 0;
  }

  generate(preset, seed) {
    const rng = new Rng(seed);
    const fields = {
      a: noiseField(rng, 26),
      b: noiseField(rng, 20),
      c: noiseField(rng, 22),
      d: noiseField(rng, 24),
    };
    const fold = (field) => field.map((v) => 1 - Math.abs(2 * v - 1));
    fields.ridge = fold(noiseField(rng, 34, 3));
    fields.river = fold(noiseField(rng, 44, 2));

    const { base, layers } = PRESETS[preset];
    this.cells.fill(INDEX[base]);
    for (const [type, share, fieldName] of layers) {
      const field = fields[fieldName];
      const threshold = quantile(field, 1 - share);
      for (let i = 0; i < field.length; i++) if (field[i] > threshold) this.cells[i] = INDEX[type];
    }
    this.roughness = noiseField(rng, 18);
    this.preset = preset;
    this.#touch();
  }

  /** Paint a round patch of one terrain type. */
  paint(x, y, radius, type) {
    const value = INDEX[type];
    let changed = false;
    const c0 = Math.max(0, Math.floor((x - radius) / CELL));
    const c1 = Math.min(COLS - 1, Math.floor((x + radius) / CELL));
    const r0 = Math.max(0, Math.floor((y - radius) / CELL));
    const r1 = Math.min(ROWS - 1, Math.floor((y + radius) / CELL));
    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        const dx = (c + 0.5) * CELL - x;
        const dy = (r + 0.5) * CELL - y;
        if (dx * dx + dy * dy > radius * radius) continue;
        const i = r * COLS + c;
        if (this.cells[i] !== value) {
          this.cells[i] = value;
          changed = true;
        }
      }
    }
    if (changed) this.#touch();
    return changed;
  }

  typeAt(x, y) {
    const c = Math.min(COLS - 1, Math.max(0, Math.floor(x / CELL)));
    const r = Math.min(ROWS - 1, Math.max(0, Math.floor(y / CELL)));
    return TERRAIN_ORDER[this.cells[r * COLS + c]];
  }

  /** Extra signal loss in dB along a straight line, using the configured rules. */
  lossBetween(a, b, rules) {
    const length = Math.hypot(b.x - a.x, b.y - a.y);
    const steps = Math.max(1, Math.ceil(length / CELL));
    const perStep = length / steps / 100;
    // This runs for every pair of devices, so look the losses up by number, not by name.
    const lossOf = TERRAIN_ORDER.map((type) => rules[type].lossPer100m);
    const dx = (b.x - a.x) / steps / CELL;
    const dy = (b.y - a.y) / steps / CELL;
    let x = a.x / CELL + dx / 2;
    let y = a.y / CELL + dy / 2;
    let loss = 0;
    for (let i = 0; i < steps; i++, x += dx, y += dy) loss += lossOf[this.cells[(y | 0) * COLS + (x | 0)]];
    return loss * perStep;
  }

  /** Height is only drawn as contour lines. Radio loss comes from the terrain type. */
  #touch() {
    const mountain = blur(Float32Array.from(this.cells, (v) => (v === INDEX.mountain ? 1 : 0)));
    const water = blur(Float32Array.from(this.cells, (v) => (v === INDEX.water ? 1 : 0)), 2);
    this.elevation = this.roughness.map((h, i) => 0.42 * h + mountain[i] * (0.35 + 0.6 * h) - water[i] * 0.2);
    this.version++;
  }
}
