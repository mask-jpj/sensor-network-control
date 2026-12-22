/**
 * Path-finding algorithms. All three take the same arguments and return
 * { path, explored } or null when the goal cannot be reached.
 *
 * skip(edge) lets the caller leave an edge out without rebuilding the graph.
 */

class MinHeap {
  #items = [];

  get size() {
    return this.#items.length;
  }

  push(priority, value) {
    const items = this.#items;
    items.push({ priority, value });
    let i = items.length - 1;
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (items[parent].priority <= items[i].priority) break;
      [items[parent], items[i]] = [items[i], items[parent]];
      i = parent;
    }
  }

  pop() {
    const items = this.#items;
    const top = items[0];
    const last = items.pop();
    if (items.length) {
      items[0] = last;
      let i = 0;
      for (;;) {
        const left = 2 * i + 1;
        const right = left + 1;
        let smallest = i;
        if (left < items.length && items[left].priority < items[smallest].priority) smallest = left;
        if (right < items.length && items[right].priority < items[smallest].priority) smallest = right;
        if (smallest === i) break;
        [items[smallest], items[i]] = [items[i], items[smallest]];
        i = smallest;
      }
    }
    return top.value;
  }
}

function trace(previous, goal) {
  const path = [];
  for (let at = goal; at !== undefined; at = previous.get(at)) path.unshift(at);
  return path;
}

/** Dijkstra and A* are the same search. A* adds an estimate of the cost still to go. */
function bestFirst(graph, start, goal, estimate, skip) {
  if (!graph.has(start) || !graph.has(goal)) return null;
  const costs = new Map([[start, 0]]);
  const previous = new Map();
  const settled = new Set();
  const queue = new MinHeap();
  queue.push(estimate(start), start);
  while (queue.size) {
    const id = queue.pop();
    if (settled.has(id)) continue;
    settled.add(id);
    if (id === goal) return { path: trace(previous, goal), explored: settled.size };
    for (const edge of graph.neighbours(id)) {
      if (settled.has(edge.to) || skip?.(edge)) continue;
      const cost = costs.get(id) + edge.cost;
      if (cost < (costs.get(edge.to) ?? Infinity)) {
        costs.set(edge.to, cost);
        previous.set(edge.to, id);
        queue.push(cost + estimate(edge.to), edge.to);
      }
    }
  }
  return null;
}

/** Cheapest path, exploring outward in order of cost. */
export function dijkstra(graph, start, goal, skip) {
  return bestFirst(graph, start, goal, () => 0, skip);
}

/**
 * Cheapest path, exploring towards the goal first. The estimate is the straight
 * line distance times the cheapest cost per metre in the graph, which never
 * overestimates, so the result costs the same as Dijkstra's.
 */
export function aStar(graph, start, goal, skip) {
  const rate = graph.cheapestMetre;
  return bestFirst(graph, start, goal, (id) => graph.distance(id, goal) * rate, skip);
}

/** Path with the fewest hops. Ignores cost. */
export function breadthFirst(graph, start, goal, skip) {
  if (!graph.has(start) || !graph.has(goal)) return null;
  const previous = new Map();
  const seen = new Set([start]);
  const queue = [start];
  let explored = 0;
  while (queue.length) {
    const id = queue.shift();
    explored++;
    if (id === goal) return { path: trace(previous, goal), explored };
    for (const edge of graph.neighbours(id)) {
      if (seen.has(edge.to) || skip?.(edge)) continue;
      seen.add(edge.to);
      previous.set(edge.to, id);
      queue.push(edge.to);
    }
  }
  return null;
}

export const SEARCH = { dijkstra, astar: aStar, bfs: breadthFirst };
