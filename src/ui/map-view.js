import { NODE_KINDS, STATION_ID, STATUS, WORLD } from '../core/config.js';
import { Emitter } from '../core/emitter.js';
import { radioRange } from '../simulation/radio.js';
import { COVERAGE_COLS, COVERAGE_ROWS } from '../simulation/coverage.js';
import { STATUS_LOOK } from './dom.js';
import { paintTerrainCanvas, traceLevel } from './terrain-painter.js';

const COLORS = {
  healthy: '#3ccf7a',
  weak: '#fbb315',
  failed: '#ee5457',
  unavailable: '#76879c',
  route: '#ff74ba',
  data: '#f4f8fc',
  heartbeat: '#7fc0ff',
  ink: '#0b1523',
  text: '#e4ebf3',
  muted: '#93a5ba',
};
const FAILED_VISIBLE = 20; // seconds a lost link stays red before it turns grey
const HIGHLIGHT_MS = 9000;
const FONT = 'Bahnschrift, "DIN Alternate", "Segoe UI", sans-serif';

/**
 * The deployment map. Positions, states, links and routes are what the
 * controller believes. Packets, pulses and fault badges come from the simulation.
 *
 * Emits 'select' (id or null) and 'hover' ({ node, x, y } or null).
 */
export class MapView extends Emitter {
  constructor(canvas, app) {
    super();
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.app = app;
    this.mode = { tool: 'select' };
    this.brush = 90;
    this.layers = { coverage: true, links: true, packets: true, coordinates: false };
    this.selected = null;
    this.replay = null; // a recorded frame, or null when live
    this.highlights = [];
    this.effects = [];
    this.view = { scale: 1, x: 0, y: 0, fitted: true };
    this.pointer = null;
    this.reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
    new ResizeObserver(() => this.#resize()).observe(canvas);
    this.#resize();
    this.#listen();
    app.on('decision', (decision) => this.#highlight(decision));
    app.on('packet', (packet) => this.#showLoss(packet));
    app.on('rebuilt', () => {
      this.highlights = [];
      this.effects = [];
      if (!app.world.nodes.has(this.selected)) this.select(null);
    });
  }

  // ---- View ------------------------------------------------------------------

  #resize() {
    const { clientWidth: w, clientHeight: h } = this.canvas;
    if (!w || !h) return;
    this.ratio = Math.min(2, window.devicePixelRatio || 1);
    this.width = w;
    this.height = h;
    this.canvas.width = Math.round(w * this.ratio);
    this.canvas.height = Math.round(h * this.ratio);
    if (this.view.fitted) this.fit();
  }

  fit() {
    const pad = { left: 34, right: 14, top: 14, bottom: 24 };
    const scale = Math.min((this.width - pad.left - pad.right) / WORLD.width, (this.height - pad.top - pad.bottom) / WORLD.height);
    this.view = {
      scale,
      x: pad.left + (this.width - pad.left - pad.right - WORLD.width * scale) / 2,
      y: pad.top + (this.height - pad.top - pad.bottom - WORLD.height * scale) / 2,
      fitted: true,
    };
  }

  zoom(factor, cx = this.width / 2, cy = this.height / 2) {
    const { view } = this;
    const scale = Math.min(4, Math.max(0.15, view.scale * factor));
    const k = scale / view.scale;
    this.view = { scale, x: cx - (cx - view.x) * k, y: cy - (cy - view.y) * k, fitted: false };
  }

  toScreen = ({ x, y }) => ({ x: x * this.view.scale + this.view.x, y: y * this.view.scale + this.view.y });
  toWorld = ({ x, y }) => ({ x: (x - this.view.x) / this.view.scale, y: (y - this.view.y) / this.view.scale });

  select(id) {
    this.selected = id;
    this.emit('select', id);
  }

  setMode(mode) {
    this.mode = mode;
    this.canvas.dataset.tool = mode.tool;
  }

  // ---- Pointer ---------------------------------------------------------------

  #listen() {
    const { canvas } = this;
    const at = (event) => {
      const box = canvas.getBoundingClientRect();
      return { x: event.clientX - box.left, y: event.clientY - box.top };
    };
    let action = null;

    canvas.addEventListener('pointerdown', (event) => {
      if (event.button > 0) return;
      canvas.setPointerCapture(event.pointerId);
      const point = at(event);
      const hit = this.#nodeAt(point);
      if (this.mode.tool === 'paint' && !this.replay) {
        action = { type: 'paint', last: 0 };
        this.#paint(action, point);
      } else if (this.mode.tool === 'add' && !this.replay) {
        const { x, y } = this.toWorld(point);
        if (x >= 0 && y >= 0 && x <= WORLD.width && y <= WORLD.height) this.select(this.app.addDevice(this.mode.kind, x, y));
      } else if (hit) {
        this.select(hit.id);
        action = { type: 'drag', id: hit.id, start: point, moved: false, last: 0 };
      } else action = { type: 'pan', start: point, origin: { ...this.view }, moved: false };
    });

    canvas.addEventListener('pointermove', (event) => {
      const point = at(event);
      this.pointer = point;
      if (action?.type === 'paint') this.#paint(action, point);
      else if (action) {
        action.moved ||= Math.hypot(point.x - action.start.x, point.y - action.start.y) > 4;
        if (action.moved && action.type === 'pan') {
          this.view = { ...action.origin, x: action.origin.x + point.x - action.start.x, y: action.origin.y + point.y - action.start.y, fitted: false };
        } else if (action.moved && !this.replay && performance.now() - action.last > 60) {
          action.last = performance.now();
          const { x, y } = this.toWorld(point);
          this.app.moveDevice(action.id, x, y, { preview: true });
        }
      }
      const hover = action ? null : this.#nodeAt(point);
      canvas.style.cursor = hover && this.mode.tool === 'select' ? 'pointer' : '';
      this.emit('hover', hover && { node: hover, ...point });
    });

    const finish = (event) => {
      if (action?.type === 'paint') {
        action.last = 0;
        this.#paint(action, at(event));
        this.app.finishPainting(this.mode.type);
      }
      else if (action?.type === 'drag' && action.moved && !this.replay) {
        const { x, y } = this.toWorld(at(event));
        this.app.moveDevice(action.id, x, y);
      } else if (action?.type === 'pan' && !action.moved) this.select(null);
      action = null;
    };
    canvas.addEventListener('pointerup', finish);
    canvas.addEventListener('pointercancel', finish);
    canvas.addEventListener('pointerleave', () => {
      this.pointer = null;
      this.emit('hover', null);
    });
    canvas.addEventListener('wheel', (event) => {
      event.preventDefault();
      const { x, y } = at(event);
      this.zoom(Math.exp(-event.deltaY * 0.0014), x, y);
    }, { passive: false });
  }

  #paint(action, point) {
    if (performance.now() - action.last < 70) return;
    action.last = performance.now();
    const to = this.toWorld(point);
    const from = action.from ?? to;
    action.from = to;
    // Fill in along the stroke, so that fast movements leave no gaps.
    const steps = Math.max(1, Math.ceil(Math.hypot(to.x - from.x, to.y - from.y) / (this.brush * 0.6)));
    const spots = Array.from({ length: steps }, (_, i) => ({ x: from.x + ((to.x - from.x) * (i + 1)) / steps, y: from.y + ((to.y - from.y) * (i + 1)) / steps }));
    this.app.paintTerrain(spots, this.brush, this.mode.type);
  }

