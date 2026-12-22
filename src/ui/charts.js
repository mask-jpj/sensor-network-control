import { clock, h, renderWhen, setText } from './dom.js';

const WINDOW = 300; // seconds shown
const SERIES = ['var(--series-1)', 'var(--series-2)'];
const whole = (v) => String(Math.round(v));

const sumOver = (name, seconds) => (samples, i) => {
  let sum = 0;
  for (let k = Math.max(0, i - seconds + 1); k <= i; k++) sum += samples[k][name];
  return sum;
};
const field = (name, scale = 1) => (samples, i) => (samples[i][name] === null ? null : samples[i][name] * scale);

const CHARTS = [
  { title: 'Network health', unit: '%', max: 100, series: [{ name: 'Health', value: field('health') }] },
  { title: 'Working and failed sensors', integer: true, series: [{ name: 'Working', value: field('working') }, { name: 'Failed', value: field('failed') }] },
  { title: 'Readings per 10 s', integer: true, series: [{ name: 'Sent', value: sumOver('sentNow', 10) }, { name: 'Lost', value: sumOver('lostNow', 10) }] },
  { title: 'Average battery', unit: '%', max: 100, series: [{ name: 'Battery', value: field('battery') }] },
  { title: 'Network latency', unit: ' ms', series: [{ name: 'Latency', value: field('latency') }] },
  { title: 'Route changes per 10 s', integer: true, bars: 10, series: [{ name: 'Changes', value: sumOver('changesNow', 10) }] },
];

const TABLE = [
  ['Time', (s) => clock(s.time)],
  ['Health %', (s) => whole(s.health)],
  ['Working', (s) => s.working],
  ['Failed', (s) => s.failed],
  ['Sent', (s) => s.sentNow],
  ['Lost', (s) => s.lostNow],
  ['Battery %', (s) => (s.battery === null ? '' : s.battery.toFixed(1))],
  ['Latency ms', (s) => (s.latency === null ? '' : whole(s.latency))],
  ['Route changes', (s) => s.changesNow],
];

