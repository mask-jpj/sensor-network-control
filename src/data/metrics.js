import { STATUS } from '../core/config.js';

const WINDOW = 30; // seconds used for delivery and latency
const KEEP = 1200; // samples

/** Turns packets and controller records into the numbers on the dashboard. */
export class MetricsStore {
  constructor() {
    this.packets = []; // { time, result, latencyMs }
    this.samples = [];
    this.totals = { sent: 0, delivered: 0, lost: 0 };
    this.last = { sent: 0, lost: 0, routeChanges: 0 };
  }

  packet(time, { result, kind, latencyMs }) {
    if (kind !== 'data') return;
    this.totals[result]++;
    if (result !== 'sent') this.packets.push({ time, result, latencyMs });
  }

  summary(controller, coverage, time) {
    while (this.packets.length && this.packets[0].time < time - WINDOW) this.packets.shift();
    const sensors = [...controller.records.values()].filter((r) => r.kind === 'sensor');
    const count = (...states) => sensors.filter((r) => states.includes(r.status)).length;
    const delivered = this.packets.filter((p) => p.result === 'delivered');
    const alive = sensors.filter((r) => !r.timedOut && r.lastHeartbeat !== null);
    const mean = (values) => (values.length ? values.reduce((a, b) => a + b, 0) / values.length : null);

    const pdr = this.packets.length ? delivered.length / this.packets.length : null;
    const battery = mean(alive.map((r) => r.battery));
    const connected = sensors.length ? alive.filter((r) => r.route).length / sensors.length : 0;
    const quality = mean(this.#routeMargins(controller, alive)) ?? 0;
    const health = 100 * (0.45 * connected + 0.3 * (pdr ?? connected) + 0.15 * quality + 0.1 * ((battery ?? 0) / 100));

    return {
      time,
      total: sensors.length,
      active: count(STATUS.ACTIVE, STATUS.RECOVERING),
      degraded: count(STATUS.DEGRADED, STATUS.SUSPECTED),
      dead: count(STATUS.DEAD),
      disconnected: count(STATUS.DISCONNECTED),
      relays: [...controller.records.values()].filter((r) => r.kind !== 'sensor' && r.kind !== 'station').length,
      links: controller.links.size,
      coverage,
      battery,
      pdr,
      latency: mean(delivered.map((p) => p.latencyMs)),
      routeChanges: controller.routeChanges,
      health,
    };
  }

  /** Called once per simulated second. */
  sample(summary) {
    const { sent, lost } = this.totals;
    this.samples.push({
      ...summary,
      failed: summary.dead + summary.disconnected,
      working: summary.total - summary.dead - summary.disconnected,
      sentNow: sent - this.last.sent,
      lostNow: lost - this.last.lost,
      changesNow: summary.routeChanges - this.last.routeChanges,
    });
    this.last = { sent, lost, routeChanges: summary.routeChanges };
    if (this.samples.length > KEEP) this.samples.shift();
  }

  /** Link strength along the routes in use, 0 to 1. */
  #routeMargins(controller, records) {
    const values = [];
    for (const { route } of records) {
      if (!route) continue;
      for (let i = 0; i < route.path.length - 1; i++) {
        const [a, b] = [route.path[i], route.path[i + 1]];
        const link = controller.links.get(a < b ? `${a}|${b}` : `${b}|${a}`);
        if (link) values.push(Math.min(1, Math.max(0, link.margin / 10)));
      }
    }
    return values;
  }
}
