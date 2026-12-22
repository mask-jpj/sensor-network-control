import { App } from './app.js';
import { ScenarioRunner } from './scenarios/scenarios.js';
import { ControlsPanel } from './ui/controls-panel.js';
import { DetailsPanel } from './ui/details-panel.js';
import { Dock } from './ui/dock.js';
import { clock, h, icon, setText } from './ui/dom.js';
import { MapView } from './ui/map-view.js';
import { MessageStrip, Timeline, Tooltip } from './ui/overlays.js';

const $ = (id) => document.getElementById(id);
const PANEL_INTERVAL = 250; // ms between panel updates; the map draws every frame

const seed = Number(new URLSearchParams(location.search).get('seed')) || Math.floor(Math.random() * 1e9);
const app = new App({ seed });
const runner = new ScenarioRunner(app);
const map = new MapView($('map'), app);
const dock = new Dock(app, map);
const details = new DetailsPanel(app, map);
const timeline = new Timeline(app, map);
const message = new MessageStrip(app, map, dock);
const controls = new ControlsPanel(app, map, runner, {
  onScenario(id) {
    timeline.goLive();
    const { select } = runner.start(id);
    map.fit();
    map.select(select ?? null);
    refresh();
  },
});

// ---- Top bar -----------------------------------------------------------------

const runButton = h('button', { class: 'primary run', onclick: () => {
  timeline.goLive();
  if (app.status === 'running') app.pause();
  else app.start();
  refresh();
} });
const resetButton = h('button', { onclick: () => {
  runner.stop();
  timeline.goLive();
  app.reset();
  refresh();
} }, icon('reset'), 'Reset');
const speeds = [0.5, 1, 2, 4].map((speed) => h('button', { 'aria-pressed': String(speed === 1), onclick: (event) => {
  app.speed = speed;
  speeds.forEach((b) => b.setAttribute('aria-pressed', b === event.currentTarget));
} }, `${speed}×`));
$('run-controls').append(runButton, resetButton, h('div', { class: 'segmented', role: 'group', 'aria-label': 'Simulation speed' }, speeds));

const RUN_LABELS = { ready: ['play', 'Start'], paused: ['play', 'Resume'], running: ['pause', 'Pause'] };
const STATE_LABELS = { ready: 'Ready', paused: 'Paused', running: 'Running' };

function updateTopBar() {
  if (runButton.dataset.status !== app.status) {
    runButton.dataset.status = app.status;
    const [name, label] = RUN_LABELS[app.status];
    runButton.replaceChildren(icon(name), label);
  }
  $('state').dataset.status = app.status;
  setText($('state'), `${STATE_LABELS[app.status]} ${clock(app.time)}`);
  const { health, active, total, dead, disconnected } = app.summary();
  setText($('health-value'), `${Math.round(health)}%`);
  $('health-bar').style.width = `${health}%`;
  $('health').dataset.level = health > 85 ? 'good' : health > 65 ? 'warning' : 'critical';
  const lost = dead + disconnected;
  setText($('health-text'), lost ? `${lost} of ${total} sensors lost` : active === total ? 'All sensors working' : `${total - active} of ${total} sensors need attention`);
}

// ---- Map tools ---------------------------------------------------------------

const layer = (name, label) => {
  const box = h('input', { type: 'checkbox', checked: map.layers[name], onchange: () => (map.layers[name] = box.checked) });
  return h('label', { class: 'check' }, box, label);
};
const layers = h('details', { class: 'menu' }, h('summary', {}, 'Layers'),
  h('div', {}, layer('coverage', 'Coverage gaps'), layer('links', 'Unused links'), layer('packets', 'Packets and heartbeats'), layer('coordinates', 'Coordinates')));
const HINTS = {
  select: () => 'Click a device for details. Drag it to move it.',
  add: ({ kind }) => `Click the map to place a ${kind}. Press Esc when done.`,
  paint: ({ type }) => `Drag to paint ${type === 'open' ? 'open field' : type}. Press Esc when done.`,
};
controls.onTool = (mode) => {
  message.setHint(HINTS[mode.tool](mode), mode.tool !== 'select');
};
controls.onTool({ tool: 'select' });
$('map-tools').append(
  message.element,
  layers,
  h('div', { class: 'segmented' },
    h('button', { 'aria-label': 'Zoom out', onclick: () => map.zoom(1 / 1.3) }, '−'),
    h('button', { 'aria-label': 'Zoom in', onclick: () => map.zoom(1.3) }, '+'),
    h('button', { onclick: () => map.fit() }, 'Fit')),
);

$('left').append(controls.element);
$('right').append(details.element);
$('dock').append(dock.element);
$('timeline').append(timeline.element);
$('map-area').append(new Tooltip(app, map).element);

document.addEventListener('keydown', (event) => {
  if (event.target.matches('input, select, textarea')) return;
  if (event.key === 'Escape') controls.useTool({ tool: 'select' });
  if (event.key === 'Delete' && map.selected) {
    app.removeDevice(map.selected);
    map.select(null);
  }
});

// ---- Loop --------------------------------------------------------------------

function refresh() {
  updateTopBar();
  controls.update();
  details.update();
  dock.update();
  timeline.update();
  message.update();
}

let last = performance.now();
let panelsDue = 0;
function frame(now) {
  requestAnimationFrame(frame); // first, so that one failed frame cannot stop the page
  app.advance((now - last) / 1000);
  last = now;
  runner.update();
  timeline.tick(now);
  map.draw();
  if (now >= panelsDue) {
    panelsDue = now + PANEL_INTERVAL;
    refresh();
  }
}
app.on('changed', () => (panelsDue = 0));
requestAnimationFrame(frame);

// For the browser console and automated checks.
window.simulation = { app, map, runner, dock, details, timeline };
