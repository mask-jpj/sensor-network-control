import { STATUS } from '../core/config.js';
import { route as routeText } from '../controller/explain.js';
import { clock, h, renderWhen, setText, STATUS_LOOK, withIds } from './dom.js';

/**
 * One line above the map. A network partition comes first, then the latest
 * reroute, then the hint for the current tool. Nothing covers the map.
 */
export class MessageStrip {
  constructor(app, map, dock) {
    this.app = app;
    this.map = map;
    this.dock = dock;
    this.hint = '';
    this.element = h('div', { class: 'message', role: 'status' });
    app.on('decision', (decision) => this.#onDecision(decision));
    app.on('rebuilt', () => (this.decision = null));
  }

  setHint(text, active) {
    this.hint = text;
    this.hintActive = active;
    this.update();
  }

  #onDecision(d) {
    if (d.type === 'commission' || d.type === 'optimise' || !d.changes.length || (d.type === 'operator' && this.app.status !== 'running')) return;
    this.decision = d;
    this.until = performance.now() + 9000;
  }

  update() {
    const groups = this.map.replay ? [] : this.app.controller.partitions();
    if (this.decision && performance.now() > this.until) this.decision = null;
    const kind = this.hintActive ? 'tool' : groups.length ? 'critical' : this.decision && !this.map.replay ? 'route' : 'hint';
    this.element.dataset.kind = kind;
    const key = { tool: this.hint, critical: groups, route: `route ${this.decision?.id}`, hint: this.hint }[kind];
    renderWhen(this.element, [kind, key], () => ({ critical: () => this.#partition(groups), route: () => this.#reroute(this.decision) })[kind]?.() ?? h('p', {}, this.hint));
  }

  #partition(groups) {
    const ids = groups.flat();
    const [largest] = [...groups].sort((a, b) => b.length - a.length);
    const spot = this.app.suggestTower(largest);
    const who = ids.length > 3 ? `${ids.length} sensors have` : ids.length === 1 ? `${ids[0]} has` : `${ids.join(' and ')} have`;
    return [
      h('p', {}, h('b', {}, 'Network partition. '), withIds(`${who} no path to the station and no alternative route.${spot ? '' : ' One tower cannot bridge the gap.'}`)),
      spot ? h('button', { title: `Best spot found: ${spot.x}, ${spot.y}`, onclick: () => this.app.addDevice('tower', spot.x, spot.y) }, 'Place a tower') : null,
    ];
  }

  #reroute(d) {
    const [first] = d.changes;
    const more = d.changes.length - 1;
    return [
      h('p', {}, h('b', {}, withIds(first.from ? `${first.id} rerouted: ` : `${first.id} has a route: `)), withIds(routeText(first.to)), more ? ` (and ${more} more)` : ''),
      h('button', { class: 'quiet', onclick: () => {
        this.dock.chosen = d;
        this.dock.open('controller');
      } }, 'Why?'),
    ];
  }
}

/** Details of the device under the pointer. */
export class Tooltip {
  constructor(app, map) {
    this.element = h('div', { class: 'tooltip', hidden: true });
    map.on('hover', (hover) => {
      this.element.hidden = !hover;
      if (!hover) return;
      const { node, x, y } = hover;
      const live = app.controller.records.get(node.id);
      this.element.replaceChildren(
        h('b', {}, node.kind === 'station' ? 'Central Management Station' : node.id),
        h('span', {}, STATUS_LOOK[node.status].label),
        h('span', {}, `Position ${Math.round(node.x)}, ${Math.round(node.y)}`),
        node.kind === 'sensor' ? h('span', {}, `Battery ${Math.round(node.battery)}%`) : null,
        ...(live?.route && !map.replay ? [h('span', {}, `Next hop ${live.route.path[1]}`)] : []));
      const right = x > map.width - 190;
      const low = y > map.height - 120;
      this.element.style.transform = `translate(${right ? x - 14 : x + 14}px, ${low ? y - 10 : y + 10}px) translate(${right ? '-100%' : '0'}, ${low ? '-100%' : '0'})`;
    });
  }
}

/** Scrubs through recorded frames. Dragging it pauses the simulation. */
export class Timeline {
  constructor(app, map) {
    this.app = app;
    this.map = map;
    this.marks = h('canvas', { class: 'marks', 'aria-hidden': 'true' });
    this.input = h('input', { type: 'range', min: '0', max: '0', value: '0', step: '1', 'aria-label': 'Replay position' });
    this.label = h('span', { class: 'timeline-label' }, 'Live');
    this.play = h('button', { class: 'quiet', onclick: () => this.#togglePlay() }, 'Replay last 30 s');
    this.live = h('button', { class: 'quiet', hidden: true, onclick: () => this.goLive() }, 'Back to live');
    this.input.addEventListener('input', () => {
      this.playing = false;
      this.#show(Number(this.input.value));
    });
    this.element = h('div', { class: 'timeline' }, this.label, h('div', { class: 'track' }, this.marks, this.input), this.play, this.live);
    app.on('rebuilt', () => this.goLive());
  }

  #show(index) {
    this.app.pause();
    this.index = index;
    this.map.replay = this.app.recorder.at(index);
    this.input.value = index;
    this.update();
  }

  #togglePlay() {
    const { frames } = this.app.recorder;
    if (!frames.length) return;
    if (this.playing) this.playing = false;
    else {
      const from = this.map.replay && this.index < frames.length - 1 ? this.index : Math.max(0, frames.length - 31);
      this.playing = true;
      this.lastFrame = performance.now();
      this.#show(from);
    }
    this.update();
  }

