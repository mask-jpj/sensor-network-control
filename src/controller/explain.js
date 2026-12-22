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

/** Why a path that looks better on paper was not used. */
function whyAvoided({ path, cost, hops, relays }, algorithm) {
  const [size, amount] = algorithm === 'bfs' ? ['shorter', `needs only ${hops} ${hops === 1 ? 'hop' : 'hops'}`] : ['cheaper', `costs ${cost.toFixed(2)}`];
  const [first] = relays;
  const doubt = relays.length === 1
    ? `${first.id} has missed ${first.missed} ${first.missed === 1 ? 'heartbeat' : 'heartbeats'} and may be failing too`
    : `${list(relays.map((r) => r.id))} have missed heartbeats and may be failing too`;
  return ` A ${size} path, ${route(path)}, ${amount}, but ${doubt}, so it was not used.`;
}

export function whyThisRoute(change) {
  const { to, algorithm, cost, hops, parts, runnerUp, fromMeasure, avoided } = change;
  const relays = to.slice(1, -1);
  const via = relays.length ? `through ${list(relays)}` : 'straight to the station';
  const name = ALGORITHMS[algorithm];
  if (algorithm === 'bfs') {
    return `${name} chose the path ${via} because no ${avoided ? 'trusted' : 'working'} path has fewer hops (${hops}). It does not look at signal or battery.${avoided ? whyAvoided(avoided, algorithm) : ''}`;
  }
  let text = `${name} chose the path ${via} because it has the lowest total cost${avoided ? ' of all trusted paths' : ''}, ${cost.toFixed(2)}.`;
  if (avoided) text += whyAvoided(avoided, algorithm);
  if (fromMeasure) {
    const why = mainAdvantage(parts, fromMeasure.parts);
    text += ` The old route now costs ${fromMeasure.cost.toFixed(2)}${why ? `; the new one is better mainly because ${why}` : ''}.`;
  } else if (runnerUp) {
    const why = mainAdvantage(parts, runnerUp.parts);
    text += ` The next best ${avoided ? 'trusted ' : ''}path, ${route(runnerUp.path)}, costs ${runnerUp.cost.toFixed(2)}${why ? `; the chosen one is better mainly because ${why}` : ''}.`;
  } else {
    text += ` It is the only ${avoided ? 'trusted' : 'working'} path left.`;
  }
  return text;
}

export const silentText = (title, threshold) =>
  `${title} failed to respond after ${threshold} consecutive heartbeat ${threshold === 1 ? 'interval' : 'intervals'}. The controller removed it from the active routing graph.`;
