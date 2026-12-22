import { createConfig, STATUS } from '../core/config.js';
import { criticalSensors } from '../simulation/deployment.js';

/**
 * Demonstrations. Each one prepares a network, then goes through its steps.
 * A step may do something, and it is ticked off only when `until` is really true
 * in the controller, so nothing here is scripted beyond the fault itself.
 */

/** Try seeds until the network offers what the scenario needs. */
function deployUntil(app, options, pick) {
  for (let seed = 1; seed <= 60; seed++) {
    app.deploy({ seed, count: 20, relays: [], ...options });
    const found = pick(app);
    if (found) return found;
  }
  throw new Error('No suitable network found for this scenario');
}

const isCritical = (app, id) => criticalSensors(app.world).some((c) => c.id === id);

/** The sensors most others depend on, leaving out those nobody could replace. */
function busiestRelays(app, kind = 'sensor') {
  return [...app.controller.records.values()]
    .filter((r) => r.kind === kind)
    .map((r) => ({ id: r.id, users: app.controller.dependants(r.id) }))
    .filter(({ id, users }) => users.length > 0 && !isCritical(app, id))
    .sort((a, b) => b.users.length - a.users.length);
}

const statusOf = (app, id) => app.controller.records.get(id)?.status;
const routed = (app, ids) => ids.every((id) => app.controller.records.get(id)?.route);
const confirmed = (app, ids) =>
  ids.every((id) => {
    const record = app.controller.records.get(id);
    return record?.route && record.confirmedVersion >= record.route.version;
  });

const failureSteps = (ctx) => [
  { text: `${ctx.target} forwards data for ${ctx.users.length} other ${ctx.users.length === 1 ? 'sensor' : 'sensors'}`, wait: 5 },
  { text: `${ctx.target} is switched off`, do: (app) => app.fail(ctx.target) },
  { text: `Its first heartbeat is missed`, until: (app) => app.controller.records.get(ctx.target).missed >= 1 },
  { text: `The controller marks it DEAD after the limit`, until: (app) => statusOf(app, ctx.target) === STATUS.DEAD },
  { text: `New routes avoid ${ctx.target}`, until: (app) => !app.controller.dependants(ctx.target).length && routed(app, ctx.users) },
  { text: `The sensors confirm and data flows again`, until: (app) => confirmed(app, ctx.users) },
];

const pickRelay = (app) => {
  const [best] = busiestRelays(app);
  return best && best.users.length >= 2 ? { target: best.id, users: best.users, select: best.id } : null;
};

