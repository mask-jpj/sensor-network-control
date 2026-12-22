import { createConfig, NODE_KINDS, STATION_ID, STATUS, TERRAIN_LABELS, TERRAIN_PRESETS, WORLD } from './core/config.js';
import { Emitter } from './core/emitter.js';
import { Rng } from './core/rng.js';
import { Terrain } from './simulation/terrain.js';
import { World } from './simulation/world.js';
import { SimulatedTransport } from './simulation/simulation.js';
import { deploySensors, randomSpot } from './simulation/deployment.js';
import { computeCoverage, findBridgeSpot } from './simulation/coverage.js';
import { CentralController } from './controller/central-controller.js';
import { EventLog } from './data/event-log.js';
import { MetricsStore } from './data/metrics.js';
import { Recorder } from './data/recorder.js';

const STEP = 0.05; // simulated seconds per step
const STATION_SPOT = { x: 1560, y: 640 };

/**
 * Ties the layers together and offers every action the interface can take.
 * It has no dependency on the page, so the tests drive it directly.
 */
export class App extends Emitter {
  constructor({ seed = Date.now(), count = 20, preset = 'mixed' } = {}) {
    super();
    this.config = createConfig();
    this.log = new EventLog();
    this.terrain = new Terrain();
    this.speed = 1;
    this.status = 'ready';
    this.deploy({ seed, count, preset });
  }

  // ---- Deployment ------------------------------------------------------------

