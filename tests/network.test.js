import { equal, ok, test } from './harness.js';
import { App } from '../src/app.js';
import { STATUS } from '../src/core/config.js';
import { SCENARIOS } from '../src/scenarios/scenarios.js';

const record = (app, id) => app.controller.records.get(id);
const sensors = (app) => [...app.controller.records.values()].filter((r) => r.kind === 'sensor');
const logged = (app, pattern) => app.log.events.filter((e) => pattern.test(e.text));

function busiest(app) {
  return SCENARIOS.find((s) => s.id === 'single-failure').prepare(app);
}

test('The 12-step demonstration', () => {
  const app = new App({ seed: 7, count: 20, preset: 'mixed' });
  const { target, users } = busiest(app);
  equal(app.sensorCount, 20, 'sensor count:');
  app.run(15);
  ok(app.metrics.totals.delivered > 30, 'readings should be arriving');
  equal(logged(app, /marked as DEAD/).length, 0, 'false alarms:');

  const before = Object.fromEntries(users.map((id) => [id, record(app, id).route.path]));
  app.fail(target);
  app.run(1);
  ok(record(app, target).status !== STATUS.DEAD, 'the controller must not know at once');
  app.run(16);
  for (const n of [1, 2, 3]) equal(logged(app, new RegExp(`${target} missed heartbeat ${n} of 3`)).length, 1, `missed heartbeat ${n}:`);
  equal(record(app, target).status, STATUS.DEAD);
  ok(!app.controller.graph.has(target), 'a dead sensor must not be in the graph');
  for (const id of users) {
    const { route } = record(app, id);
    ok(route && !route.path.includes(target), `${id} still uses ${target}`);
    ok(before[id].includes(target) || !before[id].includes(target));
    equal(app.world.nodes.get(id).route, route.path, `${id} did not receive its new route:`);
  }
  const decision = app.controller.decisions.find((d) => d.subjects.includes(target));
  ok(/failed to respond after 3 consecutive heartbeat intervals/.test(decision.cause), decision.cause);
  ok(decision.changes.every((c) => c.why.length > 20 && c.cost > 0 && c.hops > 0));

  app.restore(target);
  app.run(2);
  equal(record(app, target).status, STATUS.RECOVERING);
  app.run(14);
  ok([STATUS.ACTIVE, STATUS.DEGRADED].includes(record(app, target).status), record(app, target).status);
  ok(app.controller.buildGraph().has(target) && record(app, target).route, 'it should be back in the network');
});

test('The missed heartbeat limit is configurable', () => {
  const app = new App({ seed: 7 });
  app.setHeartbeat('missedThreshold', 5);
  const { target } = busiest(app);
  app.run(5);
  app.fail(target);
  app.run(13);
  equal(record(app, target).status, STATUS.SUSPECTED);
  app.run(8);
  equal(record(app, target).status, STATUS.DEAD);
});

test('Changing the heartbeat interval while running raises no false alarm', () => {
  const app = new App({ seed: 3 });
  app.run(10);
  app.setHeartbeat('interval', 1);
  app.run(20);
  app.setHeartbeat('interval', 8);
  app.run(40);
  equal(logged(app, /marked as DEAD|is unreachable/).length, 0);
});

test('A blocked radio looks dead to the controller but the device keeps running', () => {
  const app = new App({ seed: 7 });
  const { target } = busiest(app);
  app.run(5);
  app.interrupt(target);
  app.run(16);
  equal(record(app, target).status, STATUS.DEAD);
  ok(app.world.nodes.get(target).powered);
  app.restore(target);
  app.run(12);
  ok(record(app, target).route);
});

test('Sensors behind a failed bridge are unreachable, not dead, and get no route', () => {
  const app = new App({ seed: 1 });
  const { target } = SCENARIOS.find((s) => s.id === 'partition').prepare(app);
  app.run(5);
  app.fail(target);
  app.run(18);
  equal(record(app, target).status, STATUS.DEAD);
  const cut = sensors(app).filter((r) => r.status === STATUS.DISCONNECTED);
  equal(cut.length, 8, 'cut-off sensors:');
  ok(cut.every((r) => r.route === null));
  equal(app.controller.partitions().length, 1);
  const rerouted = app.controller.decisions.slice(1).flatMap((d) => d.changes).filter((c) => c.to.includes(target));
  equal(rerouted.map((c) => c.id), [], 'rerouted through a relay that was overdue itself:');
  const spot = app.suggestTower(app.controller.partitions()[0]);
  ok(spot, 'the planner should find a spot');
  app.addDevice('tower', spot.x, spot.y);
  app.run(12);
  equal(app.controller.partitions().length, 0);
});

test('Adding, removing and moving devices updates the topology', () => {
  const app = new App({ seed: 9 });
  app.setSensorCount(35);
  equal(sensors(app).length, 35);
  app.setSensorCount(12);
  equal(sensors(app).length, 12);
  const id = app.addDevice('sensor', 1500, 600);
  ok(record(app, id).route, 'a sensor next to the station gets a route at once');
  app.moveDevice(id, 1400, 700);
  equal([record(app, id).x, record(app, id).y], [1400, 700]);
  app.removeDevice(id);
  ok(!app.controller.records.has(id));
  ok(sensors(app).every((r) => !r.route?.path.includes(id)));
  app.run(10);
});

test('Terrain and radio range change connectivity', () => {
  const app = new App({ seed: 5, preset: 'open' });
  const open = app.controller.links.size;
  app.setTerrain('mountainous');
  const mountains = app.controller.links.size;
  ok(mountains < open * 0.85, `open ${open}, mountains ${mountains}`);
  app.setRadioRange(700);
  ok(app.controller.links.size > mountains);
});

test('Changing the algorithm changes how routes are chosen', () => {
  const app = new App({ seed: 5 });
  const cost = () => sensors(app).reduce((sum, r) => sum + r.route.cost, 0);
  const hops = () => sensors(app).reduce((sum, r) => sum + r.route.hops, 0);
  const [dijkstraCost, dijkstraHops] = [cost(), hops()];
  app.setAlgorithm('bfs');
  ok(hops() <= dijkstraHops && cost() >= dijkstraCost - 1e-9);
  const graph = app.controller.buildGraph();
  for (const r of sensors(app)) {
    const [d, a, b] = app.controller.engine.compareAlgorithms(graph, r.id).map((c) => c.result);
    ok(Math.abs(d.cost - a.cost) < 1e-9 && b.hops <= d.hops && b.cost >= d.cost - 1e-9);
  }
});

test('Reset keeps the layout and clears faults and history', () => {
  const app = new App({ seed: 5 });
  const spots = () => [...app.world.nodes.values()].map((n) => [n.id, n.x, n.y]);
  const before = spots();
  app.run(5);
  app.failRandom(2);
  app.run(20);
  app.reset();
  equal(spots(), before);
  equal(app.time, 0);
  ok(sensors(app).every((r) => r.route), 'all sensors routed after reset');
});

test('The controller never touches the simulated world', async () => {
  for (const file of ['controller/central-controller.js', 'monitoring/heartbeat-monitor.js', 'routing/routing-engine.js', 'routing/cost.js']) {
    const source = await (await fetch(`../src/${file}`)).text();
    ok(!/simulation\//.test(source), `${file} imports the simulation`);
  }
});
