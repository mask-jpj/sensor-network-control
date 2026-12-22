import { ALGORITHMS } from '../core/config.js';

/** Turns routing decisions into sentences. Every number in them comes from the decision itself. */

export const route = (path) => (path ? path.join(' → ') : 'no route');

export const list = (items) => (items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`);

const REASONS = {
  hop: 'it needs fewer hops',
  distance: 'it covers a shorter distance',
  signal: 'its signal is stronger',
  loss: 'it loses fewer packets',
  congestion: 'its relays are less busy',
  battery: 'its relays have healthier batteries',
  terrain: 'it crosses easier terrain',
  recovering: 'it avoids a relay that is still recovering',
  unsteady: 'it avoids a link that dropped recently',
};

/** The cost part that favours `chosen` the most over `other`. */
function mainAdvantage(chosen, other) {
  let best = null;
  for (const name of Object.keys(REASONS)) {
    const saving = (other[name] ?? 0) - (chosen[name] ?? 0);
    if (saving > 0.02 && (!best || saving > best.saving)) best = { name, saving };
  }
  return best && REASONS[best.name];
}

export function whyThisRoute(change) {
  const { to, algorithm, cost, hops, parts, runnerUp, fromMeasure } = change;
  const relays = to.slice(1, -1);
  const via = relays.length ? `through ${list(relays)}` : 'straight to the station';
  const name = ALGORITHMS[algorithm];
  if (algorithm === 'bfs') {
    return `${name} chose the path ${via} because no working path has fewer hops (${hops}). It does not look at signal or battery.`;
  }
  let text = `${name} chose the path ${via} because it has the lowest total cost, ${cost.toFixed(2)}.`;
  if (fromMeasure) {
    const why = mainAdvantage(parts, fromMeasure.parts);
    text += ` The old route now costs ${fromMeasure.cost.toFixed(2)}${why ? `; the new one is better mainly because ${why}` : ''}.`;
  } else if (runnerUp) {
    const why = mainAdvantage(parts, runnerUp.parts);
    text += ` The next best path, ${route(runnerUp.path)}, costs ${runnerUp.cost.toFixed(2)}${why ? `; the chosen one is better mainly because ${why}` : ''}.`;
  } else {
    text += ' It is the only working path left.';
  }
  return text;
}

export const silentText = (title, threshold) =>
  `${title} failed to respond after ${threshold} consecutive heartbeat ${threshold === 1 ? 'interval' : 'intervals'}. The controller removed it from the active routing graph.`;