/** Six small charts that share one time axis and one crosshair. */
export class ChartsPanel {
  constructor(app) {
    this.app = app;
    this.hover = null; // sample index under the pointer
    this.asTable = false;
    this.toggle = h('button', { class: 'quiet', onclick: () => this.#switchView() }, 'Show as table');
    this.charts = CHARTS.map((spec) => this.#build(spec));
    this.grid = h('div', { class: 'charts' }, this.charts.map((c) => c.element));
    this.table = h('div', { class: 'chart-table', hidden: true });
    this.element = h('div', { class: 'charts-panel' }, h('div', { class: 'dock-tools' }, h('span', { class: 'muted' }, 'Last 5 minutes, simulated data'), this.toggle), this.grid, this.table);
  }

  #switchView() {
    this.asTable = !this.asTable;
    this.grid.hidden = this.asTable;
    this.table.hidden = !this.asTable;
    this.toggle.textContent = this.asTable ? 'Show as charts' : 'Show as table';
    this.update();
  }

  #build(spec) {
    const plot = h('div', { class: 'plot' });
    const values = spec.series.map((s, i) => {
      const value = h('b', {}, '–');
      const key = spec.series.length > 1 ? h('i', { class: 'key', style: `background:${SERIES[i]}` }) : null;
      return { value, element: h('span', { class: 'chart-value' }, key, spec.series.length > 1 ? s.name : null, value) };
    });
    const time = h('span', { class: 'chart-time muted' });
    plot.addEventListener('pointermove', (event) => {
      const box = plot.getBoundingClientRect();
      this.hover = Math.min(1, Math.max(0, (event.clientX - box.left - 30) / (box.width - 36)));
      this.update();
    });
    plot.addEventListener('pointerleave', () => {
      this.hover = null;
      this.update();
    });
    const element = h('figure', { class: 'chart' }, h('figcaption', {}, h('span', { class: 'chart-title' }, spec.title), h('div', { class: 'chart-values' }, values.map((v) => v.element), time)), plot);
    return { spec, plot, values, time, element };
  }

  update() {
    const samples = this.app.metrics.samples;
    if (this.asTable) {
      const rows = samples.slice(-120).reverse();
      renderWhen(this.table, `${rows[0]?.time}`, () =>
        h('table', {}, h('thead', {}, h('tr', {}, TABLE.map(([name]) => h('th', {}, name)))), h('tbody', {}, rows.map((s) => h('tr', {}, TABLE.map(([, cell]) => h('td', {}, String(cell(s)))))))),
      );
      return;
    }
    const start = Math.max(0, samples.length - WINDOW);
    for (const chart of this.charts) this.#draw(chart, samples, start);
  }

  #draw({ spec, plot, values, time, element }, samples, start) {
    const width = plot.clientWidth;
    const height = plot.clientHeight;
    if (!width || !height) return;
    if (samples.length < 2) {
      renderWhen(plot, 'empty', () => h('p', { class: 'muted empty' }, 'Start the simulation to collect data.'));
      values.forEach(({ value }) => setText(value, '–'));
      return;
    }
    const left = 30;
    const right = width - 6;
    const bottom = height - 14;
    const top = 6;
    const count = samples.length - start;
    const span = Math.max(30, count - 1); // the axis fills up from the left at first
    const x = (i) => left + ((i - start) / span) * (right - left);
    const columns = spec.series.map((s) => Array.from({ length: count }, (_, k) => s.value(samples, start + k)));
    const max = spec.max ?? niceMax(Math.max(1, ...columns.flat().filter((v) => v !== null)));
    const y = (v) => bottom - (v / max) * (bottom - top);

    const hovered = this.hover === null ? samples.length - 1 : Math.min(samples.length - 1, start + Math.round(this.hover * span));
    const showing = (v) => (v === null ? '–' : `${spec.integer || v >= 10 ? whole(v) : v.toFixed(1)}${spec.unit ?? ''}`);
    values.forEach(({ value }, i) => setText(value, showing(columns[i][hovered - start])));
    setText(time, this.hover === null ? '' : clock(samples[hovered].time));

    let svg = [0, max / 2, max].map((v) => `<line x1="${left}" x2="${right}" y1="${y(v)}" y2="${y(v)}" class="grid"/>`).join('');
    svg += [0, max].map((v) => `<text x="${left - 5}" y="${y(v) + (v ? 7 : 1)}" text-anchor="end">${whole(v)}</text>`).join('');
    svg += `<text x="${left}" y="${height - 2}">${clock(samples[start].time)}</text>`;
    if (count > 60) svg += `<text x="${right}" y="${height - 2}" text-anchor="end">${clock(samples.at(-1).time)}</text>`;
    if (spec.bars) svg += this.#bars(spec, columns[0], samples, start, x, y, bottom);
    else {
      columns.forEach((column, i) => {
        const points = column.map((v, k) => (v === null ? null : `${x(start + k).toFixed(1)} ${y(v).toFixed(1)}`));
        const drawn = points.filter(Boolean);
        if (!drawn.length) return;
        if (columns.length === 1) {
          const first = points.findIndex(Boolean);
          svg += `<path d="M${x(start + first)} ${bottom}L${drawn.join('L')}L${x(samples.length - 1)} ${bottom}Z" fill="${SERIES[i]}" opacity="0.1"/>`;
        }
        svg += `<path d="M${drawn.join('L')}" stroke="${SERIES[i]}" class="line"/>`;
        const v = column[hovered - start];
        if (v !== null) svg += `<circle cx="${x(hovered)}" cy="${y(v)}" r="4" fill="${SERIES[i]}" class="dot"/>`;
      });
    }
    if (this.hover !== null) svg += `<line x1="${x(hovered)}" x2="${x(hovered)}" y1="${top}" y2="${bottom}" class="cross"/>`;
    delete plot.dataset.key;
    plot.innerHTML = `<svg width="${width}" height="${height}" role="img" aria-label="${spec.title}">${svg}</svg>`;
    element.dataset.ready = 'true';
  }

  #bars(spec, column, samples, start, x, y, bottom) {
    const slot = Math.max(3, x(start + spec.bars) - x(start));
    let svg = '';
    // Buckets are tied to the clock, so bars do not shift as time passes.
    for (let i = start; i < samples.length; i++) {
      const last = i === samples.length - 1;
      if (Math.floor(samples[i].time) % spec.bars && !last) continue;
      let value = column[i - start];
      if (last) {
        const partial = Math.floor(samples[i].time) % spec.bars || spec.bars;
        value = 0;
        for (let k = Math.max(0, i - partial + 1); k <= i; k++) value += samples[k].changesNow;
      }
      if (!value) continue;
      const w = Math.min(24, slot - 2);
      const h0 = Math.max(2, bottom - y(value));
      const r = Math.min(4, w / 2, h0);
      const x0 = Math.max(x(start), x(i) - w);
      svg += `<path fill="${SERIES[0]}" d="M${x0} ${bottom}v${-(h0 - r)}q0 ${-r} ${r} ${-r}h${w - 2 * r}q${r} 0 ${r} ${r}v${h0 - r}z"/>`;
    }
    return svg;
  }
}

function niceMax(value) {
  const base = 10 ** Math.floor(Math.log10(value));
  return [1, 2, 4, 5, 10].map((m) => m * base).find((m) => m >= value);
}
