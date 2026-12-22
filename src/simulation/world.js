import { NODE_KINDS, STATION_ID, WORLD } from '../core/config.js';
import { linkBudget, receptionRate } from './radio.js';

export const pairKey = (a, b) => (a < b ? `${a}|${b}` : `${b}|${a}`);

/**
 * The physical truth of the simulation: where devices are, whether they have
 * power, and which radios can hear each other. The controller never reads this.
 * It only learns what arrives in messages.
 */
export class World {
  constructor({ config, terrain, rng }) {
    this.config = config;
    this.terrain = terrain;
    this.rng = rng;
    this.nodes = new Map();
    this.links = new Map();
    this.byNode = new Map();
    this.counters = {};
  }

  nextId(kind) {
    if (kind === 'station') return STATION_ID;
    this.counters[kind] = (this.counters[kind] ?? 0) + 1;
    return `${NODE_KINDS[kind].prefix}-${String(this.counters[kind]).padStart(kind === 'sensor' ? 3 : 2, '0')}`;
  }

  addNode(kind, x, y, extra = {}) {
    const { rng } = this;
    const node = {
      id: this.nextId(kind),
      kind,
      x: Math.min(WORLD.width - 10, Math.max(10, x)),
      y: Math.min(WORLD.height - 10, Math.max(10, y)),
      rangeScale: 1,
      powered: true,
      powerLoss: null, // 'fault' or 'battery'
      blocked: false, // radio interruption
      weakDb: 0, // extra loss from the weak signal fault
      drainPerSecond: 0, // extra drain from the battery fault
      battery: NODE_KINDS[kind].mains ? 100 : rng.between(72, 100),
      route: null,
      routeVersion: 0,
      dataSeq: 0,
      heartbeatSeq: 0,
      nextHeartbeat: 0,
      nextData: 0,
      tx: 0,
      rx: 0,
      forwarded: 0,
      load: 0,
      uptime: 0,
      lastPulse: -10,
      pulseLost: false,
      readings: { temperature: rng.between(14, 27), humidity: rng.between(38, 72), pressure: rng.between(1002, 1022) },
      ...extra,
    };
    this.nodes.set(node.id, node);
    this.rebuildLinksFor(node.id);
    return node;
  }

  removeNode(id) {
    this.#dropLinks(id);
    this.byNode.delete(id);
    this.nodes.delete(id);
  }

  moveNode(id, x, y) {
    const node = this.nodes.get(id);
    node.x = Math.min(WORLD.width - 10, Math.max(10, x));
    node.y = Math.min(WORLD.height - 10, Math.max(10, y));
    this.rebuildLinksFor(id);
  }

  rebuildAllLinks() {
    this.links.clear();
    this.byNode.clear();
    const list = [...this.nodes.values()];
    for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) this.#connect(list[i], list[j]);
  }

  rebuildLinksFor(id) {
    this.#dropLinks(id);
    const node = this.nodes.get(id);
    for (const other of this.nodes.values()) if (other !== node) this.#connect(node, other);
  }

  /** Apply slow fading and injected faults to every link. */
  updateLinks(time) {
    for (const link of this.links.values()) this.#refresh(link, time);
  }

  linkBetween(a, b) {
    return this.links.get(pairKey(a, b));
  }

  /** True when a packet could physically cross from a to b right now. */
  canCarry(link) {
    if (!link?.inRange) return false;
    const a = this.nodes.get(link.a);
    const b = this.nodes.get(link.b);
    return Boolean(a?.powered && b?.powered && !a.blocked && !b.blocked);
  }

  usableLinks(id) {
    return [...(this.byNode.get(id)?.values() ?? [])].filter((link) => this.canCarry(link));
  }

  /** Ids that can physically reach the station, optionally over links with some margin to spare. */
  reachable(excluded = new Set(), minMargin = -Infinity) {
    const seen = new Set([STATION_ID]);
    const queue = [STATION_ID];
    while (queue.length) {
      const id = queue.shift();
      for (const link of this.usableLinks(id)) {
        const other = link.a === id ? link.b : link.a;
        if (seen.has(other) || excluded.has(other) || link.base.margin < minMargin) continue;
        seen.add(other);
        queue.push(other);
      }
    }
    return seen;
  }

  #connect(a, b) {
    const budget = linkBudget(a, b, this.terrain, this.config);
    const backhaul =
      (a.kind === 'station' && NODE_KINDS[b.kind].backhaul) || (b.kind === 'station' && NODE_KINDS[a.kind].backhaul);
    if (backhaul) Object.assign(budget, { margin: 24, rssi: -50, snr: 32, terrainDb: 0 });
    if (budget.margin < -6) return;
    const key = pairKey(a.id, b.id);
    const link = {
      key,
      a: a.id < b.id ? a.id : b.id,
      b: a.id < b.id ? b.id : a.id,
      backhaul: Boolean(backhaul),
      base: budget,
      distance: budget.distance,
      terrainDb: budget.terrainDb,
      phase: (hash(key) % 628) / 100,
      pace: 0.05 + (hash(`${key}~`) % 100) / 900,
      inRange: budget.margin > 0,
      state: budget.margin > this.config.radio.weakMarginDb ? 'healthy' : 'weak',
    };
    this.links.set(key, link);
    for (const [self, other] of [[a.id, b.id], [b.id, a.id]]) {
      if (!this.byNode.has(self)) this.byNode.set(self, new Map());
      this.byNode.get(self).set(other, link);
    }
    this.#refresh(link, 0);
  }

  #refresh(link, time) {
    const { fadingDb, weakMarginDb } = this.config.radio;
    const a = this.nodes.get(link.a);
    const b = this.nodes.get(link.b);
    const drift = link.backhaul
      ? 0
      : fadingDb * (0.6 * Math.sin(time * link.pace + link.phase) + 0.4 * Math.sin(time * link.pace * 2.7 + link.phase * 3));
    const change = drift - a.weakDb - b.weakDb;
    link.margin = link.base.margin + change;
    link.rssi = link.base.rssi + change;
    link.snr = link.base.snr + change;
    link.quality = receptionRate(link.margin);
    // Two thresholds each, so that a link on the edge does not flicker.
    link.inRange = link.inRange ? link.margin > -0.3 : link.margin > 0.7;
    link.state = link.state === 'healthy' ? (link.margin < weakMarginDb - 0.5 ? 'weak' : 'healthy') : link.margin > weakMarginDb + 0.5 ? 'healthy' : 'weak';
  }

  #dropLinks(id) {
    for (const [other, link] of this.byNode.get(id) ?? []) {
      this.links.delete(link.key);
      this.byNode.get(other)?.delete(id);
    }
    this.byNode.set(id, new Map());
  }
}

function hash(text) {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return h >>> 0;
}