  /** A new random deployment. Relays and the station are kept unless a layout is given. */
  deploy({ seed = Date.now(), count = this.sensorCount, preset = null, relays = this.relayLayout(), layout = null, station = STATION_SPOT } = {}) {
    const running = this.status === 'running';
    this.rng = new Rng(seed);
    if (preset) this.terrain.generate(preset, this.rng.int(1, 1e9));
    this.#build(station, () => {
      for (const { kind, x, y } of relays) this.world.addNode(kind, x, y);
      if (layout) for (const [x, y] of layout) this.world.addNode('sensor', x, y);
      else deploySensors(this.world, count);
    });
    this.#say('system', `${this.sensorCount} simulated sensors deployed. Terrain: ${TERRAIN_PRESETS[this.terrain.preset].toLowerCase()}.`);
    if (running) this.start();
  }

  /** Back to zero with the same devices in the same places. */
  reset() {
    const devices = [...this.world.nodes.values()].map(({ id, kind, x, y, rangeScale }) => ({ id, kind, x, y, rangeScale }));
    const { counters } = this.world;
    const { x, y } = devices.find((d) => d.kind === 'station');
    this.log.clear();
    this.#build({ x, y }, () => {
      for (const d of devices) if (d.kind !== 'station') this.world.addNode(d.kind, d.x, d.y, { id: d.id, rangeScale: d.rangeScale });
      this.world.counters = counters;
    });
    this.#say('system', 'Simulation reset. All devices are back to full working order.');
  }

  #build(station, addDevices) {
    this.time = 0;
    this.pending = 0;
    this.nextSample = 1;
    this.status = 'ready';
    this.world = new World({ config: this.config, terrain: this.terrain, rng: this.rng });
    this.world.addNode('station', station.x, station.y);
    addDevices();
    this.transport = new SimulatedTransport({ world: this.world, config: this.config, rng: this.rng });
    this.controller = new CentralController({ config: this.config, transport: this.transport });
    this.metrics = new MetricsStore();
    this.recorder = new Recorder();
    this.controller.on('log', (event) => this.log.add(event));
    this.controller.on('decision', (decision) => this.emit('decision', decision));
    this.controller.on('status', () => (this.coverageStale = true));
    this.transport.on('packet', (packet) => {
      this.metrics.packet(this.time, packet);
      if (packet.kind === 'data' && packet.result === 'lost') {
        this.#say('communication', `A reading from ${packet.id} was lost at ${packet.at}: ${packet.reason}.`, [packet.id, packet.at], { routine: true });
      }
      this.emit('packet', packet);
    });
    this.transport.on('truth', ({ id }) => this.#say('system', `Simulated event: the battery of ${id} is empty and it switched off. The controller has to notice this by itself.`, [id]));
    for (const node of this.world.nodes.values()) {
      this.controller.register(node);
      this.transport.schedule(node);
    }
    this.#survey('Initial survey.');
    this.emit('rebuilt');
  }

  get sensorCount() {
    return this.world ? [...this.world.nodes.values()].filter((n) => n.kind === 'sensor').length : 0;
  }

  relayLayout() {
    return this.world ? [...this.world.nodes.values()].filter((n) => n.kind !== 'sensor' && n.kind !== 'station').map(({ kind, x, y }) => ({ kind, x, y })) : [];
  }

  /** Devices report their neighbours, then the controller looks at all routes again. */
  #survey(text, options) {
    this.world.updateLinks(this.time);
    this.transport.announceAll();
    this.controller.operatorChange(text, options);
    this.coverageStale = true;
    this.emit('changed');
  }

  // ---- Devices ---------------------------------------------------------------

  setSensorCount(count) {
    const before = this.sensorCount;
    if (count === before) return;
    for (let i = before; i < count; i++) this.#place('sensor', randomSpot(this.world, 8));
    if (count < before) {
      const extra = [...this.world.nodes.values()].filter((n) => n.kind === 'sensor').slice(count);
      for (const { id } of extra) this.#take(id);
    }
    const text = `The operator changed the number of sensors from ${before} to ${count}.`;
    this.#say('system', text);
    this.#survey(text);
  }

  addDevice(kind, x, y) {
    const node = this.#place(kind, { x, y });
    const text = `${NODE_KINDS[kind].label} ${node.id} was added at ${Math.round(node.x)}, ${Math.round(node.y)}.`;
    this.#say('system', text, [node.id]);
    this.#survey(text);
    return node.id;
  }

  addSensorAtRandom() {
    const { x, y } = randomSpot(this.world, 8);
    return this.addDevice('sensor', x, y);
  }

  removeDevice(id) {
    if (id === STATION_ID || !this.world.nodes.has(id)) return;
    const { label } = NODE_KINDS[this.world.nodes.get(id).kind];
    this.#take(id);
    const text = `${label} ${id} was removed.`;
    this.#say('system', text, [id]);
    this.#survey(text);
  }

  /** While dragging, call with preview: true. Call once more without it on release. */
  moveDevice(id, x, y, { preview = false } = {}) {
    this.world.moveNode(id, x, y);
    const node = this.world.nodes.get(id);
    this.controller.relocate(id, node.x, node.y);
    const text = `${id} was moved to ${Math.round(node.x)}, ${Math.round(node.y)}.`;
    if (!preview) this.#say('system', text, [id]);
    this.#survey(text, { preview });
  }

  setRangeScale(id, scale) {
    this.world.nodes.get(id).rangeScale = scale;
    this.world.rebuildLinksFor(id);
    this.controller.relocate(id, this.world.nodes.get(id).x, this.world.nodes.get(id).y);
    const text = `The radio range of ${id} was set to ${Math.round(scale * 100)}%.`;
    this.#say('system', text, [id]);
    this.#survey(text);
  }

  #place(kind, { x, y }) {
    const node = this.world.addNode(kind, x, y);
    this.controller.register(node);
    this.transport.schedule(node);
    return node;
  }

  #take(id) {
    this.world.removeNode(id);
    this.controller.unregister(id);
  }

  // ---- Terrain and radio -----------------------------------------------------

  setTerrain(preset) {
    this.terrain.generate(preset, this.rng.int(1, 1e9));
    this.#radioChanged(`The terrain was changed to ${TERRAIN_PRESETS[preset].toLowerCase()}.`);
  }

  /** Paint round patches at each of the given spots. */
  paintTerrain(spots, radius, type) {
    const changed = spots.map(({ x, y }) => this.terrain.paint(x, y, radius, type));
    if (changed.includes(true)) this.#radioChanged(null, { preview: true });
  }

  finishPainting(type) {
    this.#radioChanged(`The operator painted ${TERRAIN_LABELS[type].toLowerCase()} on the map.`);
  }

  setTerrainRule(type, rule, value) {
    this.config.terrain[type][rule] = value;
    this.#radioChanged(`The radio rules for ${TERRAIN_LABELS[type].toLowerCase()} were changed.`);
  }

  setRadioRange(range) {
    this.config.radio.range = range;
    this.#radioChanged(`The radio range was set to ${range} m.`);
  }

  #radioChanged(text, options = {}) {
    this.world.rebuildAllLinks();
    this.controller.forgetAllLinks();
    if (text) this.#say('system', text);
    this.#survey(text, options);
  }

  // ---- Monitoring and routing settings ---------------------------------------

  setHeartbeat(name, value) {
    this.config.heartbeat[name] = value;
    this.controller.restartHeartbeatCounting();
    if (name === 'interval') for (const node of this.world.nodes.values()) node.nextHeartbeat = this.time + this.rng.between(0.1, 0.9) * value;
    const labels = { interval: 'Heartbeat interval', missedThreshold: 'Missed heartbeat limit', timeout: 'Heartbeat timeout', recoveryTimeout: 'Recovery time' };
    this.#say('system', `${labels[name]} set to ${value}${name === 'missedThreshold' ? '' : ' s'}.`);
    this.emit('changed');
  }

  setAlgorithm(name) {
    this.config.routing.algorithm = name;
    this.controller.operatorChange('The operator changed the routing algorithm.');
    this.emit('changed');
  }

  setWeight(name, value) {
    this.config.routing.weights[name] = value;
    this.controller.operatorChange(`The operator changed how much ${name} counts in the route cost.`);
    this.emit('changed');
  }

  // ---- Simulated faults ------------------------------------------------------

  fail(id) {
    const node = this.world.nodes.get(id);
    if (!node?.powered || node.kind === 'station') return false;
    node.powered = false;
    node.powerLoss = 'fault';
    this.#say('system', `Simulated fault: ${id} was switched off. The controller has to notice this from missing heartbeats.`, [id]);
    this.emit('changed');
    return true;
  }

  interrupt(id) {
    this.world.nodes.get(id).blocked = true;
    this.#say('system', `Simulated fault: the radio of ${id} is blocked. The device itself is still running.`, [id]);
    this.emit('changed');
  }

  weaken(id) {
    this.world.nodes.get(id).weakDb = 9;
    this.world.updateLinks(this.time);
    this.#say('system', `Simulated fault: the signal of ${id} is 9 dB weaker.`, [id]);
    this.emit('changed');
  }

  drainBattery(id, { from = 30, perSecond = 1 } = {}) {
    const node = this.world.nodes.get(id);
    node.battery = Math.min(node.battery, from);
    node.drainPerSecond = perSecond;
    this.#say('system', `Simulated fault: the battery of ${id} is draining quickly.`, [id]);
    this.emit('changed');
  }

  restore(id) {
    const node = this.world.nodes.get(id);
    if (!node || !this.hasFault(id)) return false;
    if (!node.powered) Object.assign(node, { route: null, routeVersion: 0, uptime: 0 });
    if (node.powerLoss === 'battery' || node.drainPerSecond) node.battery = 100;
    Object.assign(node, { powered: true, powerLoss: null, blocked: false, weakDb: 0, drainPerSecond: 0 });
    node.nextHeartbeat = this.time + 0.3;
    node.nextData = this.time + 1.5;
    this.world.updateLinks(this.time);
    this.#say('system', `${id} was repaired and is sending heartbeats again.`, [id]);
    this.emit('changed');
    return true;
  }

  hasFault(id) {
    const node = this.world.nodes.get(id);
    return Boolean(node && (!node.powered || node.blocked || node.weakDb || node.drainPerSecond));
  }

  failRandom(count = 1) {
    const candidates = [...this.world.nodes.values()].filter((n) => n.kind === 'sensor' && n.powered);
    const failed = [];
    for (let i = 0; i < count && candidates.length; i++) {
      const [node] = candidates.splice(Math.floor(this.rng.next() * candidates.length), 1);
      this.fail(node.id);
      failed.push(node.id);
    }
    return failed;
  }

  restoreAll() {
    return [...this.world.nodes.keys()].filter((id) => this.restore(id));
  }

  /** Where one tower would reconnect a cut-off group, or null when none would. */
  suggestTower(group) {
    const connected = [...this.controller.records.values()].filter((r) => r.kind === 'station' || (r.route && r.status !== STATUS.DISCONNECTED));
    const members = group.map((id) => this.world.nodes.get(id)).filter(Boolean);
    return members.length ? findBridgeSpot(members, connected, [...this.world.nodes.values()], this.terrain, this.config) : null;
  }

  // ---- Clock -----------------------------------------------------------------

  start() {
    if (this.status === 'running') return;
    this.#say('system', this.status === 'ready' ? 'Simulation started.' : 'Simulation resumed.');
    this.status = 'running';
    this.transport.live = true;
    this.emit('changed');
  }

  pause() {
    if (this.status !== 'running') return;
    this.status = 'paused';
    this.transport.live = false;
    this.#say('system', 'Simulation paused.');
    this.emit('changed');
  }

  /** Advance by real time. The interface calls this once per frame. */
  advance(realSeconds) {
    if (this.status !== 'running') return;
    this.pending += Math.min(0.25, realSeconds) * this.speed;
    while (this.pending >= STEP) {
      this.pending -= STEP;
      this.#step();
    }
  }

  /** Advance by simulated time, without waiting. The tests use this. */
  run(seconds) {
    this.start();
    for (let i = 0; i < Math.round(seconds / STEP); i++) this.#step();
  }

  #step() {
    this.time += STEP;
    this.transport.step(STEP);
    this.controller.tick(this.time);
    if (this.time >= this.nextSample) {
      this.nextSample += 1;
      this.metrics.sample(this.summary());
      this.recorder.capture(this.time, this.controller);
      this.emit('second');
    }
  }

  get coverage() {
    if (this.coverageStale || !this.coverageCache) {
      this.coverageStale = false;
      const working = [...this.controller.records.values()].filter((r) => !r.timedOut && r.lastHeartbeat !== null);
      this.coverageCache = computeCoverage(working.map((r) => this.world.nodes.get(r.id)).filter(Boolean), this.terrain, this.config);
      this.coverageCache.version = this.coverageVersion = (this.coverageVersion ?? 0) + 1;
    }
    return this.coverageCache;
  }

  summary() {
    return this.metrics.summary(this.controller, this.coverage.share, this.time);
  }

  #say(category, text, nodes = [], { routine = false, severity = 'info' } = {}) {
    this.log.add({ time: this.time, category, text, nodes, severity, routine });
  }
}

export { WORLD };