  #nodeAt(point) {
    let best = null;
    for (const node of this.#scene().nodes) {
      const spot = this.toScreen(node);
      const distance = Math.hypot(spot.x - point.x, spot.y - point.y);
      if (distance < 20 && (!best || distance < best.distance)) best = { node, distance };
    }
    return best?.node ?? null;
  }

  // ---- Temporary highlights --------------------------------------------------

  #highlight({ type, changes }) {
    if (type === 'commission' || type === 'optimise' || (type === 'operator' && changes.length > 8)) return;
    const until = performance.now() + HIGHLIGHT_MS;
    this.highlights = this.highlights.filter((h) => !changes.some((c) => c.id === h.id));
    for (const { id, from, to } of changes) this.highlights.push({ id, from, to, until });
  }

  #showLoss({ result, at, towards }) {
    if (result !== 'lost' || !towards || document.hidden) return;
    this.effects.push({ at, towards, start: performance.now() });
    if (this.effects.length > 40) this.effects.shift();
  }

  // ---- Drawing ---------------------------------------------------------------

  /** What to draw: the live state, or a recorded frame. */
  #scene() {
    if (this.replay) return this.replay;
    const { controller } = this.app;
    return {
      time: this.app.time,
      nodes: [...controller.records.values()],
      links: [...controller.links.values()],
      failedLinks: [...controller.failedLinks.values()],
      routes: [...controller.records.values()].filter((r) => r.route).map((r) => r.route.path),
    };
  }

  draw() {
    const { ctx } = this;
    if (!this.width) return;
    const now = performance.now();
    const scene = this.#scene();
    this.spots = new Map(scene.nodes.map((n) => [n.id, this.toScreen(n)]));
    ctx.setTransform(this.ratio, 0, 0, this.ratio, 0, 0);
    ctx.fillStyle = COLORS.ink;
    ctx.fillRect(0, 0, this.width, this.height);
    this.#drawGround();
    if (this.layers.coverage && !this.replay) this.#drawCoverage();
    this.#drawFrame();
    if (this.selected) this.#drawRange();
    this.#drawLinks(scene);
    this.#drawHighlights(scene, now);
    if (this.layers.packets && !this.replay) this.#drawPackets(now);
    this.#drawNodes(scene);
    this.#drawBrush();
  }

  #drawGround() {
    const { terrain } = this.app;
    if (this.terrainVersion !== terrain.version) {
      this.terrainVersion = terrain.version;
      this.terrainCanvas = paintTerrainCanvas(terrain);
    }
    const { scale, x, y } = this.view;
    this.ctx.drawImage(this.terrainCanvas, x, y, WORLD.width * scale, WORLD.height * scale);
  }

  /** Areas without coverage are hatched. The dashed line is the edge of coverage. */
  #drawCoverage() {
    const { ctx, app, view } = this;
    const { margins, version } = app.coverage;
    if (this.coverageVersion !== version) {
      this.coverageVersion = version;
      const cell = 40;
      const canvas = document.createElement('canvas');
      canvas.width = WORLD.width / 2;
      canvas.height = WORLD.height / 2;
      const layer = canvas.getContext('2d');
      layer.scale(0.5, 0.5);
      layer.beginPath();
      margins.forEach((margin, i) => {
        if (margin <= 0) layer.rect((i % COVERAGE_COLS) * cell, Math.floor(i / COVERAGE_COLS) * cell, cell, cell);
      });
      layer.save();
      layer.clip();
      layer.fillStyle = 'rgba(6, 11, 20, 0.5)';
      layer.fillRect(0, 0, WORLD.width, WORLD.height);
      layer.strokeStyle = 'rgba(238, 84, 87, 0.42)';
      layer.lineWidth = 3;
      layer.beginPath();
      for (let d = -WORLD.height; d < WORLD.width; d += 26) {
        layer.moveTo(d, WORLD.height);
        layer.lineTo(d + WORLD.height, 0);
      }
      layer.stroke();
      layer.restore();
      const clamped = margins.map((m) => Math.max(-3, Math.min(3, m)));
      layer.beginPath();
      traceLevel(layer, clamped, COVERAGE_COLS, COVERAGE_ROWS, cell, 0);
      layer.setLineDash([14, 10]);
      layer.strokeStyle = 'rgba(238, 130, 130, 0.6)';
      layer.stroke();
      this.coverageCanvas = canvas;
    }
    ctx.drawImage(this.coverageCanvas, view.x, view.y, WORLD.width * view.scale, WORLD.height * view.scale);
  }

  /** Survey grid with coordinates in metres along the edges. */
  #drawFrame() {
    const { ctx, view } = this;
    const [x0, y0] = [view.x, view.y];
    const [x1, y1] = [x0 + WORLD.width * view.scale, y0 + WORLD.height * view.scale];
    const step = view.scale > 1.1 ? 100 : view.scale > 0.24 ? 250 : 500;
    ctx.lineWidth = 1;
    ctx.strokeStyle = 'rgba(170, 200, 230, 0.09)';
    ctx.fillStyle = COLORS.muted;
    ctx.font = `11px ${FONT}`;
    ctx.beginPath();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    for (let x = 0; x <= WORLD.width; x += step) {
      const sx = Math.round(x0 + x * view.scale) + 0.5;
      ctx.moveTo(sx, y0);
      ctx.lineTo(sx, y1);
      ctx.fillText(x, sx, Math.min(this.height - 14, y1 + 6));
    }
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    for (let y = 0; y <= WORLD.height; y += step) {
      const sy = Math.round(y0 + y * view.scale) + 0.5;
      ctx.moveTo(x0, sy);
      ctx.lineTo(x1, sy);
      ctx.fillText(y, Math.max(30, x0 - 6), sy);
    }
    ctx.stroke();
    ctx.strokeStyle = 'rgba(170, 200, 230, 0.35)';
    ctx.strokeRect(x0, y0, x1 - x0, y1 - y0);
  }

  #drawRange() {
    const node = this.app.world.nodes.get(this.selected);
    const spot = this.spots.get(this.selected);
    if (!node || !spot) return;
    const { ctx } = this;
    ctx.beginPath();
    ctx.arc(spot.x, spot.y, radioRange(node, this.app.config) * this.view.scale, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(127, 192, 255, 0.06)';
    ctx.fill();
    ctx.setLineDash([5, 5]);
    ctx.strokeStyle = 'rgba(127, 192, 255, 0.5)';
    ctx.lineWidth = 1.2;
    ctx.stroke();
    ctx.setLineDash([]);
  }

  #drawLinks({ links, failedLinks, routes, time }) {
    const { ctx } = this;
    const flows = new Map(); // directed pairs that carry data
    for (const path of routes) for (let i = 0; i < path.length - 1; i++) flows.set(`${path[i]}>${path[i + 1]}`, [path[i], path[i + 1]]);
    const used = (l) => flows.has(`${l.a}>${l.b}`) || flows.has(`${l.b}>${l.a}`);

    if (this.layers.links) {
      for (const link of failedLinks) {
        const recent = link.alarming && time - link.since < FAILED_VISIBLE;
        this.#line(link.a, link.b, { color: recent ? COLORS.failed : COLORS.unavailable, width: recent ? 1.8 : 1, alpha: recent ? 0.9 : 0.3, dash: [5, 5] });
      }
      for (const link of links) {
        if (!used(link)) this.#line(link.a, link.b, { color: COLORS[link.state], width: 1, alpha: 0.36, dash: link.backhaul ? [2, 4] : [] });
      }
    }
    for (const link of links) if (used(link)) this.#line(link.a, link.b, { color: COLORS[link.state], width: 2.4, alpha: 0.95, dash: link.backhaul ? [8, 4] : [] });

    const states = new Map(links.map((l) => [l.key, l.state]));
    for (const [from, to] of flows.values()) {
      const [p, q] = [this.spots.get(from), this.spots.get(to)];
      const state = states.get(from < to ? `${from}|${to}` : `${to}|${from}`);
      if (!p || !q || !state) continue;
      this.#arrow(p, q, COLORS[state]);
    }
    ctx.globalAlpha = 1;
  }

  #line(a, b, { color, width, alpha = 1, dash = [], offset = 0 }) {
    const { ctx } = this;
    const [p, q] = [this.spots.get(a), this.spots.get(b)];
    if (!p || !q) return;
    ctx.globalAlpha = alpha;
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.setLineDash(dash);
    ctx.lineDashOffset = offset;
    ctx.beginPath();
    ctx.moveTo(p.x, p.y);
    ctx.lineTo(q.x, q.y);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.globalAlpha = 1;
  }

  #arrow(p, q, color) {
    const { ctx } = this;
    if (Math.hypot(q.x - p.x, q.y - p.y) < 44) return;
    ctx.save();
    ctx.translate(p.x + (q.x - p.x) * 0.55, p.y + (q.y - p.y) * 0.55);
    ctx.rotate(Math.atan2(q.y - p.y, q.x - p.x));
    ctx.fillStyle = color;
    ctx.strokeStyle = COLORS.ink;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(6, 0);
    ctx.lineTo(-4, -4.5);
    ctx.lineTo(-4, 4.5);
    ctx.closePath();
    ctx.stroke();
    ctx.fill();
    ctx.restore();
  }

  #drawHighlights(scene, now) {
    const offset = this.reducedMotion.matches ? 0 : -(now / 28) % 1000;
    const path = (ids, style) => {
      for (let i = 0; i < ids.length - 1; i++) this.#line(ids[i], ids[i + 1], style);
    };
    this.highlights = this.highlights.filter((h) => h.until > now);
    if (!this.replay) {
      // Shared links are drawn once. When many routes change, only the changed parts are shown.
      const few = this.highlights.length <= 3;
      const [before, after] = [new Map(), new Map()];
      const collect = (target, ids, other, until) => {
        for (let i = 0; ids && i < ids.length - 1; i++) {
          const at = other?.indexOf(ids[i]) ?? -1;
          if (few || at < 0 || other[at + 1] !== ids[i + 1]) target.set(`${ids[i]}>${ids[i + 1]}`, { pair: [ids[i], ids[i + 1]], until });
        }
      };
      for (const { from, to, until } of this.highlights) {
        collect(before, from, to, until);
        collect(after, to, from, until);
      }
      for (const { pair, until } of before.values()) path(pair, { color: '#ffb1b3', width: 2.4, alpha: Math.min(0.75, (until - now) / 2500), dash: [3, 6] });
      for (const { pair, until } of after.values()) {
        const alpha = Math.min(1, (until - now) / 1500);
        path(pair, { color: COLORS.route, width: 10, alpha: alpha * 0.24 });
        path(pair, { color: COLORS.route, width: 3.6, alpha, dash: [14, 7], offset });
      }
    }
    const own = this.selected && scene.routes.find((r) => r[0] === this.selected);
    if (own) {
      path(own, { color: COLORS.route, width: 8, alpha: 0.2 });
      path(own, { color: COLORS.route, width: 3, dash: [14, 7], offset });
    }
  }

  #drawPackets(now) {
    const { ctx } = this;
    for (const packet of this.app.transport.packets) {
      const [p, q] = [this.spots.get(packet.path[packet.hop]), this.spots.get(packet.path[packet.hop + 1])];
      if (!p || !q) continue;
      const at = (t) => ({ x: p.x + (q.x - p.x) * t, y: p.y + (q.y - p.y) * t });
      const t = Math.min(1, packet.progress);
      const head = at(t);
      if (packet.kind === 'command') {
        ctx.fillStyle = COLORS.route;
        ctx.save();
        ctx.translate(head.x, head.y);
        ctx.rotate(Math.PI / 4);
        ctx.fillRect(-4, -4, 8, 8);
        ctx.restore();
        continue;
      }
      const data = packet.kind === 'data';
      const tail = at(Math.max(0, t - (data ? 0.16 : 0.1)));
      const color = data ? COLORS.data : COLORS.heartbeat;
      ctx.globalAlpha = data ? 0.55 : 0.3;
      ctx.strokeStyle = color;
      ctx.lineWidth = data ? 3 : 2;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(tail.x, tail.y);
      ctx.lineTo(head.x, head.y);
      ctx.stroke();
      ctx.lineCap = 'butt';
      ctx.globalAlpha = data ? 1 : 0.8;
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(head.x, head.y, data ? 3.6 : 2.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.globalAlpha = 1;
    }
    this.effects = this.effects.filter((e) => now - e.start < 900);
    for (const { at, towards, start } of this.effects) {
      const [p, q] = [this.spots.get(at), this.spots.get(towards)];
      if (!p || !q) continue;
      const [x, y] = [p.x + (q.x - p.x) * 0.55, p.y + (q.y - p.y) * 0.55];
      const size = 5 + ((now - start) / 900) * 4;
      ctx.globalAlpha = 1 - (now - start) / 900;
      ctx.strokeStyle = COLORS.failed;
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      ctx.moveTo(x - size, y - size);
      ctx.lineTo(x + size, y + size);
      ctx.moveTo(x + size, y - size);
      ctx.lineTo(x - size, y + size);
      ctx.stroke();
      ctx.globalAlpha = 1;
    }
  }

  #drawNodes({ nodes }) {
    const { ctx, app } = this;
    const selectedRecord = this.replay ? null : app.controller.records.get(this.selected);
    for (const node of nodes) {
      const { x, y } = this.spots.get(node.id);
      const truth = this.replay ? null : app.world.nodes.get(node.id);
      if (truth) this.#drawPulse(truth, x, y);
      if (node.id === this.selected) {
        ctx.beginPath();
        ctx.arc(x, y, node.kind === 'station' ? 27 : 16, 0, Math.PI * 2);
        ctx.strokeStyle = COLORS.route;
        ctx.lineWidth = 2;
        ctx.stroke();
      } else if (selectedRecord?.neighbours.has(node.id)) {
        ctx.beginPath();
        ctx.arc(x, y, 13, 0, Math.PI * 2);
        ctx.strokeStyle = 'rgba(127, 192, 255, 0.7)';
        ctx.lineWidth = 1.2;
        ctx.stroke();
      }
      if (node.kind === 'station') this.#drawStation(x, y);
      else if (node.kind === 'sensor') this.#drawStatusDisc(x, y, 9, node.status);
      else this.#drawRelay(node, x, y);
      if (truth && app.hasFault(node.id)) this.#drawFault(x + 10, y - 10);
    }
    this.#drawLabels(nodes);
  }

  /**
   * Labels go on top of all devices. Where they would overlap, the selected
   * device and devices with problems come first. Zooming in shows the rest.
   */
  #drawLabels(nodes) {
    const urgency = (node) => (node.id === this.selected ? 0 : node.kind !== 'sensor' ? 1 : node.status !== STATUS.ACTIVE ? 2 : 3);
    const taken = [];
    for (const node of [...nodes].sort((a, b) => urgency(a) - urgency(b))) {
      const { x, y } = this.spots.get(node.id);
      const top = y + (node.kind === 'station' ? 26 : 14);
      const half = node.kind === 'station' ? 44 : 18;
      if (taken.some((t) => Math.abs(t.x - x) < t.half + half - 3 && Math.abs(t.top - top) < 12)) continue;
      taken.push({ x, top, half });
      this.#drawLabel(node, x, top);
    }
  }

  #drawPulse(truth, x, y) {
    const age = (this.app.time - truth.lastPulse) / 0.7;
    if (age < 0 || age > 1 || !this.layers.packets || this.reducedMotion.matches) return;
    const { ctx } = this;
    ctx.globalAlpha = (1 - age) * 0.8;
    ctx.strokeStyle = truth.pulseLost ? COLORS.failed : COLORS.heartbeat;
    ctx.setLineDash(truth.pulseLost ? [3, 3] : []);
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.arc(x, y, 9 + age * 13, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.globalAlpha = 1;
  }

  /** Same shapes as the status icons in the panels. */
  #drawStatusDisc(x, y, r, status) {
    const { ctx } = this;
    const { color } = STATUS_LOOK[status];
    ctx.beginPath();
    ctx.arc(x, y, r + 2, 0, Math.PI * 2);
    ctx.fillStyle = COLORS.ink;
    ctx.fill();
    ctx.beginPath();
    ctx.arc(x, y, r - 1, 0, Math.PI * 2);
    ctx.strokeStyle = ctx.fillStyle = color;
    ctx.lineWidth = 2.4;
    if (status === STATUS.DISCONNECTED) ctx.setLineDash([3.4, 3]);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.lineCap = 'round';
    ctx.beginPath();
    if (status === STATUS.ACTIVE) ctx.arc(x, y, r * 0.42, 0, Math.PI * 2);
    if (status === STATUS.DEGRADED) ctx.arc(x, y, r * 0.5, -Math.PI / 2, Math.PI / 2);
    ctx.fill();
    ctx.beginPath();
    if (status === STATUS.DEAD) {
      ctx.moveTo(x - 3, y - 3);
      ctx.lineTo(x + 3, y + 3);
      ctx.moveTo(x + 3, y - 3);
      ctx.lineTo(x - 3, y + 3);
    } else if (status === STATUS.SUSPECTED) {
      ctx.moveTo(x, y - 4);
      ctx.lineTo(x, y + 0.6);
      ctx.moveTo(x, y + 4);
      ctx.lineTo(x, y + 4.1);
    } else if (status === STATUS.RECOVERING) {
      ctx.moveTo(x, y + 4);
      ctx.lineTo(x, y - 3.6);
      ctx.moveTo(x - 3, y - 0.8);
      ctx.lineTo(x, y - 4);
      ctx.lineTo(x + 3, y - 0.8);
    }
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.lineCap = 'butt';
  }

  #drawStation(x, y) {
    const { ctx } = this;
    const hexagon = (r) => {
      ctx.beginPath();
      for (let i = 0; i < 6; i++) ctx.lineTo(x + r * Math.cos((Math.PI / 3) * i), y + r * Math.sin((Math.PI / 3) * i));
      ctx.closePath();
    };
    hexagon(22);
    ctx.fillStyle = COLORS.ink;
    ctx.fill();
    ctx.strokeStyle = '#eaf2fb';
    ctx.lineWidth = 2;
    ctx.stroke();
    hexagon(16);
    ctx.fillStyle = '#eaf2fb';
    ctx.fill();
    ctx.fillStyle = COLORS.ink;
    ctx.font = `700 12px ${FONT}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('CMS', x, y + 0.5);
  }

  #drawRelay({ kind, status }, x, y) {
    const { ctx } = this;
    const { color } = STATUS_LOOK[status];
    ctx.beginPath();
    if (kind === 'tower') {
      ctx.moveTo(x, y - 14);
      ctx.lineTo(x + 11, y + 10);
      ctx.lineTo(x - 11, y + 10);
    } else if (kind === 'repeater') {
      ctx.moveTo(x, y - 12);
      ctx.lineTo(x + 12, y);
      ctx.lineTo(x, y + 12);
      ctx.lineTo(x - 12, y);
    } else ctx.rect(x - 10, y - 10, 20, 20);
    ctx.closePath();
    ctx.fillStyle = COLORS.ink;
    ctx.fill();
    ctx.strokeStyle = color;
    ctx.lineWidth = 2.4;
    ctx.stroke();
    ctx.fillStyle = COLORS.text;
    ctx.font = `700 11px ${FONT}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(status === STATUS.DEAD ? '×' : NODE_KINDS[kind].prefix, x, y + (kind === 'tower' ? 3 : 0.5));
  }

  #drawFault(x, y) {
    const { ctx } = this;
    ctx.beginPath();
    ctx.moveTo(x, y - 7);
    ctx.lineTo(x + 7, y + 5);
    ctx.lineTo(x - 7, y + 5);
    ctx.closePath();
    ctx.fillStyle = '#ffb1b3';
    ctx.strokeStyle = COLORS.ink;
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.fill();
    ctx.fillStyle = COLORS.ink;
    ctx.fillRect(x - 0.8, y - 3, 1.6, 4);
    ctx.fillRect(x - 0.8, y + 2, 1.6, 1.6);
  }

  #drawLabel(node, x, y) {
    const { ctx } = this;
    const lines = [node.id === STATION_ID ? 'Central station' : node.id];
    if (this.layers.coordinates || node.id === this.selected) lines.push(`${Math.round(node.x)}, ${Math.round(node.y)}`);
    if (node.battery < 20 && node.status !== STATUS.DEAD) lines.push(`${Math.round(node.battery)}% battery`);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.lineJoin = 'round';
    lines.forEach((text, i) => {
      ctx.font = `${i ? 400 : 600} ${i ? 11 : 12}px ${FONT}`;
      ctx.strokeStyle = 'rgba(11, 21, 35, 0.85)';
      ctx.lineWidth = 3.5;
      ctx.strokeText(text, x, y + i * 13);
      ctx.fillStyle = i ? '#b9c7d6' : COLORS.text;
      ctx.fillText(text, x, y + i * 13);
    });
  }

  #drawBrush() {
    if (!this.pointer || this.replay || this.mode.tool !== 'paint') return;
    const { ctx } = this;
    ctx.beginPath();
    ctx.arc(this.pointer.x, this.pointer.y, this.brush * this.view.scale, 0, Math.PI * 2);
    ctx.strokeStyle = COLORS.text;
    ctx.lineWidth = 1.5;
    ctx.stroke();
  }
}
