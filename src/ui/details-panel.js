import { ALGORITHMS, NODE_KINDS, STATUS } from '../core/config.js';
import { radioRange } from '../simulation/radio.js';
import { route as routeText } from '../controller/explain.js';
import { clock, h, percent, renderWhen, setText, slider, statusIcon, statusTag, withIds } from './dom.js';

const facts = (names) => {
  const cells = Object.fromEntries(names.map((name) => [name, h('dd', {}, '–')]));
  const element = h('dl', { class: 'facts' }, names.map((name) => h('div', {}, h('dt', {}, name), cells[name])));
  return { element, set: (name, value) => setText(cells[name], value) };
};

const setRich = (element, text) => renderWhen(element, text, () => withIds(text));

const PART_LABELS = { hop: 'Hops', distance: 'Distance', signal: 'Signal', loss: 'Packet loss', congestion: 'Congestion', battery: 'Relay batteries', terrain: 'Terrain', recovering: 'Recovering relays', unsteady: 'Unsteady links' };

/** Right side: network overview, the selected device, and routing settings. */
export class DetailsPanel {
  constructor(app, map) {
    this.app = app;
    this.map = map;
    this.tabs = [
      { id: 'network', label: 'Network', body: this.#network() },
      { id: 'device', label: 'Sensor', body: this.#device() },
      { id: 'routing', label: 'Routing', body: this.#routing() },
    ];
    for (const tab of this.tabs) tab.button = h('button', { role: 'tab', onclick: () => this.open(tab.id) }, tab.label);
    this.element = h('div', { class: 'details' }, h('div', { class: 'tabs', role: 'tablist' }, this.tabs.map((t) => t.button)), this.tabs.map((t) => t.body));
    map.on('select', (id) => (id ? this.open('device') : this.update()));
    this.open('network');
  }

  open(id) {
    this.current = id;
    for (const tab of this.tabs) {
      tab.body.hidden = tab.id !== id;
      tab.button.setAttribute('aria-selected', tab.id === id);
    }
    this.update();
  }

  update() {
    if (this.current === 'network') this.#updateNetwork();
    if (this.current === 'device') this.#updateDevice();
    if (this.current === 'routing') this.#updateRouting();
  }

  // ---- Network ---------------------------------------------------------------

  #network() {
    const tile = (label, status, hint) => {
      const value = h('b', {}, '–');
      return { value, element: h('div', { class: 'metric', title: hint }, h('span', {}, status ? statusIcon(status) : null, label), value) };
    };
    this.metrics = {
      total: tile('Total sensors'),
      active: tile('Active', STATUS.ACTIVE, 'Includes recovering sensors'),
      degraded: tile('Degraded', STATUS.DEGRADED, 'Includes sensors suspected of failing'),
      dead: tile('Dead', STATUS.DEAD, 'Silent, although their neighbours are heard'),
      disconnected: tile('Disconnected', STATUS.DISCONNECTED, 'No path to the station'),
      relays: tile('Relay towers', null, 'Towers, repeaters and gateways'),
      links: tile('Active links'),
      coverage: tile('Area covered', null, 'Share of the map where a sensor would find a signal'),
      battery: tile('Average battery'),
      pdr: tile('Delivery ratio', null, 'Share of readings that reached the station in the last 30 seconds'),
      latency: tile('Average latency', null, 'Modelled radio delay. Packets are drawn slower so you can see them.'),
      routeChanges: tile('Route changes'),
    };
    this.partitionList = h('div', {});
    return h('div', { class: 'tab-body', role: 'tabpanel' },
      h('div', { class: 'metrics' }, Object.values(this.metrics).map((m) => m.element)),
      this.partitionList,
      h('p', { class: 'hint' }, 'Health combines connected sensors (45%), readings delivered (30%), link quality (15%) and battery (10%).'));
  }

  #updateNetwork() {
    const s = this.app.summary();
    const show = { ...s, coverage: percent(s.coverage), battery: s.battery === null ? 'No data' : `${Math.round(s.battery)}%`, pdr: percent(s.pdr, 1), latency: s.latency === null ? 'No data' : `${Math.round(s.latency)} ms` };
    for (const [name, { value }] of Object.entries(this.metrics)) setText(value, show[name]);
    const groups = this.app.controller.partitions();
    renderWhen(this.partitionList, groups, () =>
      groups.map((ids) => h('div', { class: 'cut-off' }, h('h3', {}, ids.length === 1 ? 'Cut-off sensor' : `Cut-off group of ${ids.length}`), h('p', {}, ids.join(', ')))));
  }

  // ---- Device ----------------------------------------------------------------

  #device() {
    this.list = h('div', { class: 'device-list' });
    this.title = h('h2', {});
    this.state = h('div', {});
    this.reason = h('p', { class: 'reason' });
    this.truth = h('p', { class: 'truth' });
    const act = (label, run) => h('button', { onclick: () => run(this.map.selected) }, label);
    this.actions = {
      fail: act('Switch off', (id) => this.app.fail(id)),
      block: act('Block radio', (id) => this.app.interrupt(id)),
      weaken: act('Weaken signal', (id) => this.app.weaken(id)),
      drain: act('Drain battery', (id) => this.app.drainBattery(id)),
      restore: act('Repair', (id) => this.app.restore(id)),
      remove: act('Remove', (id) => {
        this.app.removeDevice(id);
        this.map.select(null);
      }),
    };
    this.path = h('p', { class: 'path' });
    this.pathWhy = h('p', { class: 'hint' });
    this.facts = facts(['Position', 'Battery', 'Signal (RSSI)', 'Signal-to-noise', 'Radio range', 'Last heartbeat', 'Missed in a row', 'Neighbours', 'Next hop', 'Forwards for', 'Packets sent', 'Packets received', 'Packet loss', 'Latency', 'Uptime']);
    this.readings = facts(['Temperature', 'Humidity', 'Pressure']);
    this.readingsBlock = h('div', {}, h('h3', {}, 'Latest readings (simulated)'), this.readings.element);
    this.rangeSlider = slider({ label: 'Radio range of this device', min: 40, max: 160, step: 10, value: 100, format: (v) => `${v}%`, onchange: (v) => this.app.setRangeScale(this.map.selected, v / 100) });
    this.neighbours = h('div', {});
    this.detail = h('div', { class: 'device' },
      h('div', { class: 'device-head' }, this.title, this.state, h('button', { class: 'quiet', onclick: () => this.map.select(null) }, 'All sensors')),
      this.reason, this.truth,
      h('div', { class: 'buttons' }, Object.values(this.actions)),
      h('h3', {}, 'Route to the station'), this.path, this.pathWhy,
      this.facts.element, this.readingsBlock, this.rangeSlider,
      h('h3', {}, 'Neighbours'), this.neighbours);
    return h('div', { class: 'tab-body', role: 'tabpanel' }, this.list, this.detail);
  }

