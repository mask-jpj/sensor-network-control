import { STATION_ID } from '../core/config.js';
import { Graph } from './graph.js';
import { linkCost } from './cost.js';
import { SEARCH } from './algorithms.js';

/**
 * Pure route calculation. It gets the controller's records and known links, and
 * has no idea whether those came from a simulation or from real devices.
 */
export class RoutingEngine {
  constructor(config) {
    this.config = config;
  }

  /** Only devices that pass `usable` enter the graph, so dead sensors cannot be routed through. */
  buildGraph(records, links, usable) {
    const graph = new Graph();
    for (const record of records.values()) if (usable(record)) graph.addNode(record.id, record.x, record.y);
    for (const link of links.values()) {
      if (!graph.has(link.a) || !graph.has(link.b)) continue;
      for (const [from, to] of [[link.a, link.b], [link.b, link.a]]) {
        graph.addEdge(from, to, { ...linkCost(link, records.get(to), this.config), length: link.distance });
      }
    }
    return graph;
  }

  find(graph, source, algorithm = this.config.routing.algorithm, skip) {
    const result = SEARCH[algorithm](graph, source, STATION_ID, skip);
    if (!result) return null;
    return { ...result, ...graph.measure(result.path), hops: result.path.length - 1, algorithm };
  }

  /** The best route that differs from `path`: leave out each of its links in turn, and any that `skip` rejects. */
  runnerUp(graph, path, skip = () => false, algorithm = this.config.routing.algorithm) {
    let best = null;
    for (let i = 0; i < path.length - 1; i++) {
      const [from, to] = [path[i], path[i + 1]];
      const option = this.find(graph, path[0], algorithm, (edge) => (edge.from === from && edge.to === to) || skip(edge));
      const better = algorithm === 'bfs' ? option?.hops < best?.hops : option?.cost < best?.cost;
      if (option && (!best || better)) best = option;
    }
    return best;
  }

  compareAlgorithms(graph, source) {
    return Object.keys(SEARCH).map((name) => ({ name, result: this.find(graph, source, name) }));
  }
}
