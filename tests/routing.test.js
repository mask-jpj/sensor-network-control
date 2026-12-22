import { equal, near, ok, test } from './harness.js';
import { Graph } from '../src/routing/graph.js';
import { aStar, breadthFirst, dijkstra } from '../src/routing/algorithms.js';
import { batteryPenalty, linkCost } from '../src/routing/cost.js';
import { Rng } from '../src/core/rng.js';
import { createConfig } from '../src/core/config.js';

function graphOf(edges, spots) {
  const graph = new Graph();
  for (const [id, [x, y]] of Object.entries(spots)) graph.addNode(id, x, y);
  for (const [a, b, cost] of edges) {
    const length = graph.distance(a, b);
    graph.addEdge(a, b, { cost, parts: {}, length });
    graph.addEdge(b, a, { cost, parts: {}, length });
  }
  return graph;
}

const SQUARE = { A: [0, 0], B: [100, 0], C: [100, 100], D: [200, 0] };

test('Dijkstra prefers a longer path when it is cheaper', () => {
  const graph = graphOf([['A', 'D', 10], ['A', 'B', 2], ['B', 'C', 2], ['C', 'D', 2]], SQUARE);
  equal(dijkstra(graph, 'A', 'D').path, ['A', 'B', 'C', 'D']);
});

test('Breadth-first search takes the fewest hops whatever the cost', () => {
  const graph = graphOf([['A', 'D', 10], ['A', 'B', 2], ['B', 'C', 2], ['C', 'D', 2]], SQUARE);
  equal(breadthFirst(graph, 'A', 'D').path, ['A', 'D']);
});

test('All algorithms return null when there is no path', () => {
  const graph = graphOf([['A', 'B', 1]], SQUARE);
  for (const search of [dijkstra, aStar, breadthFirst]) equal(search(graph, 'A', 'D'), null);
});

test('Dijkstra matches brute force, and A* matches Dijkstra, on 300 random graphs', () => {
  const rng = new Rng(42);
  let saved = 0;
  for (let round = 0; round < 300; round++) {
    const spots = Object.fromEntries(Array.from({ length: 8 }, (_, i) => [`N${i}`, [rng.between(0, 1000), rng.between(0, 1000)]]));
    const ids = Object.keys(spots);
    const edges = [];
    for (let i = 0; i < 8; i++) for (let j = i + 1; j < 8; j++) if (rng.next() < 0.45) edges.push([ids[i], ids[j], rng.between(1, 9)]);
    const graph = graphOf(edges, spots);
    const best = bruteForce(graph, 'N0', 'N7');
    const viaDijkstra = dijkstra(graph, 'N0', 'N7');
    const viaAStar = aStar(graph, 'N0', 'N7');
    if (best === Infinity) {
      equal([viaDijkstra, viaAStar], [null, null]);
      continue;
    }
    near(graph.measure(viaDijkstra.path).cost, best, 1e-9, 'Dijkstra:');
    near(graph.measure(viaAStar.path).cost, best, 1e-9, 'A*:');
    equal(new Set(viaDijkstra.path).size, viaDijkstra.path.length, 'loop in path:');
    saved += viaDijkstra.explored - viaAStar.explored;
  }
  ok(saved > 0, 'A* should explore fewer nodes than Dijkstra overall');
});

function bruteForce(graph, at, goal, seen = new Set([at])) {
  if (at === goal) return 0;
  let best = Infinity;
  for (const edge of graph.neighbours(at)) {
    if (seen.has(edge.to)) continue;
    best = Math.min(best, edge.cost + bruteForce(graph, edge.to, goal, new Set([...seen, edge.to])));
  }
  return best;
}

test('Weak links, low batteries, load and terrain all raise the cost', () => {
  const config = createConfig();
  const link = { distance: 300, margin: 12, quality: 0.99, terrainDb: 0 };
  const relay = { kind: 'sensor', battery: 90, load: 0, status: 'ACTIVE' };
  const base = linkCost(link, relay, config).cost;
  ok(linkCost({ ...link, margin: 3 }, relay, config).cost > base, 'signal');
  ok(linkCost({ ...link, quality: 0.7 }, relay, config).cost > base, 'loss');
  ok(linkCost({ ...link, terrainDb: 6 }, relay, config).cost > base, 'terrain');
  ok(linkCost(link, { ...relay, battery: 12 }, config).cost > base, 'battery');
  ok(linkCost(link, { ...relay, load: 5 }, config).cost > base, 'congestion');
  ok(linkCost({ ...link, unsteady: 1 }, relay, config).cost > base, 'unsteady link');
  ok(batteryPenalty(5) > 3 * batteryPenalty(20), 'critical batteries should cost far more');
});