  #updateDevice() {
    const { app } = this;
    const id = this.map.selected;
    const record = id && app.controller.records.get(id);
    this.detail.hidden = !record;
    this.list.hidden = Boolean(record);
    if (!record) return this.#updateList();
    const node = app.world.nodes.get(id);
    const isSensor = record.kind === 'sensor';
    const isStation = record.kind === 'station';
    setText(this.title, id);
    renderWhen(this.state, record.status, () => statusTag(record.status));
    setRich(this.reason, isStation ? `${NODE_KINDS.station.label}. It monitors every device and calculates all routes.` : `Controller: ${record.statusReason}`);
    const problems = [
      !node.powered && (node.powerLoss === 'battery' ? 'the battery is empty' : 'the device is switched off'),
      node.blocked && 'the radio is blocked, the device itself is running',
      node.weakDb && 'the signal is weakened by 9 dB',
      node.powered && node.drainPerSecond && 'the battery is draining quickly',
    ].filter(Boolean);
    this.truth.hidden = isStation;
    setText(this.truth, `Simulation: ${problems.length ? problems.join('; ') : 'the device is working'}.`);

    const { fail, block, weaken, drain, restore, remove } = this.actions;
    for (const button of Object.values(this.actions)) button.hidden = isStation;
    if (!isStation) {
      fail.disabled = !node.powered;
      block.disabled = !node.powered || node.blocked;
      weaken.disabled = !node.powered || Boolean(node.weakDb);
      drain.hidden = !isSensor;
      drain.disabled = !node.powered || Boolean(node.drainPerSecond);
      restore.disabled = !app.hasFault(id);
      remove.disabled = false;
    }

