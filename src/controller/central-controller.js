import { ALGORITHMS, STATION_ID, STATUS } from '../core/config.js';
import { Emitter } from '../core/emitter.js';
import { HeartbeatMonitor } from '../monitoring/heartbeat-monitor.js';
import { RoutingEngine } from '../routing/routing-engine.js';
import { list, route, silentText, whyThisRoute } from './explain.js';

const pairKey = (a, b) => (a < b ? `${a}|${b}` : `${b}|${a}`);
const TOPOLOGY_INTERVAL = 0.25;
const RESEND_AFTER = 5;
const TRIGGER_PRIORITY = ['timeout', 'link', 'operator', 'returned', 'optimise'];

/**
 * The central entity, and the only place where decisions are made. Everything it
 * knows arrives through the transport: heartbeats, neighbour reports, readings
 * and acknowledgements. It never looks inside the simulation.
 *
 * Emits 'log', 'decision' and 'status'.
 */
export class CentralController extends Emitter {
  constructor({ config, transport }) {
    super();
    this.config = config;
    this.transport = transport;
    this.engine = new RoutingEngine(config);
    this.records = new Map();
    this.links = new Map(); // links the controller believes in
    this.failedLinks = new Map(); // key -> { a, b, since, alarming }
    this.drops = new Map(); // key -> { count, last }: links that dropped by themselves
    this.graph = null;
    this.decisions = [];
    this.waiting = new Set(); // broken routes whose only replacement uses a suspected relay
    this.triggers = [];
    this.routeChanges = 0;
    this.routeVersion = 0;
    this.now = 0;
    this.topologyDue = 0;
    this.optimiseDue = 0;
    this.commissioned = false;
    this.activity = 'Waiting for the simulation to start';
    this.monitor = new HeartbeatMonitor(config, {
      onMissed: (record) => this.#onMissed(record),
      onTimeout: (record) => this.#onTimeout(record),
      onReturn: (record) => this.#onReturn(record),
      onRecovered: (record) => this.#onRecovered(record),
    });
    transport.on('message', (message) => this.#receive(message));
    transport.on('ack', (ack) => this.#acknowledged(ack));
  }

  // ---- Device register (kept by the operator) -------------------------------

  register({ id, kind, x, y }) {
    this.records.set(id, {
      id,
      kind,
      x,
      y,
      status: STATUS.DISCONNECTED,
      statusReason: 'It has not been heard yet.',
      lastHeartbeat: kind === 'station' ? this.now : null,
      missed: 0,
      timedOut: null, // DEAD or DISCONNECTED once the threshold is reached
      timedOutAt: 0,
      recoveringSince: null,
      battery: 100,
      load: 0,
      uptime: 0,
      tx: 0,
      rx: 0,
      forwarded: 0,
      readings: null,
      neighbours: new Map(),
      latencyMs: null,
      lastSeq: null,
      outcomes: [], // recent data packets: 1 arrived, 0 lost
      route: null,
      previousRoute: null,
      confirmedVersion: 0,
      sentAt: 0,
    });
  }

  unregister(id) {
    this.records.delete(id);
    this.waiting.delete(id);
    this.#forgetLinks(id);
    for (const [key, link] of this.failedLinks) if (link.a === id || link.b === id) this.failedLinks.delete(key);
  }

  relocate(id, x, y) {
    Object.assign(this.records.get(id), { x, y });
    this.#forgetLinks(id);
  }

  /** Old measurements are worthless once a device or the terrain has changed. */
  forgetAllLinks() {
    for (const id of this.records.keys()) this.#forgetLinks(id);
  }

  #forgetLinks(id) {
    this.records.get(id)?.neighbours.clear();
    for (const record of this.records.values()) record.neighbours.delete(id);
    for (const [key, link] of this.links) if (link.a === id || link.b === id) this.links.delete(key);
  }

  /**
   * The operator changed something. Look at every route again, now.
   * A preview (while dragging or painting) updates routes without recording a
   * decision. The final call then compares against the routes from before.
   */
  operatorChange(text, { preview = false } = {}) {
    if (preview) {
      this.beforePreview ??= new Map([...this.records.values()].map((r) => [r.id, r.route]));
    } else if (this.beforePreview) {
      for (const [id, old] of this.beforePreview) if (this.records.has(id)) this.records.get(id).route = old;
      this.beforePreview = null;
    }
    this.preview = preview;
    this.#readStation();
    this.triggers.push({ type: 'operator', text });
    this.#updateTopology({ quiet: true });
    this.#recalculate();
    this.preview = false;
    this.#updateStatuses();
  }

  restartHeartbeatCounting() {
    this.monitor.restart(this.records, this.now);
  }

  // ---- Main loop -------------------------------------------------------------

  tick(now) {
    this.now = now;
    this.monitor.check(this.records, now);
    if (now >= this.topologyDue || this.triggers.length) {
      this.topologyDue = now + TOPOLOGY_INTERVAL;
      this.#readStation();
      this.#updateTopology();
      if (now >= this.optimiseDue) {
        this.optimiseDue = now + this.config.routing.optimiseInterval;
        this.triggers.push({ type: 'optimise', text: 'Routine check for better routes.' });
      }
      this.#adoptNewcomers();
      if (this.triggers.length) this.#recalculate();
      this.#resendRoutes();
    }
    this.#updateStatuses();
  }

  // ---- Incoming messages -----------------------------------------------------

  #receive(message) {
    const record = this.records.get(message.id);
    if (!record) return;
    if (message.latencyMs !== null) {
      record.latencyMs = record.latencyMs === null ? message.latencyMs : record.latencyMs * 0.7 + message.latencyMs * 0.3;
    }
    if (message.type === 'data') {
      const gap = record.lastSeq === null ? 0 : message.seq - record.lastSeq - 1;
      if (gap >= 0) {
        for (let i = 0; i < Math.min(gap, 15); i++) record.outcomes.push(0);
        record.outcomes.push(1);
        record.outcomes = record.outcomes.slice(-15);
        record.lastSeq = message.seq;
      }
      record.readings = message.readings;
      this.#log('communication', `Reading received from ${message.id} over ${message.path.length - 1} ${message.path.length === 2 ? 'hop' : 'hops'}.`, [message.id], { routine: true });
      return;
    }
    const { battery, load, uptime, tx, rx, forwarded, readings, routeVersion } = message;
    Object.assign(record, { battery, load, uptime, tx, rx, forwarded, readings, confirmedVersion: routeVersion });
    record.neighbours = new Map(message.neighbours.map((entry) => [entry.id, entry]));
    this.monitor.received(record, this.now);
    this.activity = `Heartbeat received from ${message.id}`;
    if (message.latencyMs !== null) this.#log('communication', `Heartbeat received from ${message.id}.`, [message.id], { routine: true });
  }