  goLive() {
    this.playing = false;
    this.map.replay = null;
    this.update();
  }

  /** Replays four recorded seconds per real second. */
  tick(now) {
    if (!this.playing || now - this.lastFrame < 250) return;
    this.lastFrame = now;
    if (this.index >= this.app.recorder.frames.length - 1) this.playing = false;
    else this.#show(this.index + 1);
    this.update();
  }

  update() {
    const { frames } = this.app.recorder;
    const last = Math.max(0, frames.length - 1);
    this.input.max = last;
    this.input.disabled = !frames.length;
    if (!this.map.replay) this.input.value = last;
    this.live.hidden = !this.map.replay;
    this.play.disabled = !frames.length;
    setText(this.play, this.playing ? 'Stop replay' : this.map.replay ? 'Play from here' : 'Replay last 30 s');
    if (this.map.replay) {
      const { time, nodes } = this.map.replay;
      const down = nodes.filter((n) => n.status === STATUS.DEAD || n.status === STATUS.DISCONNECTED).map((n) => n.id);
      setText(this.label, `Replaying ${clock(time)}${down.length ? `, ${down.length} down` : ''}`);
    } else setText(this.label, `Live ${clock(this.app.time)}`);
    this.element.classList.toggle('replaying', Boolean(this.map.replay));
    this.#drawMarks(frames);
  }

  /** Red marks: devices lost. Magenta marks: routes changed. */
  #drawMarks(frames) {
    const { marks } = this;
    const width = marks.clientWidth;
    if (!width || frames.length < 2) {
      marks.width = marks.width;
      return;
    }
    marks.width = width * devicePixelRatio;
    marks.height = marks.clientHeight * devicePixelRatio;
    const ctx = marks.getContext('2d');
    ctx.scale(devicePixelRatio, devicePixelRatio);
    const [start, end] = [frames[0].time, frames.at(-1).time];
    const at = (time) => 8 + ((time - start) / (end - start)) * (width - 16);
    for (const { time, type } of this.app.controller.decisions) {
      if (type === 'commission' || time < start) continue;
      ctx.fillStyle = type === 'timeout' ? STATUS_LOOK[STATUS.DEAD].color : '#ff74ba';
      ctx.fillRect(at(time) - 1, type === 'timeout' ? 0 : 4, 2, type === 'timeout' ? 18 : 10);
    }
  }
}