    const route = record.route;
    const noRoute = record.timedOut ? 'No route. Silent sensors are left out until they are heard again.' : 'No route. The controller found no working path.';
    setRich(this.path, isSensor ? (route ? routeText(route.path) : noRoute) : isStation ? 'This is the station.' : 'Relays send no readings of their own. They forward packets for sensors.');
    setRich(this.pathWhy, route ? `Cost ${route.cost.toFixed(2)}, ${route.hops} ${route.hops === 1 ? 'hop' : 'hops'}, ${ALGORITHMS[route.algorithm]}. ${route.why}` : '');

    const next = route && app.controller.links.get([id, route.path[1]].sort().join('|'));
    const best = next ?? [...record.neighbours.values()].sort((a, b) => b.margin - a.margin)[0];
    const loss = app.controller.lossOf(record);
    const silent = record.timedOut ? ' (last known)' : '';
    const set = this.facts.set;
    set('Position', `${Math.round(record.x)}, ${Math.round(record.y)} m`);
    set('Battery', NODE_KINDS[record.kind].mains ? 'Mains power' : `${record.battery.toFixed(0)}%${silent}`);
    set('Signal (RSSI)', best ? `${best.rssi.toFixed(0)} dBm${silent}` : '–');
    set('Signal-to-noise', best ? `${best.snr.toFixed(0)} dB${silent}` : '–');
    set('Radio range', `${Math.round(radioRange(node, app.config))} m`);
    set('Last heartbeat', isStation ? '–' : record.lastHeartbeat === null ? 'Never' : `${Math.max(0, app.time - record.lastHeartbeat).toFixed(0)} s ago`);
    set('Missed in a row', isStation ? '–' : record.missed);
    set('Neighbours', record.timedOut ? 0 : record.neighbours.size);
    set('Next hop', route?.path[1] ?? '–');
    set('Forwards for', `${app.controller.dependants(id).length} sensors`);
    set('Packets sent', isStation ? node.tx : record.tx);
    set('Packets received', isStation ? node.rx : record.rx);
    set('Packet loss', loss === null ? 'No data' : percent(loss));
    set('Latency', record.latencyMs === null ? 'No data' : `${record.latencyMs.toFixed(0)} ms`);
    set('Uptime', clock(isStation ? app.time : record.uptime));

