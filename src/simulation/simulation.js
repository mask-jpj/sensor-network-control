import { NODE_KINDS, STATION_ID } from '../core/config.js';
import { Transport } from '../transport/transport.js';

const AIRTIME_MS = 9;
const PROCESSING_MS = 4;
const RETRY_MS = 14;
const QUEUE_MS = 30;
const LOAD_WINDOW = 8; // seconds

/**
 * Runs the virtual devices: batteries, heartbeats, readings and packets that
 * move hop by hop. Towards the controller it behaves like any other transport.
 *
 * Control traffic (heartbeats and neighbour reports) is flooded: neighbours
 * repeat it, so it arrives whenever any physical path exists. Data packets
 * follow the exact route the controller assigned, so they are lost when that
 * route breaks, until the controller sends a new one.
 */
export class SimulatedTransport extends Transport {
  constructor({ world, config, rng }) {
    super();
    this.world = world;
    this.config = config;
    this.rng = rng;
    this.time = 0;
    this.live = false; // when false, control messages are delivered at once
    this.packets = [];
    this.linkTimer = 0;
    this.packetId = 0;
  }

  // ---- Transport interface -------------------------------------------------

  sendRoute(id, version, path) {
    const command = { kind: 'command', path: [...path].reverse(), route: path, version, target: id };
    if (this.live) this.#launch(command);
    else this.#applyRoute(command);
  }

  stationNeighbours() {
    return this.#neighbourReport(STATION_ID);
  }

  // ---- Clock ---------------------------------------------------------------

  /** Spread out the first heartbeats and readings so devices do not talk at once. */
  schedule(node) {
    node.nextHeartbeat = this.time + this.rng.between(0.1, 0.8) * this.config.heartbeat.interval;
    node.nextData = this.time + this.rng.between(0.2, 1) * this.config.traffic.dataInterval;
  }

  step(dt) {
    this.time += dt;
    this.linkTimer -= dt;
    if (this.linkTimer <= 0) {
      this.world.updateLinks(this.time);
      this.linkTimer = 0.5;
    }
    for (const node of this.world.nodes.values()) this.#runDevice(node, dt);
    this.#movePackets(dt);
  }

  /**
   * Every device that can reach the station reports its neighbours right away.
   * Used after the operator changes the deployment.
   */
  announceAll() {
    for (const id of this.world.reachable()) {
      if (id === STATION_ID) continue;
      this.emit('message', { ...this.#heartbeat(this.world.nodes.get(id)), latencyMs: null });
    }
  }

  // ---- Devices -------------------------------------------------------------

  #runDevice(node, dt) {
    node.load *= Math.exp(-dt / LOAD_WINDOW);
    if (!node.powered) return;
    node.uptime += dt;
    if (!NODE_KINDS[node.kind].mains) {
      this.#drain(node, (this.config.energy.idlePerSecond + node.drainPerSecond) * dt);
      if (!node.powered) return;
    }
    if (node.kind === 'station') return;
    if (this.time >= node.nextHeartbeat) {
      node.nextHeartbeat += this.config.heartbeat.interval;
      if (node.nextHeartbeat < this.time) node.nextHeartbeat = this.time + this.config.heartbeat.interval;
      this.#sendHeartbeat(node);
    }
    if (node.kind === 'sensor' && this.time >= node.nextData) {
      node.nextData = this.time + this.config.traffic.dataInterval * this.rng.between(0.85, 1.15);
      this.#sendReading(node);
    }
  }

  #drain(node, amount) {
    if (NODE_KINDS[node.kind].mains) return;
    node.battery = Math.max(0, node.battery - amount);
    if (node.battery === 0 && node.powered) {
      node.powered = false;
      node.powerLoss = 'battery';
      this.emit('truth', { type: 'battery-empty', id: node.id });
    }
  }

