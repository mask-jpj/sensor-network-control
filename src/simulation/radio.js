import { NODE_KINDS } from '../core/config.js';

/**
 * Radio propagation: log-distance path loss, plus loss for the terrain crossed,
 * plus interference at the receiving end.
 *
 *   RSSI   = sensitivity + 10 * n * log10(range / distance) - terrain loss
 *   SNR    = RSSI - (noise floor + interference)
 *   margin = SNR - required SNR        (a link needs a margin above 0 dB)
 */
export function radioRange(node, config) {
  return config.radio.range * NODE_KINDS[node.kind].rangeFactor * (node.rangeScale ?? 1);
}

export function linkBudget(a, b, terrain, config) {
  const { pathLossExponent, sensitivityDbm, noiseFloorDbm, requiredSnrDb } = config.radio;
  const distance = Math.max(1, Math.hypot(a.x - b.x, a.y - b.y));
  // Antenna gain helps in both directions, so a link's reach is the geometric mean.
  const reach = Math.sqrt(radioRange(a, config) * radioRange(b, config));
  const terrainFactor = (NODE_KINDS[a.kind].terrainFactor + NODE_KINDS[b.kind].terrainFactor) / 2;
  const terrainDb = terrain.lossBetween(a, b, config.terrain) * terrainFactor;
  const interferenceDb = Math.max(
    config.terrain[terrain.typeAt(a.x, a.y)].interferenceDb,
    config.terrain[terrain.typeAt(b.x, b.y)].interferenceDb,
  );
  const rssi = Math.min(-45, sensitivityDbm + 10 * pathLossExponent * Math.log10(reach / distance) - terrainDb);
  const snr = rssi - (noiseFloorDbm + interferenceDb);
  return { distance, terrainDb, interferenceDb, rssi, snr, margin: snr - requiredSnrDb };
}

/** Chance that one transmission attempt gets through, from the link margin. */
export function receptionRate(margin) {
  return margin <= 0 ? 0.5 : 1 - 0.4 * Math.exp(-margin / 3);
}