    this.readingsBlock.hidden = !isSensor;
    if (isSensor && record.readings) {
      this.readings.set('Temperature', `${record.readings.temperature.toFixed(1)} °C`);
      this.readings.set('Humidity', `${record.readings.humidity.toFixed(0)}%`);
      this.readings.set('Pressure', `${record.readings.pressure.toFixed(0)} hPa`);
    }
    this.rangeSlider.set(Math.round(node.rangeScale * 100));
    const links = [...app.controller.links.values()].filter((l) => l.a === id || l.b === id).map((l) => ({ id: l.a === id ? l.b : l.a, state: l.state, rssi: l.rssi.toFixed(0), distance: Math.round(l.distance) })).sort((a, b) => b.rssi - a.rssi);
    renderWhen(this.neighbours, [id, links], () =>
      links.length
        ? h('table', { class: 'plain' }, h('tbody', {}, links.map((l) => h('tr', {}, h('td', {}, h('i', { class: `line ${l.state}` }), l.id), h('td', {}, l.state === 'weak' ? 'Weak' : 'Healthy'), h('td', {}, `${l.rssi} dBm`), h('td', {}, `${l.distance} m`)))))
        : h('p', { class: 'hint' }, 'No working links.'));
  }

  #updateList() {
    const rows = [...this.app.controller.records.values()].filter((r) => r.kind !== 'station');
    renderWhen(this.list, rows.map((r) => [r.id, r.status, Math.round(r.battery), r.route?.hops]), () => [
      h('p', { class: 'hint' }, 'Select a device here or on the map.'),
      h('table', { class: 'plain' },
        h('thead', {}, h('tr', {}, ['Device', 'Status', 'Battery', 'Hops'].map((t) => h('th', {}, t)))),
        h('tbody', {}, rows.map((r) => h('tr', {}, h('td', {}, h('button', { class: 'link', onclick: () => this.map.select(r.id) }, r.id)), h('td', {}, statusTag(r.status)), h('td', {}, NODE_KINDS[r.kind].mains ? 'Mains' : `${Math.round(r.battery)}%`), h('td', {}, r.route?.hops ?? '–'))))),
    ]);
  }

  // ---- Routing ---------------------------------------------------------------

  #routing() {
    const { app } = this;
    const notes = { dijkstra: 'Finds the cheapest path.', astar: 'Also finds the cheapest path, but searches towards the station first.', bfs: 'Finds the fewest hops. Ignores signal, battery and load.' };
    this.radios = Object.entries(ALGORITHMS).map(([id, name]) => {
      const input = h('input', { type: 'radio', name: 'algorithm', value: id, onchange: () => app.setAlgorithm(id) });
      return { id, input, element: h('label', { class: 'choice' }, input, h('span', {}, h('b', {}, name), h('small', {}, notes[id]))) };
    });
    const labels = { distance: 'Distance', signal: 'Signal strength', loss: 'Packet loss', congestion: 'Congestion', battery: 'Low battery', terrain: 'Terrain' };
    this.compare = h('div', {});
    this.parts = h('div', {});
    return h('div', { class: 'tab-body', role: 'tabpanel' },
      h('h3', {}, 'Algorithm'), this.radios.map((r) => r.element),
      h('h3', {}, 'What makes a link expensive'),
      Object.entries(labels).map(([name, label]) => slider({ label, min: 0, max: 5, step: 0.1, value: app.config.routing.weights[name], format: (v) => v.toFixed(1), onchange: (v) => app.setWeight(name, v) })),
      this.compare, this.parts);
  }

  #updateRouting() {
    const { app } = this;
    for (const { id, input } of this.radios) input.checked = app.config.routing.algorithm === id;
    const record = app.controller.records.get(this.map.selected);
    if (record?.kind !== 'sensor' || record.timedOut) {
      renderWhen(this.compare, 'none', () => [h('h3', {}, 'Compare algorithms'), h('p', { class: 'hint' }, 'Select a working sensor on the map to compare all three algorithms for it.')]);
      renderWhen(this.parts, 'none', () => null);
      return;
    }
    const results = app.controller.engine.compareAlgorithms(app.controller.buildGraph(), record.id);
    const rows = results.map(({ name, result }) => ({ name: ALGORITHMS[name], path: result ? routeText(result.path) : 'No route', cost: result?.cost.toFixed(2) ?? '–', hops: result?.hops ?? '–', explored: result?.explored ?? '–' }));
    renderWhen(this.compare, [record.id, rows], () => [
      h('h3', {}, `Compare algorithms for ${record.id}`),
      rows.map((r) => h('div', { class: 'compare' }, h('b', {}, r.name), h('span', { class: 'path' }, withIds(r.path)), h('span', { class: 'muted' }, `Cost ${r.cost}, ${r.hops} hops, ${r.explored} devices checked`))),
    ]);
    const parts = Object.entries(record.route?.parts ?? {}).filter(([, v]) => v >= 0.005).map(([name, v]) => [PART_LABELS[name], v.toFixed(2)]);
    renderWhen(this.parts, [record.id, parts], () =>
      parts.length ? [h('h3', {}, `Cost of the current route of ${record.id}`), h('table', { class: 'plain' }, h('tbody', {}, parts.map(([name, v]) => h('tr', {}, h('td', {}, name), h('td', {}, v)))))] : null);
  }
}
