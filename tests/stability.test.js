import { equal, note, ok, test } from './harness.js';
import { App } from '../src/app.js';
import { TERRAIN_PRESETS } from '../src/core/config.js';

const only = new URLSearchParams(location.search).get('terrain')?.split(',');

for (const [preset, name] of Object.entries(TERRAIN_PRESETS)) {
  if (only && !only.includes(preset)) continue;
  test(`Four minutes without faults are uneventful: ${name}`, () => {
    for (const seed of [11, 12, 13]) {
      const app = new App({ seed, preset });
      app.run(240);
      equal(app.log.events.filter((e) => /marked as DEAD/.test(e.text)).map((e) => e.text), [], 'false alarms:');
      for (const { route } of app.controller.records.values()) if (route) equal(new Set(route.path).size, route.path.length, 'loop:');
      const { pdr, routeChanges, disconnected, links, latency } = app.summary();
      const reasons = Object.groupBy(app.controller.decisions.slice(1), (d) => d.type);
      note(`seed ${seed}: ${links} links, ${(pdr * 100).toFixed(1)}% delivered, ${routeChanges} route changes, ${disconnected} disconnected, ${latency.toFixed(0)} ms ${Object.entries(reasons).map(([type, list]) => `${type} ${list.length}`).join(', ')}`);
      // One decision can move several sensors. Lost links are physics, voluntary switches are not.
      ok((reasons.optimise ?? []).length <= 2, `${reasons.optimise?.length} voluntary switches`);
      ok(app.controller.decisions.length - 1 <= 6, `${app.controller.decisions.length - 1} rerouting decisions`);
      equal(disconnected, 0, 'disconnected sensors:');
      ok(pdr > 0.95, `delivery ratio ${pdr}`);
    }
  });
}
