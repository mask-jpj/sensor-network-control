import { STATION_ID, WORLD } from '../core/config.js';

const MARGIN = 70;
const STEADY_DB = 2.2; // enough margin to survive normal fading

/** A random spot on dry land that keeps some distance from existing devices. */
export function randomSpot(world, candidates = 6) {
  const { rng, terrain, nodes } = world;
  let best = null;
  for (let i = 0; i < candidates * 4 && (i < candidates || !best); i++) {
    const x = rng.between(MARGIN, WORLD.width - MARGIN);
    const y = rng.between(MARGIN, WORLD.height - MARGIN);
    if (terrain.typeAt(x, y) === 'water') continue;
    let gap = Infinity;
    for (const node of nodes.values()) gap = Math.min(gap, Math.hypot(node.x - x, node.y - y));
    if (!best || gap > best.gap) best = { x, y, gap };
  }
  return best ?? { x: WORLD.width / 2, y: WORLD.height / 2 };
}

/** Sensors that would cut others off from the station if they failed. */
export function criticalSensors(world) {
  const all = world.reachable();
  const critical = [];
  for (const id of all) {
    if (id === STATION_ID) continue;
    const cut = all.size - 1 - world.reachable(new Set([id])).size;
    if (cut > 0) critical.push({ id, cut });
  }
  return critical;
}

/**
 * Place sensors at random. Several layouts are drawn and the best connected one
 * is kept, because a network that starts in pieces shows nothing about rerouting.
 */
export function deploySensors(world, count, attempts = 40) {
  let best = null;
  for (let attempt = 0; attempt < attempts; attempt++) {
    clearSensors(world);
    for (let i = 0; i < count; i++) {
      const { x, y } = randomSpot(world, 5);
      world.addNode('sensor', x, y);
    }
    const reached = [...world.reachable(undefined, STEADY_DB)].filter((id) => world.nodes.get(id).kind === 'sensor').length;
    const weakPoints = reached === count ? criticalSensors(world).length : count;
    const score = reached * 100 - weakPoints;
    if (!best || score > best.score) best = { score, spots: sensorSpots(world) };
    if (reached === count && weakPoints === 0) break;
  }
  clearSensors(world);
  for (const { x, y } of best?.spots ?? []) world.addNode('sensor', x, y);
  relocateStragglers(world);
}

/** Sensors that ended up out of reach get new random spots until they have a steady link. */
function relocateStragglers(world) {
  for (let round = 0; round < 150; round++) {
    const steady = world.reachable(undefined, STEADY_DB);
    const stragglers = [...world.nodes.values()].filter((n) => n.kind === 'sensor' && !steady.has(n.id));
    if (!stragglers.length) return;
    for (const { id } of stragglers) {
      const { x, y } = randomSpot(world, 2);
      world.moveNode(id, x, y);
    }
  }
}

function sensorSpots(world) {
  return [...world.nodes.values()].filter((n) => n.kind === 'sensor').map(({ x, y }) => ({ x, y }));
}

function clearSensors(world) {
  for (const node of [...world.nodes.values()]) if (node.kind === 'sensor') world.removeNode(node.id);
  world.counters.sensor = 0;
}
