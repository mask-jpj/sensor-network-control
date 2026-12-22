const KEEP = 1200; // one frame per simulated second

/** Records what the controller knew, once per second, so the timeline can replay it. */
export class Recorder {
  constructor() {
    this.frames = [];
  }

  capture(time, controller) {
    this.frames.push({
      time,
      nodes: [...controller.records.values()].map((r) => ({ id: r.id, kind: r.kind, x: r.x, y: r.y, status: r.status, battery: r.battery })),
      links: [...controller.links.values()].map((l) => ({ key: l.key, a: l.a, b: l.b, state: l.state, backhaul: l.backhaul })),
      failedLinks: [...controller.failedLinks].map(([key, l]) => ({ key, a: l.a, b: l.b, since: l.since, alarming: l.alarming })),
      routes: [...controller.records.values()].filter((r) => r.route).map((r) => r.route.path),
    });
    if (this.frames.length > KEEP) this.frames.shift();
  }

  at(index) {
    return this.frames[Math.min(this.frames.length - 1, Math.max(0, index))];
  }
}
