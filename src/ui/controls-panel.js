import { TERRAIN_LABELS, TERRAIN_ORDER, TERRAIN_PRESETS } from '../core/config.js';
import { SCENARIOS } from '../scenarios/scenarios.js';
import { h, renderWhen, setText, slider, withIds } from './dom.js';
import { TERRAIN_COLORS } from './terrain-painter.js';

const section = (title, open, ...children) => h('details', { class: 'section', open }, h('summary', {}, title), h('div', { class: 'section-body' }, children));

/** Left side: everything that changes the deployment or the settings. */
export class ControlsPanel {
  constructor(app, map, runner, { onScenario }) {
    this.app = app;
    this.map = map;
    this.runner = runner;
    this.onScenario = onScenario;
    this.toolButtons = [];
    this.steps = new ScenarioSteps(runner);
    this.element = h('div', { class: 'controls' }, this.#scenarios(), this.#deployment(), this.#terrain(), this.#relays(), this.#monitoring(), this.#faults());
    map.app.on('changed', () => this.update());
    app.on('rebuilt', () => this.update());
    this.useTool({ tool: 'select' });
    this.update();
  }

  // ---- Map tools -------------------------------------------------------------

  useTool(mode) {
    this.map.setMode(mode);
    for (const { button, mode: own } of this.toolButtons) {
      const active = own.tool === mode.tool && own.kind === mode.kind && own.type === mode.type;
      button.setAttribute('aria-pressed', active);
    }
    this.onTool?.(mode);
  }

  /** A button that switches a map tool on, or off when it is already on. */
  toolButton(label, mode, extra = {}) {
    const button = h('button', { ...extra, 'aria-pressed': 'false', onclick: () => this.useTool(button.getAttribute('aria-pressed') === 'true' ? { tool: 'select' } : mode) }, label);
    this.toolButtons.push({ button, mode });
    return button;
  }

  // ---- Sections --------------------------------------------------------------

  #scenarios() {
    const about = h('p', { class: 'hint' }, SCENARIOS[1].about);
    const select = h('select', { 'aria-label': 'Scenario', onchange: () => setText(about, SCENARIOS.find((s) => s.id === select.value).about) }, SCENARIOS.map((s) => h('option', { value: s.id }, s.name)));
    select.value = 'single-failure';
    return section('Scenarios', true, select, about, h('button', { class: 'primary', onclick: () => this.onScenario(select.value) }, 'Run scenario'), this.steps.element);
  }