  #readStation() {
    const station = this.records.get(STATION_ID);
    if (!station) return;
    station.neighbours = new Map(this.transport.stationNeighbours().map((entry) => [entry.id, entry]));
    station.lastHeartbeat = this.now;
  }

  #acknowledged({ id, version }) {
    const record = this.records.get(id);
    if (!record?.route || record.route.version !== version) return;
    record.confirmedVersion = version;
    if (record.route.announce) {
      record.route.announce = false;
      this.#log('routing', `${id} confirmed its new route. Data can flow again.`, [id], { severity: 'good' });
    }
  }

  // ---- Heartbeat events ------------------------------------------------------

  #onMissed(record) {
    const { missedThreshold } = this.config.heartbeat;
    this.activity = `Checking ${record.id}: heartbeat overdue`;
    this.#log('failure', `${this.#title(record)} missed heartbeat ${record.missed} of ${missedThreshold}.`, [record.id], { severity: 'warning' });
  }

  #onTimeout(record) {
    const { missedThreshold } = this.config.heartbeat;
    const title = this.#title(record);
    if (record.timedOut === STATUS.DEAD) {
      this.#log('failure', `${title} marked as DEAD (heartbeat timeout). A crash and a blocked radio look the same from here.`, [record.id], { severity: 'critical' });
      this.triggers.push({ type: 'timeout', subject: record.id, text: silentText(title, missedThreshold) });
    } else {
      this.#log('failure', `${title} is unreachable. Its known neighbours are silent too, so it may still be working but cut off.`, [record.id], { severity: 'critical' });
      this.triggers.push({ type: 'timeout', subject: record.id, text: `${title} and all of its known neighbours went silent, so the controller cannot reach it.` });
    }
  }

  #onReturn(record) {
    this.#log('failure', `Communication restored with ${record.id}. Watching it for ${this.config.heartbeat.recoveryTimeout} s before trusting it as a relay.`, [record.id], { severity: 'good' });
    for (const [key, link] of this.failedLinks) if (link.a === record.id || link.b === record.id) this.failedLinks.delete(key);
    this.triggers.push({ type: 'returned', subject: record.id, text: `${this.#title(record)} is sending heartbeats again.` });
  }

  #onRecovered(record) {
    this.#log('failure', `${this.#title(record)} recovered and can forward packets again.`, [record.id], { severity: 'good' });
    this.triggers.push({ type: 'returned', subject: record.id, text: `${this.#title(record)} finished its recovery period.` });
  }

  // ---- Topology --------------------------------------------------------------

  /**
   * Merge neighbour reports into one list of links. A link counts as gone when
   * both ends stopped reporting it. If only one end did, the other end may have
   * failed, and that is for the heartbeat monitor to decide.
   */
  #updateTopology({ quiet = false } = {}) {
    const next = new Map();
    for (const record of this.records.values()) {
      if (record.timedOut) continue;
      for (const [otherId, entry] of record.neighbours) {
        const other = this.records.get(otherId);
        if (!other || other.timedOut) continue;
        const key = pairKey(record.id, otherId);
        const known = next.get(key);
        // Prefer the weaker of the two measurements.
        if (!known || entry.margin < known.margin) {
          next.set(key, { ...entry, key, a: key.split('|')[0], b: key.split('|')[1] });
        }
      }
    }
    if (this.commissioned) this.#compareLinks(next, quiet);
    for (const [key, link] of next) link.unsteady = this.#unsteadiness(key);
    this.links = next;
  }

  #compareLinks(next, quiet) {
    const inUse = this.#linksInUse();
    const lost = [];
    for (const [key, link] of this.links) {
      const now = next.get(key);
      if (!now) {
        const silent = [link.a, link.b].find((id) => this.records.get(id)?.timedOut);
        // Links that nobody used and that merely faded out are not worth an alarm.
        this.failedLinks.set(key, { a: link.a, b: link.b, since: this.now, alarming: Boolean(silent) || inUse.has(key) });
        if (!silent && !quiet) {
          this.drops.set(key, { count: this.#unsteadiness(key) + 1, last: this.now });
          this.#log('communication', `Link ${link.a} to ${link.b} was lost: the signal is too weak.`, [link.a, link.b], { severity: 'warning', routine: !inUse.has(key) });
          if (inUse.has(key)) lost.push(link);
        }
      } else if (now.state !== link.state && !quiet) {
        const weak = now.state === 'weak';
        this.#log('communication', `Link ${link.a} to ${link.b} ${weak ? 'degraded' : 'is healthy again'} (${now.rssi.toFixed(0)} dBm).`, [link.a, link.b], {
          severity: weak ? 'warning' : 'good',
          routine: !inUse.has(key),
        });
      }
    }
    for (const key of next.keys()) this.failedLinks.delete(key);
    for (const link of lost) this.triggers.push({ type: 'link', subject: `${link.a} to ${link.b}`, text: `The link between ${link.a} and ${link.b} became too weak to use.` });
  }

  /** 1 right after a link dropped, more if it keeps dropping, fading to 0 over time. */
  #unsteadiness(key) {
    const drop = this.drops.get(key);
    return drop ? Math.min(3, drop.count) * Math.exp(-(this.now - drop.last) / this.config.routing.unsteadyTime) : 0;
  }

  #linksInUse() {
    const keys = new Set();
    for (const { route: r } of this.records.values()) {
      if (r) for (let i = 0; i < r.path.length - 1; i++) keys.add(pairKey(r.path[i], r.path[i + 1]));
    }
    return keys;
  }

  // ---- Routing ---------------------------------------------------------------

  buildGraph() {
    return this.engine.buildGraph(this.records, this.links, (record) => !record.timedOut && record.lastHeartbeat !== null);
  }

  /** A sensor that is heard but has no route may have become reachable. */
  #adoptNewcomers() {
    this.#retryWaiting();
    const waiting = [...this.records.values()].filter((r) => r.kind === 'sensor' && !r.timedOut && r.lastHeartbeat !== null && !r.route);
    if (!waiting.length || this.triggers.length) return;
    const graph = this.buildGraph();
    const ready = waiting.filter((r) => this.engine.find(graph, r.id, 'bfs'));
    if (ready.length) this.triggers.push({ type: 'returned', subject: ready[0].id, text: `A path to ${list(ready.map((r) => r.id))} is available again.` });
  }

  /** The suspected relay may have turned out fine, or a steadier path may have appeared. */
  #retryWaiting() {
    if (!this.waiting.size || this.triggers.length) return;
    const graph = this.buildGraph();
    const ready = [...this.waiting].filter((id) => graph.has(id) && this.#findSteady(graph, id));
    if (ready.length) this.triggers.push({ type: 'link', subject: ready[0], text: `The route of ${list(ready)} was broken and a trusted path is available now.` });
  }

  #isOverdue = (id) => this.records.get(id).missed > 0;

  /** A route that avoids relays with overdue heartbeats. */
  #findSteady(graph, id) {
    return this.engine.find(graph, id, undefined, (edge) => this.#isOverdue(edge.to));
  }

  /** The better path that was passed over because of overdue relays, if there is one. */
  #avoidedPath(graph, { id, cost, hops, algorithm }) {
    const option = this.engine.find(graph, id);
    const better = algorithm === 'bfs' ? option.hops < hops : option.cost < cost - 0.005;
    if (!better) return null;
    const relays = option.path.slice(1, -1).filter(this.#isOverdue).map((relay) => ({ id: relay, missed: this.records.get(relay).missed }));
    return { path: option.path, cost: option.cost, hops: option.hops, relays };
  }

  #recalculate() {
    const triggers = this.triggers.sort((a, b) => TRIGGER_PRIORITY.indexOf(a.type) - TRIGGER_PRIORITY.indexOf(b.type));
    this.triggers = [];
    const [main] = triggers;
    const { algorithm } = this.config.routing;
    const graph = (this.graph = this.buildGraph());
    const first = !this.commissioned;
    const changes = [];
    const cutOff = [];

    for (const record of this.records.values()) {
      if (record.kind !== 'sensor') continue;
      const old = record.route;
      if (record.timedOut || record.lastHeartbeat === null) {
        this.waiting.delete(record.id);
        record.route = null;
        continue;
      }
      const current = old && graph.measure(old.path);
      // While handling a failure, leave working routes alone.
      if (current && (main.type === 'timeout' || main.type === 'link')) continue;
      const steady = this.#findSteady(graph, record.id);
      const best = steady ?? this.engine.find(graph, record.id);
      if (best && !steady && old && !current && (main.type === 'timeout' || main.type === 'link')) {
        // Every other path uses a relay that is overdue itself. Wait for its verdict.
        this.waiting.add(record.id);
        continue;
      }
      this.waiting.delete(record.id);
      if (!best) {
        if (old || first) cutOff.push({ id: record.id, from: old?.path ?? null });
        record.route = null;
        continue;
      }
      if (current) {
        Object.assign(old, current);
        if (!this.#worthSwitching(old, best, main.type)) continue;
      }
      changes.push({
        id: record.id,
        from: old?.path ?? null,
        fromCost: old?.cost ?? null,
        fromMeasure: current ? { ...current } : null,
        to: best.path,
        cost: best.cost,
        parts: best.parts,
        hops: best.hops,
        explored: best.explored,
        algorithm,
        trusted: Boolean(steady),
      });
    }

    this.commissioned = true;
    if (this.preview) {
      for (const { id, to, cost, parts, hops } of changes) {
        this.records.get(id).route = { path: to, cost, parts, hops, algorithm, since: this.now, version: this.routeVersion, why: '' };
      }
      return;
    }
    if (!changes.length && !cutOff.length) {
      if (main.type === 'timeout' && !this.waiting.size) this.#log('routing', `${main.text} No active route went through it, so nothing had to change.`, [main.subject]);
      return;
    }

    if (!first && main.type !== 'optimise') {
      this.activity = `Calculating alternative routes with ${ALGORITHMS[algorithm]}`;
      this.#log('controller', `${main.text} Calculating new routes for ${this.#name([...changes, ...cutOff].map((c) => c.id))} with ${ALGORITHMS[algorithm]}.`, this.#subjects(main));
    }
    for (const change of changes) this.#applyChange(change, graph, { first, main, many: changes.length > 8 });
    for (const { id, from } of cutOff) {
      this.#log('routing', `No valid route exists for ${id}. It is disconnected.${from ? ` Its last route was ${route(from)}.` : ''}`, [id], { severity: 'critical' });
    }
    this.#recordDecision({ main, triggers, changes, cutOff, algorithm, first });
  }

  /** Avoid flapping: a working route is replaced only for a clear gain. */
  #worthSwitching(old, best, trigger) {
    if (best.path.join() === old.path.join()) return false;
    const { switchGain, holdTime, algorithm } = this.config.routing;
    const byOperator = trigger === 'operator';
    if (!byOperator && this.now - old.since < holdTime) return false;
    // A link with less margin than the full swing of fading will drop again soon.
    // Use it only when a failure leaves no better choice.
    const steady = 2 * this.config.radio.fadingDb;
    const weakest = this.#weakestMargin(best.path);
    if (!byOperator && weakest < steady && weakest < this.#weakestMargin(old.path)) return false;
    if (algorithm === 'bfs') return best.hops < old.path.length - 1;
    return best.cost < old.cost * (1 - (byOperator ? 0.03 : switchGain));
  }

  #weakestMargin(path) {
    return Math.min(...path.slice(1).map((id, i) => this.links.get(pairKey(path[i], id))?.margin ?? -Infinity));
  }

  #applyChange(change, graph, { first, main, many }) {
    const record = this.records.get(change.id);
    if (!first) {
      // Compare like with like: a route chosen among trusted relays competes only with other trusted ones.
      change.runnerUp = this.engine.runnerUp(graph, change.to, change.trusted ? (edge) => this.#isOverdue(edge.to) : undefined);
      change.avoided = change.trusted ? this.#avoidedPath(graph, change) : null;
      if (change.from) this.routeChanges++;
    }
    change.why = first ? '' : whyThisRoute(change);
    record.previousRoute = change.from && { path: change.from, at: this.now };
    record.route = {
      path: change.to,
      cost: change.cost,
      parts: change.parts,
      hops: change.hops,
      algorithm: change.algorithm,
      since: this.now,
      version: ++this.routeVersion,
      why: change.why,
      announce: !first && main.type !== 'operator',
    };
    record.sentAt = this.now;
    this.transport.sendRoute(change.id, this.routeVersion, change.to);
    if (!first) {
      const cause = main.type === 'optimise' ? 'A clearly better route is available.' : main.text;
      this.#log('routing', `New route for ${change.id}: ${route(change.to)}${change.from ? ` (was ${route(change.from)})` : ''}. ${cause} ${change.why}`, [change.id, ...this.#subjects(main)], { routine: many });
    }
  }

  #recordDecision({ main, triggers, changes, cutOff, algorithm, first }) {
    const cause = first
      ? 'The network was surveyed for the first time.'
      : main.type === 'optimise'
        ? 'A working route was replaced because a clearly cheaper one is available.'
        : [...new Set(triggers.filter((t) => t.type === main.type).map((t) => t.text))].join(' ');
    const decision = {
      id: this.decisions.length + 1,
      time: this.now,
      type: first ? 'commission' : main.type,
      subjects: first ? [] : [...new Set(triggers.filter((t) => t.type === main.type && t.subject).map((t) => t.subject))],
      cause,
      algorithm,
      changes,
      cutOff,
    };
    this.decisions.push(decision);
    if (first) {
      this.#log('controller', `Network surveyed: ${this.links.size} links found, ${changes.length} sensors routed with ${ALGORITHMS[algorithm]}.`, []);
    } else {
      this.#log('controller', `Network topology updated: ${changes.length} ${changes.length === 1 ? 'route' : 'routes'} established${cutOff.length ? `, ${cutOff.length} disconnected` : ''}.`, []);
    }
    this.emit('decision', decision);
  }

  /** Route updates can get lost as well. Repeat them until the sensor confirms. */
  #resendRoutes() {
    for (const record of this.records.values()) {
      if (!record.route || record.confirmedVersion >= record.route.version || this.now - record.sentAt < RESEND_AFTER) continue;
      record.sentAt = this.now;
      this.transport.sendRoute(record.id, record.route.version, record.route.path);
      this.#log('controller', `${record.id} has not confirmed its route yet. Sending it again.`, [record.id], { routine: true });
    }
  }

  // ---- Status ----------------------------------------------------------------

  #updateStatuses() {
    if (this.now % 4 < 0.1 && !this.triggers.length) this.activity = 'Monitoring network topology';
    for (const record of this.records.values()) {
      const [status, reason] = this.#statusOf(record);
      record.statusReason = reason;
      if (record.status === status) continue;
      const before = record.status;
      record.status = status;
      this.emit('status', { id: record.id, before, status, reason });
      if (status === STATUS.DEGRADED) this.#log('sensor', `${this.#title(record)} is degraded: ${reason}`, [record.id], { severity: 'warning' });
      else if (before === STATUS.DEGRADED && status === STATUS.ACTIVE) this.#log('sensor', `${this.#title(record)} is working normally again.`, [record.id], { severity: 'good' });
    }
  }

  #statusOf(record) {
    const { ACTIVE, DEGRADED, SUSPECTED, DEAD, RECOVERING, DISCONNECTED } = STATUS;
    const { missedThreshold, interval } = this.config.heartbeat;
    if (record.kind === 'station') return [ACTIVE, 'Running the network.'];
    if (record.lastHeartbeat === null) return [DISCONNECTED, 'The station has never heard from it. No radio link reaches it.'];
    if (record.timedOut === DEAD) return [DEAD, `No heartbeat for ${Math.floor(this.now - record.lastHeartbeat)} s, although its neighbours are still heard. The controller cannot tell a crash from a blocked radio.`];
    if (record.timedOut) return [DISCONNECTED, 'Its neighbours are silent too. It may be working but cut off from the station.'];
    if (record.kind === 'sensor' && this.graph && !record.route) return [DISCONNECTED, 'No working path to the station exists.'];
    if (record.kind !== 'sensor' && ![...this.links.values()].some((l) => l.a === record.id || l.b === record.id)) return [DISCONNECTED, 'No device is within its radio range.'];
    if (record.missed > 0) return [SUSPECTED, `It missed ${record.missed} of ${missedThreshold} heartbeats. The next check is due within ${interval} s.`];
    if (record.recoveringSince !== null) return [RECOVERING, 'It is back. The controller waits until it has been stable for a while.'];
    const problems = this.#problems(record);
    if (problems.length) return [DEGRADED, `${problems.join('; ')}.`];
    return [ACTIVE, 'Heartbeats arrive on time.'];
  }

  #problems(record) {
    const problems = [];
    const wasDegraded = record.status === STATUS.DEGRADED;
    if (record.battery < this.config.energy.lowPercent) problems.push(`battery is at ${Math.round(record.battery)}%`);
    const loss = this.lossOf(record);
    if (loss !== null && loss > (wasDegraded ? 0.15 : 0.25)) problems.push(`${Math.round(loss * 100)}% of its packets are lost`);
    if (record.route) {
      const next = this.links.get(pairKey(record.id, record.route.path[1]));
      const limit = this.config.radio.poorMarginDb + (wasDegraded ? 0.6 : 0);
      if (next && next.margin < limit) problems.push(`its signal to ${record.route.path[1]} is about to drop out`);
    }
    return problems;
  }

  /** Share of recent readings that never arrived, found from gaps in the sequence numbers. */
  lossOf(record) {
    if (record.outcomes.length < 5) return null;
    return 1 - record.outcomes.reduce((sum, v) => sum + v, 0) / record.outcomes.length;
  }

  /** Groups of sensors that the station cannot reach, by the last known links. */
  partitions() {
    const isolated = [...this.records.values()].filter((r) => r.kind === 'sensor' && r.status === STATUS.DISCONNECTED);
    const left = new Map(isolated.map((r) => [r.id, r]));
    const groups = [];
    while (left.size) {
      const [start] = left.keys();
      const group = [];
      const queue = [start];
      left.delete(start);
      while (queue.length) {
        const id = queue.shift();
        group.push(id);
        for (const other of [...left.keys()]) {
          if (this.records.get(id).neighbours.has(other) || this.records.get(other).neighbours.has(id)) {
            left.delete(other);
            queue.push(other);
          }
        }
      }
      groups.push(group.sort());
    }
    return groups;
  }

  /** How many sensors send their data through this device. */
  dependants(id) {
    return [...this.records.values()].filter((r) => r.route?.path.indexOf(id) > 0).map((r) => r.id);
  }

  #name(ids) {
    return ids.length > 6 ? `${ids.length} sensors` : list(ids);
  }

  #subjects(trigger) {
    return trigger.subject ? trigger.subject.split(' to ') : [];
  }

  #title(record) {
    return { sensor: 'Sensor', tower: 'Tower', repeater: 'Repeater', gateway: 'Gateway' }[record.kind] + ` ${record.id}`;
  }

  #log(category, text, nodes = [], { severity = 'info', routine = false } = {}) {
    this.emit('log', { time: this.now, category, text, nodes, severity, routine });
  }
}
