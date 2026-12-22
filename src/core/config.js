/** Every tunable number in the project lives here. */

export const STATION_ID = 'CMS';

/** Size of the deployment area in metres. */
export const WORLD = { width: 2000, height: 1250 };

/**
 * Kinds of equipment. None of the relay kinds make routing decisions:
 * they only forward packets along routes the central station sends out.
 *
 * rangeFactor   multiplies the configured radio range
 * terrainFactor how much of the terrain loss applies (tall masts see over it)
 * mains         powered from the grid, so the battery never drains
 * backhaul      has a wired or cellular line straight to the station
 */
export const NODE_KINDS = {
  station: { prefix: 'CMS', label: 'Central Management Station', rangeFactor: 1.3, terrainFactor: 0.6, mains: true },
  sensor: { prefix: 'S', label: 'Sensor', rangeFactor: 1, terrainFactor: 1, mains: false },
  tower: { prefix: 'T', label: 'Communication tower', rangeFactor: 2.2, terrainFactor: 0.35, mains: true },
  repeater: { prefix: 'R', label: 'Signal repeater', rangeFactor: 1.4, terrainFactor: 0.7, mains: true },
  gateway: { prefix: 'G', label: 'Gateway station', rangeFactor: 1.5, terrainFactor: 0.6, mains: true, backhaul: true },
};

export const TERRAIN_ORDER = ['open', 'farmland', 'forest', 'mountain', 'urban', 'water'];

export const TERRAIN_LABELS = {
  open: 'Open field',
  farmland: 'Farmland',
  forest: 'Forest',
  mountain: 'Mountain',
  urban: 'Urban',
  water: 'Water',
};

export const TERRAIN_PRESETS = {
  mixed: 'Mixed terrain',
  forest: 'Forest',
  mountainous: 'Mountainous',
  urban: 'Urban',
  open: 'Open field',
  agricultural: 'Agricultural',
};

export const STATUS = {
  ACTIVE: 'ACTIVE',
  DEGRADED: 'DEGRADED',
  SUSPECTED: 'SUSPECTED FAILURE',
  DEAD: 'DEAD',
  RECOVERING: 'RECOVERING',
  DISCONNECTED: 'DISCONNECTED',
};

export const ALGORITHMS = {
  dijkstra: "Dijkstra's algorithm",
  astar: 'A* search',
  bfs: 'Breadth-first search',
};

/** A fresh, mutable copy of the defaults. Times are in simulated seconds. */
export function createConfig() {
  return {
    radio: {
      range: 640, // metres in open field
      pathLossExponent: 3,
      sensitivityDbm: -100,
      noiseFloorDbm: -108,
      requiredSnrDb: 8,
      fadingDb: 1.1, // slow random drift of the signal
      weakMarginDb: 2.5, // below this a link counts as weak
      poorMarginDb: 0.7, // below this the sensor itself counts as degraded
    },
    /** Propagation rules: extra loss per 100 m crossed, and added noise at the receiver. */
    terrain: {
      open: { lossPer100m: 0, interferenceDb: 0 },
      farmland: { lossPer100m: 0.4, interferenceDb: 0 },
      forest: { lossPer100m: 1.8, interferenceDb: 0 },
      mountain: { lossPer100m: 7, interferenceDb: 0 },
      urban: { lossPer100m: 1.3, interferenceDb: 3.5 },
      water: { lossPer100m: 0.5, interferenceDb: 0 },
    },
    heartbeat: {
      interval: 3,
      missedThreshold: 3,
      timeout: 1.5, // how late a heartbeat may be before it counts as missed
      recoveryTimeout: 6, // how long a returning sensor must stay healthy
    },
    traffic: {
      dataInterval: 4,
      dataHopTime: 0.5, // slowed down so that packets can be seen
      controlHopTime: 0.2,
      maxAttempts: 4,
      capacity: 6, // packets per second a device handles before it is congested
    },
    energy: {
      idlePerSecond: 0.002,
      txPerPacket: 0.02,
      rxPerPacket: 0.008,
      controlFactor: 0.25,
      lowPercent: 20,
    },
    routing: {
      algorithm: 'dijkstra',
      hopCost: 1,
      weights: { distance: 1, signal: 2, loss: 2, congestion: 1, battery: 1.5, terrain: 0.6 },
      recoveringPenalty: 5,
      unsteadyPenalty: 3, // for a link that dropped recently; fades over unsteadyTime
      unsteadyTime: 60,
      switchGain: 0.25, // an unforced change must be at least this much cheaper
      holdTime: 15, // and the old route must be at least this old
      optimiseInterval: 5,
    },
  };
}