  #deployment() {
    this.count = slider({ label: 'Sensors', min: 3, max: 80, step: 1, value: this.app.sensorCount, onchange: (n) => this.app.setSensorCount(n) });
    this.exact = h('input', { type: 'number', min: '3', max: '80', value: String(this.app.sensorCount), 'aria-label': 'Exact number of sensors' });
    this.exact.addEventListener('change', () => this.app.setSensorCount(Math.min(80, Math.max(3, Math.round(Number(this.exact.value)) || 20))));
    this.removeButton = h('button', { title: 'Removes the selected device', onclick: () => this.app.removeDevice(this.map.selected) }, 'Remove');
    return section(
      'Deployment',
      true,
      this.count,
      h('div', { class: 'row' }, h('span', { class: 'grow' }, 'Exact number'), this.exact),
      h('div', { class: 'buttons' },
        h('button', { title: 'New random positions for all sensors', onclick: () => this.app.deploy({ seed: Math.floor(Math.random() * 1e9) }) }, 'New layout'),
        h('button', { title: 'Adds a sensor at a random spot', onclick: () => this.app.addSensorAtRandom() }, 'Add one'),
        this.toolButton('Place on map', { tool: 'add', kind: 'sensor' }),
        this.removeButton),
      h('p', { class: 'hint' }, 'Drag any device on the map to move it.'),
    );
  }

  #terrain() {
    this.preset = h('select', { 'aria-label': 'Terrain', onchange: () => this.app.setTerrain(this.preset.value) }, Object.entries(TERRAIN_PRESETS).map(([id, name]) => h('option', { value: id }, name)));
    const swatches = TERRAIN_ORDER.map((type) => this.toolButton([h('i', { style: `background:${TERRAIN_COLORS[type]}` }), TERRAIN_LABELS[type]], { tool: 'paint', type }, { class: 'swatch' }));
    const rule = (type, name, label) => {
      const input = h('input', { type: 'number', min: '0', max: '30', step: '0.1', value: String(this.app.config.terrain[type][name]), 'aria-label': `${TERRAIN_LABELS[type]}: ${label}` });
      input.addEventListener('change', () => this.app.setTerrainRule(type, name, Math.min(30, Math.max(0, Number(input.value) || 0))));
      return h('td', {}, input);
    };
    const rules = h('table', { class: 'rules' },
      h('thead', {}, h('tr', {}, h('th', {}, ''), h('th', {}, 'Loss, dB per 100 m'), h('th', {}, 'Noise, dB'))),
      h('tbody', {}, TERRAIN_ORDER.map((type) => h('tr', {}, h('th', {}, TERRAIN_LABELS[type]), rule(type, 'lossPer100m', 'loss in dB per 100 m'), rule(type, 'interferenceDb', 'noise in dB')))));
    return section(
      'Terrain',
      true,
      this.preset,
      h('p', { class: 'hint' }, 'Or pick a type and paint it onto the map:'),
      h('div', { class: 'swatches' }, swatches),
      slider({ label: 'Brush size', min: 40, max: 240, step: 10, value: this.map.brush, format: (v) => `${v} m`, live: true, onchange: (v) => (this.map.brush = v) }),
      h('details', { class: 'inner' }, h('summary', {}, 'How terrain affects radio'), rules),
    );
  }

  #relays() {
    return section(
      'Towers and relays',
      false,
      h('p', { class: 'hint' }, 'They extend coverage and forward packets. All routing decisions stay with the central station.'),
      h('div', { class: 'buttons' },
        this.toolButton('Place tower', { tool: 'add', kind: 'tower' }, { title: 'Long range, sees over most terrain' }),
        this.toolButton('Place repeater', { tool: 'add', kind: 'repeater' }, { title: 'Medium range' }),
        this.toolButton('Place gateway', { tool: 'add', kind: 'gateway' }, { title: 'Has its own wired line to the central station' })),
    );
  }

  #monitoring() {
    const { app } = this;
    const hb = (name, props) => slider({ value: app.config.heartbeat[name], onchange: (v) => app.setHeartbeat(name, v), ...props });
    const seconds = (v) => `${v} s`;
    return section(
      'Radio and heartbeats',
      false,
      (this.range = slider({ label: 'Communication range', min: 200, max: 1000, step: 20, value: app.config.radio.range, format: (v) => `${v} m`, hint: 'In open field. Terrain shortens it.', onchange: (v) => app.setRadioRange(v) })),
      hb('interval', { label: 'Heartbeat interval', min: 1, max: 10, step: 0.5, format: seconds }),
      hb('missedThreshold', { label: 'Missed heartbeats until dead', min: 1, max: 8, step: 1 }),
      hb('timeout', { label: 'Sensor timeout', min: 0.5, max: 6, step: 0.5, format: seconds, hint: 'How late a heartbeat may be before it counts as missed' }),
      hb('recoveryTimeout', { label: 'Recovery timeout', min: 0, max: 30, step: 1, format: seconds, hint: 'How long a returning sensor must stay healthy before it is trusted' }),
    );
  }

  #faults() {
    this.restoreButton = h('button', { onclick: () => this.app.restoreAll() }, 'Repair all');
    return section(
      'Simulated faults',
      true,
      h('div', { class: 'buttons' },
        h('button', { onclick: () => this.map.select(this.app.failRandom(1)[0] ?? null) }, 'Fail one'),
        h('button', { onclick: () => this.app.failRandom(3) }, 'Fail three'),
        this.restoreButton),
      h('p', { class: 'hint' }, 'Random sensors are switched off. Select a sensor to block its radio, weaken its signal or drain its battery.'),
    );
  }

  update() {
    this.steps.update();
    this.count.set(this.app.sensorCount);
    if (document.activeElement !== this.exact) this.exact.value = this.app.sensorCount;
    this.range.set(this.app.config.radio.range);
    this.preset.value = this.app.terrain.preset;
    const removable = this.map.selected && this.app.world.nodes.get(this.map.selected)?.kind !== 'station';
    this.removeButton.disabled = !removable;
    this.restoreButton.disabled = ![...this.app.world.nodes.keys()].some((id) => this.app.hasFault(id));
  }
}

/** Steps of the running scenario, below the button that started it. */
class ScenarioSteps {
  constructor(runner) {
    this.runner = runner;
    this.element = h('div', { class: 'scenario-steps', hidden: true, 'aria-live': 'polite' });
  }

  update() {
    const run = this.runner.current;
    this.element.hidden = !run;
    if (!run) return;
    renderWhen(this.element, `${run.scenario.id}:${run.steps[0].text}:${run.index}`, () => [
      h('ol', {}, run.steps.map((step, i) => h('li', { class: i < run.index ? 'done' : i === run.index ? 'now' : '' }, withIds(step.text)))),
      this.runner.finished ? h('p', { class: 'hint' }, 'Finished. The simulation keeps running, so you can try things yourself.') : null,
    ]);
  }
}
