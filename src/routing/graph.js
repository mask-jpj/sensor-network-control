/** Directed, weighted graph. Each edge keeps its cost split into parts for explanations. */
export class Graph {
  constructor() {
    this.nodes = new Map(); // id -> { id, x, y }
    this.edges = new Map(); // id -> Map(otherId -> edge)
  }

  addNode(id, x, y) {
    this.nodes.set(id, { id, x, y });
    this.edges.set(id, new Map());
  }

  addEdge(from, to, { cost, parts, length }) {
    this.edges.get(from).set(to, { from, to, cost, parts, length });
  }

  has(id) {
    return this.nodes.has(id);
  }

  edge(from, to) {
    return this.edges.get(from)?.get(to);
  }

  neighbours(id) {
    return this.edges.get(id)?.values() ?? [].values();
  }

  distance(a, b) {
    const p = this.nodes.get(a);
    const q = this.nodes.get(b);
    return Math.hypot(p.x - q.x, p.y - q.y);
  }

  /** Lowest cost per metre of any edge. Multiplied by distance it never overestimates. */
  get cheapestMetre() {
    if (this.cachedRate === undefined) {
      let rate = Infinity;
      for (const list of this.edges.values()) for (const edge of list.values()) rate = Math.min(rate, edge.cost / edge.length);
      this.cachedRate = Number.isFinite(rate) ? rate : 0;
    }
    return this.cachedRate;
  }

  /** Total cost of a path, or null if any part of it no longer exists. */
  measure(path) {
    let cost = 0;
    const parts = {};
    for (let i = 0; i < path.length - 1; i++) {
      const edge = this.edge(path[i], path[i + 1]);
      if (!edge) return null;
      cost += edge.cost;
      for (const [name, value] of Object.entries(edge.parts)) parts[name] = (parts[name] ?? 0) + value;
    }
    return { cost, parts };
  }
}
