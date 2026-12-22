import { ALGORITHMS } from '../core/config.js';
import { CATEGORIES } from '../data/event-log.js';
import { route as routeText } from '../controller/explain.js';
import { ChartsPanel } from './charts.js';
import { clock, download, h, renderWhen, setText, withIds } from './dom.js';

const eventRow = (event) => h('li', { class: event.severity }, h('time', {}, clock(event.time)), h('span', { class: 'category' }, CATEGORIES[event.category]), h('span', {}, withIds(event.text)));

const decisionTitle = (d) => {
  if (d.type === 'commission') return 'First routes calculated';
  if (d.type === 'optimise') return `Better route for ${d.changes.map((c) => c.id).join(', ')}`;
  if (d.type === 'timeout') return `${d.subjects.join(', ')} went silent`;
  if (d.type === 'link') return `Link lost: ${d.subjects.join(', ')}`;
  if (d.type === 'returned') return `${d.subjects.join(', ')} is back`;
  return 'Change by the operator';
};

/** Bottom: the central controller, the event log and the charts. */
export class Dock {
  constructor(app, map) {
    this.app = app;
    this.map = map;
    this.chosen = null; // decision picked by the user; otherwise the newest is shown
    this.charts = new ChartsPanel(app);
    this.tabs = [
      { id: 'controller', label: 'Central controller', body: this.#controller() },
      { id: 'log', label: 'Event log', body: this.#log() },
      { id: 'charts', label: 'Performance', body: this.charts.element },
    ];
    for (const tab of this.tabs) tab.button = h('button', { role: 'tab', onclick: () => this.open(tab.id) }, tab.label);
    this.activity = h('span', { class: 'activity' });
    this.fold = h('button', { class: 'quiet fold', 'aria-expanded': 'true', onclick: () => this.#fold(!document.body.classList.contains('folded')) }, 'Hide panel');
    this.element = h('div', { class: 'dock' }, h('div', { class: 'tabs', role: 'tablist' }, this.tabs.map((t) => t.button), this.activity, this.fold), this.tabs.map((t) => t.body));
    app.on('rebuilt', () => (this.chosen = null));
    this.open('controller');
  }

  #fold(folded) {
    document.body.classList.toggle('folded', folded);
    this.fold.textContent = folded ? 'Show panel' : 'Hide panel';
    this.fold.setAttribute('aria-expanded', !folded);
  }

  open(id) {
    this.#fold(false);
    this.current = id;
    for (const tab of this.tabs) {
      tab.body.hidden = tab.id !== id;
      tab.button.setAttribute('aria-selected', tab.id === id);
    }
    this.update();
  }

  update() {
    setText(this.activity, this.app.status === 'running' ? `${this.app.controller.activity}` : this.app.status === 'paused' ? 'Paused' : 'Ready to start');
    if (this.current === 'controller') this.#updateController();
    if (this.current === 'log') this.#updateLog();
    if (this.current === 'charts') this.charts.update();
  }

  // ---- Controller ------------------------------------------------------------

  #controller() {
    this.decisionList = h('ul', { class: 'decision-list' });
    this.decision = h('div', { class: 'decision' });
    this.feed = h('ul', { class: 'events' });
    return h('div', { class: 'controller', role: 'tabpanel' },
      h('section', {}, h('h3', {}, 'Decisions'), this.decisionList),
      h('section', { class: 'wide' }, this.decision),
      h('section', {}, h('h3', {}, 'Controller activity'), this.feed));
  }

  #updateController() {
    const { decisions } = this.app.controller;
    const shown = decisions.find((d) => d === this.chosen) ?? decisions.at(-1);
    renderWhen(this.decisionList, [decisions.length, decisions.at(-1)?.time, shown?.id], () =>
      decisions.slice(-60).reverse().map((d) =>
        h('li', {}, h('button', { 'aria-current': d === shown ? 'true' : null, onclick: () => {
          this.chosen = d === decisions.at(-1) ? null : d;
          this.update();
        } }, h('time', {}, clock(d.time)), h('span', {}, withIds(decisionTitle(d)))))));
    if (shown) renderWhen(this.decision, `${shown.id}@${shown.time}:${shown.changes.length}`, () => this.#explain(shown));
    const wanted = new Set(['controller', 'failure', 'routing', 'sensor']);
    const { version } = this.app.log;
    if (this.feedVersion !== version) {
      this.feedVersion = version;
      const events = this.app.log.query({ categories: wanted, limit: 40 });
      renderWhen(this.feed, `${events[0]?.uid}`, () => events.map(eventRow));
    }
  }

  #explain(d) {
    const relevant = d.changes.slice(0, 40);
    return [
      h('h3', {}, decisionTitle(d)),
      h('p', {}, withIds(d.cause)),
      h('p', { class: 'muted' }, `Algorithm: ${ALGORITHMS[d.algorithm]}. ${d.changes.length} ${d.changes.length === 1 ? 'route' : 'routes'} set${d.cutOff.length ? `, ${d.cutOff.length} without any path` : ''}.`),
      relevant.length
        ? h('table', { class: 'plain routes' },
            h('thead', {}, h('tr', {}, ['Sensor', d.type === 'commission' ? null : 'Previous route', 'New route', 'Cost', 'Hops'].filter(Boolean).map((t) => h('th', {}, t)))),
            h('tbody', {}, relevant.flatMap((c) => [
              h('tr', {}, h('td', {}, h('button', { class: 'link', onclick: () => this.map.select(c.id) }, c.id)), d.type === 'commission' ? null : h('td', { class: 'old' }, withIds(routeText(c.from))), h('td', { class: 'new' }, withIds(routeText(c.to))), h('td', {}, c.cost.toFixed(2)), h('td', {}, c.hops)),
              c.why ? h('tr', { class: 'why' }, h('td', {}), h('td', { colspan: '4' }, withIds(c.why))) : null,
            ])))
        : null,
      d.cutOff.length ? h('p', { class: 'cut' }, `No valid route exists for ${d.cutOff.map((c) => c.id).join(', ')}. The controller marks them as disconnected and keeps looking for a path.`) : null,
    ];
  }

  // ---- Event log -------------------------------------------------------------

  #log() {
    this.filters = new Set(Object.keys(CATEGORIES));
    const chips = Object.entries(CATEGORIES).map(([id, name]) => {
      const box = h('input', { type: 'checkbox', checked: true, onchange: () => {
        if (box.checked) this.filters.add(id);
        else this.filters.delete(id);
        this.update();
      } });
      return h('label', { class: 'check' }, box, name);
    });
    this.device = h('select', { 'aria-label': 'Filter by device', onchange: () => this.update() });
    this.routine = h('input', { type: 'checkbox', onchange: () => this.update() });
    this.events = h('ul', { class: 'events full' });
    const save = (text, extension, type) => download(`network-events.${extension}`, text, type);
    return h('div', { class: 'log', role: 'tabpanel' },
      h('div', { class: 'dock-tools' }, this.device, chips,
        h('label', { class: 'check', title: 'Every heartbeat and every reading' }, this.routine, 'Routine traffic'),
        h('span', { class: 'grow' }),
        h('button', { class: 'quiet', onclick: () => save(this.app.log.toCsv(), 'csv', 'text/csv') }, 'Export CSV'),
        h('button', { class: 'quiet', onclick: () => save(JSON.stringify({ note: 'Simulated data', events: this.app.log.events, decisions: this.app.controller.decisions }, null, 2), 'json', 'application/json') }, 'Export JSON'),
        h('button', { class: 'quiet', onclick: () => {
          this.app.log.clear();
          this.update();
        } }, 'Clear log')),
      this.events);
  }

  #updateLog() {
    const ids = [...this.app.controller.records.keys()];
    renderWhen(this.device, ids, () => {
      const before = this.device.value;
      queueMicrotask(() => (this.device.value = ids.includes(before) ? before : ''));
      return [h('option', { value: '' }, 'All devices'), ...ids.map((id) => h('option', { value: id }, id))];
    });
    const key = [this.app.log.version, [...this.filters], this.device.value, this.routine.checked];
    renderWhen(this.events, key, () => {
      const events = this.app.log.query({ categories: this.filters, node: this.device.value, routine: this.routine.checked, limit: 250 });
      return events.length ? events.map(eventRow) : [h('li', {}, h('span', { class: 'muted' }, 'No events match this filter.'))];
    });
  }
}