  #heartbeat(node) {
    return {
      type: 'heartbeat',
      id: node.id,
      seq: ++node.heartbeatSeq,
      sentAt: this.time,
      battery: node.battery,
      load: node.load,
      uptime: node.uptime,
      tx: node.tx,
      rx: node.rx,
      forwarded: node.forwarded,
      routeVersion: node.routeVersion,
      readings: { ...node.readings },
      neighbours: this.#neighbourReport(node.id),
    };
  }

  #neighbourReport(id) {
    return this.world.usableLinks(id).map((link) => ({
      id: link.a === id ? link.b : link.a,
      distance: link.distance,
      rssi: link.rssi,
      snr: link.snr,
      margin: link.margin,
      quality: link.quality,
      terrainDb: link.terrainDb,
      state: link.state,
      backhaul: link.backhaul,
    }));
  }

  #sendHeartbeat(node) {
    const message = this.#heartbeat(node);
    const path = this.#flood(node.id);
    node.lastPulse = this.time;
    node.pulseLost = !path;
    if (path) this.#launch({ kind: 'heartbeat', path, message });
  }

  /** The first path by which a flooded message reaches the station, or null. */
  #flood(source) {
    const previous = new Map([[source, null]]);
    const queue = [source];
    while (queue.length) {
      const id = queue.shift();
      if (id === STATION_ID) {
        const path = [];
        for (let at = id; at !== null; at = previous.get(at)) path.unshift(at);
        return path;
      }
      for (const link of this.world.usableLinks(id)) {
        const other = link.a === id ? link.b : link.a;
        if (previous.has(other)) continue;
        if (this.rng.next() < (1 - link.quality) ** 3) continue;
        previous.set(other, id);
        queue.push(other);
      }
    }
    return null;
  }

  #sendReading(node) {
    const drift = (value, amount, min, max) => Math.min(max, Math.max(min, value + this.rng.between(-amount, amount)));
    node.readings.temperature = drift(node.readings.temperature, 0.3, -5, 45);
    node.readings.humidity = drift(node.readings.humidity, 0.8, 5, 100);
    node.readings.pressure = drift(node.readings.pressure, 0.3, 980, 1040);
    const message = { type: 'data', id: node.id, seq: ++node.dataSeq, sentAt: this.time, readings: { ...node.readings } };
    this.emit('packet', { result: 'sent', kind: 'data', id: node.id });
    if (!node.route) {
      this.emit('packet', { result: 'lost', kind: 'data', id: node.id, at: node.id, reason: 'it has no route' });
      return;
    }
    this.#launch({ kind: 'data', path: node.route, message: { ...message, path: node.route } });
  }

  // ---- Packets -------------------------------------------------------------

  #launch(packet) {
    Object.assign(packet, { uid: ++this.packetId, hop: 0, progress: 0, latencyMs: 0, failed: false });
    this.packets.push(packet);
    this.#beginHop(packet);
  }

  #beginHop(packet) {
    const { world, config, rng } = this;
    const from = world.nodes.get(packet.path[packet.hop]);
    const to = world.nodes.get(packet.path[packet.hop + 1]);
    const link = from && to && world.linkBetween(from.id, to.id);
    const share = packet.kind === 'data' ? 1 : config.energy.controlFactor;
    let attempts = 1;
    packet.failed = !link || !world.canCarry(link);
    if (!packet.failed && packet.kind === 'data') {
      while (rng.next() > link.quality) {
        if (attempts === config.traffic.maxAttempts) {
          packet.failed = true;
          break;
        }
        attempts++;
      }
    } else if (packet.failed) attempts = config.traffic.maxAttempts;
    if (from) {
      from.tx++;
      from.load += share / LOAD_WINDOW;
      if (packet.hop > 0) from.forwarded++;
      this.#drain(from, config.energy.txPerPacket * attempts * share);
    }
    packet.latencyMs +=
      AIRTIME_MS + PROCESSING_MS + (attempts - 1) * RETRY_MS + Math.min(1, (to?.load ?? 0) / config.traffic.capacity) * QUEUE_MS;
    packet.hopTime = (packet.kind === 'data' ? config.traffic.dataHopTime : config.traffic.controlHopTime) * (1 + (attempts - 1) * 0.15);
    packet.progress = 0;
  }

  #movePackets(dt) {
    const keep = [];
    for (const packet of this.packets) {
      packet.progress += dt / packet.hopTime;
      const end = packet.failed ? 0.55 : 1;
      if (packet.progress < end) {
        keep.push(packet);
        continue;
      }
      if (packet.failed) {
        this.#lose(packet);
        continue;
      }
      const node = this.world.nodes.get(packet.path[packet.hop + 1]);
      if (!node?.powered) {
        this.#lose(packet);
        continue;
      }
      node.rx++;
      this.#drain(node, this.config.energy.rxPerPacket * (packet.kind === 'data' ? 1 : this.config.energy.controlFactor));
      packet.hop++;
      if (packet.hop === packet.path.length - 1) this.#deliver(packet);
      else {
        this.#beginHop(packet);
        keep.push(packet);
      }
    }
    // Packets launched while looping are picked up by the same loop, so keep has them all.
    this.packets = keep;
  }

  #deliver(packet) {
    if (packet.kind === 'command') {
      this.#applyRoute(packet);
      return;
    }
    if (packet.kind === 'data') this.emit('packet', { result: 'delivered', kind: 'data', id: packet.message.id, latencyMs: packet.latencyMs });
    this.emit('message', { ...packet.message, latencyMs: packet.latencyMs });
  }

  #lose(packet) {
    const from = packet.path[packet.hop];
    const to = packet.path[packet.hop + 1];
    this.emit('packet', {
      result: 'lost',
      kind: packet.kind,
      id: packet.message?.id ?? packet.target,
      at: from,
      towards: to,
      reason: `${to} did not acknowledge it`,
    });
  }

  #applyRoute({ target, route, version }) {
    const node = this.world.nodes.get(target);
    if (!node?.powered || node.blocked) return;
    node.route = route;
    node.routeVersion = version;
    this.emit('ack', { id: target, version });
  }
}
