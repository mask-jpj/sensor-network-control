import { WORLD } from '../core/config.js';
import { linkBudget, radioRange } from './radio.js';

const CELL = 40;
export const COVERAGE_COLS = WORLD.width / CELL;
export const COVERAGE_ROWS = Math.ceil(WORLD.height / CELL);

/**
 * For each square of the map, the best link margin a new sensor would get there
 * from any device in `devices`. Terrain is included. Below 0 dB means no coverage.
 */
export function computeCoverage(devices, terrain, config) {
  const margins = new Float32Array(COVERAGE_COLS * COVERAGE_ROWS).fill(-99);
  let covered = 0;
  for (let r = 0; r < COVERAGE_ROWS; r++) {
    for (let c = 0; c < COVERAGE_COLS; c++) {
      const probe = { kind: 'sensor', x: (c + 0.5) * CELL, y: Math.min(WORLD.height - 1, (r + 0.5) * CELL) };
      let best = -99;
      for (const device of devices) {
        const reach = Math.sqrt(radioRange(device, config) * config.radio.range);
        if (Math.hypot(device.x - probe.x, device.y - probe.y) > reach) continue;
        best = Math.max(best, linkBudget(device, probe, terrain, config).margin);
        if (best > 15) break;
      }
      margins[r * COVERAGE_COLS + c] = best;
      if (best > 0) covered++;
    }
  }
  return { margins, share: covered / margins.length };
}

/** The free spot for one tower that best bridges a cut-off group and the rest, or null. */
export function findBridgeSpot(group, connected, occupied, terrain, config) {
  let best = null;
  for (let y = 40; y < WORLD.height; y += CELL) {
    for (let x = 40; x < WORLD.width; x += CELL) {
      if (occupied.some((node) => Math.hypot(node.x - x, node.y - y) < 90)) continue;
      const tower = { kind: 'tower', x, y };
      const strongest = (nodes) => Math.max(...nodes.map((node) => linkBudget(tower, node, terrain, config).margin));
      const margin = Math.min(strongest(group), strongest(connected));
      if (!best || margin > best.margin) best = { x, y, margin };
    }
  }
  return best && best.margin > 1.5 ? best : null;
}