export const SCENARIOS = [
  {
    id: 'normal',
    name: 'Normal operation',
    about: 'Every sensor reports in and readings travel to the station over several hops.',
    prepare: (app) => deployUntil(app, { preset: 'mixed' }, () => ({})),
    steps: () => [
      { text: 'Every sensor has a route to the station', until: (app) => [...app.controller.records.values()].every((r) => r.kind !== 'sensor' || r.route) },
      { text: 'Heartbeats arrive from all sensors', wait: 5, until: (app) => [...app.controller.records.values()].every((r) => r.latencyMs !== null || r.kind === 'station') },
      { text: '50 readings delivered', until: (app) => app.metrics.totals.delivered >= 50 },
      { text: 'Delivery stays above 95%', wait: 5, until: (app) => app.summary().pdr > 0.95 },
    ],
  },
  {
    id: 'single-failure',
    name: 'One relay sensor fails',
    about: 'The busiest forwarding sensor is switched off. Watch the missed heartbeats, then the new routes.',
    prepare: (app) => deployUntil(app, { preset: 'mixed' }, pickRelay),
    steps: failureSteps,
  },
  {
    id: 'multi-failure',
    name: 'Three sensors fail',
    about: 'Three forwarding sensors go down at almost the same time.',
    prepare: (app) =>
      deployUntil(app, { preset: 'mixed', count: 26 }, () => {
        const targets = [];
        for (const { id } of busiestRelays(app)) {
          const down = new Set([...targets, id]);
          if (app.world.reachable(down).size === app.world.nodes.size - down.size) targets.push(id);
          if (targets.length === 3) return { targets, select: targets[0] };
        }
        return null;
      }),
    steps: ({ targets }) => [
      { text: `${targets.join(', ')} carry traffic for others`, wait: 5 },
      { text: 'All three are switched off', do: (app) => targets.forEach((id) => app.fail(id)) },
      { text: 'All three are marked DEAD', until: (app) => targets.every((id) => statusOf(app, id) === STATUS.DEAD) },
      {
        text: 'Every remaining sensor has a working route',
        until: (app) => [...app.controller.records.values()].every((r) => r.kind !== 'sensor' || targets.includes(r.id) || (r.route && !r.route.path.some((id) => targets.includes(id)))),
      },
    ],
  },
  {
    id: 'tower-failure',
    name: 'Communication tower fails',
    about: 'A tower carries most of the traffic. When it fails, sensors have to forward for each other.',
    prepare: (app) =>
      deployUntil(app, { preset: 'mixed', relays: [{ kind: 'tower', x: 940, y: 620 }] }, () => {
        const [tower] = busiestRelays(app, 'tower');
        return tower && tower.users.length >= 4 ? { target: tower.id, users: tower.users, select: tower.id } : null;
      }),
    steps: failureSteps,
  },
  {
    id: 'terrain',
    name: 'Terrain weakens the signal',
    about: 'A mountain ridge appears across the busiest link in open country.',
    prepare: (app) =>
      deployUntil(app, { preset: 'open' }, () => {
        const relay = pickRelay(app);
        if (!relay) return null;
        const next = app.controller.records.get(relay.target).route.path[1];
        const [a, b] = [app.world.nodes.get(relay.target), app.world.nodes.get(next)];
        if (Math.hypot(a.x - b.x, a.y - b.y) < 260) return null;
        return { ...relay, next, spot: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } };
      }),
    steps: ({ target, next, spot }) => {
      const usesLink = (app) =>
        [...app.controller.records.values()].some((r) => r.route?.path.some((id, i, path) => (id === target && path[i + 1] === next) || (id === next && path[i + 1] === target)));
      return [
        { text: `Data flows directly from ${target} to ${next}`, wait: 5 },
        {
          text: 'A mountain blocks the way between them',
          do: (app) => {
            app.paintTerrain([spot], 100, 'mountain');
            app.finishPainting('mountain');
          },
        },
        { text: 'The controller stops using that link', until: (app) => !usesLink(app) },
        { text: `${target} still reaches the station`, wait: 3, until: (app) => confirmed(app, [target]) },
      ];
    },
  },
  {
    id: 'low-battery',
    name: 'Low battery on a busy relay',
    about: 'The battery of the busiest relay runs down. The controller should move traffic away before it dies.',
    prepare: (app) => deployUntil(app, { preset: 'mixed' }, pickRelay),
    steps: ({ target, users }) => [
      { text: `${target} forwards data for ${users.length} other sensors`, wait: 5 },
      { text: 'Its battery starts to drain quickly', do: (app) => app.drainBattery(target, { from: 26, perSecond: 0.35 }) },
      { text: 'The controller reports it as degraded', until: (app) => statusOf(app, target) === STATUS.DEGRADED },
      { text: 'All traffic is moved to healthier relays', until: (app) => !app.controller.dependants(target).length },
      { text: `${target} is still running, so nobody was cut off`, until: (app) => app.world.nodes.get(target).powered },
    ],
  },
  {
    id: 'partition',
    name: 'Network splits in two',
    about: 'One sensor is the only bridge between two groups. When it fails, no route exists.',
    prepare: (app) => {
      app.deploy({
        seed: 5,
        preset: 'open',
        relays: [],
        station: { x: 1600, y: 620 },
        layout: [
          [180, 300], [150, 640], [240, 980], [390, 470], [420, 800], [500, 1030], [540, 250], [560, 640],
          [950, 630],
          [1350, 330], [1340, 660], [1370, 960], [1560, 260], [1600, 980], [1820, 420], [1840, 820],
        ],
      });
      return { target: 'S-009', select: 'S-009' };
    },
    steps: ({ target }) => [
      { text: `${target} is the only bridge between two groups`, wait: 5 },
      { text: `${target} is switched off`, do: (app) => app.fail(target) },
      { text: 'The controller reports a partition and invents no route', until: (app) => app.controller.partitions().some((g) => g.length >= 6) && statusOf(app, target) === STATUS.DEAD },
      {
        text: 'A tower is placed where the planner suggests',
        wait: 9,
        do: (app) => {
          const [group] = app.controller.partitions();
          const spot = group && app.suggestTower(group);
          if (spot) app.addDevice('tower', spot.x, spot.y);
        },
      },
      { text: 'The cut-off group is connected again', until: (app) => !app.controller.partitions().length },
    ],
  },
  {
    id: 'recovery',
    name: 'Sensor recovers',
    about: 'A relay fails, is repaired, and has to prove itself before it carries traffic again.',
    prepare: (app) => deployUntil(app, { preset: 'mixed' }, pickRelay),
    steps: (ctx) => [
      { text: `${ctx.target} is switched off`, wait: 4, do: (app) => app.fail(ctx.target) },
      { text: 'It is marked DEAD and traffic is rerouted', until: (app) => statusOf(app, ctx.target) === STATUS.DEAD && routed(app, ctx.users) },
      { text: 'It is repaired', wait: 6, do: (app) => app.restore(ctx.target) },
      { text: 'The controller hears it and marks it RECOVERING', until: (app) => statusOf(app, ctx.target) === STATUS.RECOVERING },
      { text: 'It stays healthy and is trusted again', until: (app) => [STATUS.ACTIVE, STATUS.DEGRADED].includes(statusOf(app, ctx.target)) },
      { text: 'It has a confirmed route of its own', until: (app) => confirmed(app, [ctx.target]) },
    ],
  },
];

export class ScenarioRunner {
  constructor(app) {
    this.app = app;
    this.current = null;
  }

  start(id) {
    const scenario = SCENARIOS.find((s) => s.id === id);
    this.app.pause();
    // The layouts are designed for the standard radio range.
    this.app.config.radio.range = createConfig().radio.range;
    const context = scenario.prepare(this.app);
    this.current = { scenario, context, steps: scenario.steps(context), index: 0, since: 0, acted: false };
    this.app.start();
    return context;
  }

  stop() {
    this.current = null;
  }

  get finished() {
    return this.current && this.current.index >= this.current.steps.length;
  }

  /** Call regularly while the simulation runs. */
  update() {
    const run = this.current;
    if (!run || this.finished) return;
    const step = run.steps[run.index];
    if (this.app.time - run.since < (step.wait ?? 0.8)) return;
    if (step.do && !run.acted) {
      step.do(this.app);
      run.acted = true;
    }
    if (step.until && !step.until(this.app)) return;
    run.index++;
    run.since = this.app.time;
    run.acted = false;
  }
}
