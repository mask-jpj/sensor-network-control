import { Emitter } from '../core/emitter.js';

export const CATEGORIES = {
  sensor: 'Sensor',
  failure: 'Failure',
  communication: 'Communication',
  routing: 'Routing',
  controller: 'Central controller',
  system: 'System',
};

const KEEP_EVENTS = 4000;
const KEEP_ROUTINE = 600;

/** Network history. Routine traffic is kept apart so it cannot push out what matters. */
export class EventLog extends Emitter {
  constructor() {
    super();
    this.clear();
  }

  add(event) {
    const entry = { ...event, uid: ++this.count };
    const target = event.routine ? this.routine : this.events;
    target.push(entry);
    const limit = event.routine ? KEEP_ROUTINE : KEEP_EVENTS;
    if (target.length > limit) target.splice(0, target.length - limit);
    this.version++;
    this.emit('added', entry);
  }

  /** Newest first. */
  query({ categories, node, routine = false, limit = 200 } = {}) {
    let entries = routine ? [...this.events, ...this.routine].sort((a, b) => b.uid - a.uid) : [...this.events].reverse();
    if (categories) entries = entries.filter((e) => categories.has(e.category));
    if (node) entries = entries.filter((e) => e.nodes.includes(node));
    return entries.slice(0, limit);
  }

  toCsv() {
    const quote = (value) => `"${String(value).replaceAll('"', '""')}"`;
    const rows = [...this.events].map((e) => [e.time.toFixed(1), e.category, e.severity, e.nodes.join(' '), e.text].map(quote).join(','));
    return ['simulated_seconds,category,severity,devices,event', ...rows].join('\r\n');
  }

  clear() {
    this.events = [];
    this.routine = [];
    this.count = this.count ?? 0;
    this.version = (this.version ?? 0) + 1;
  }
}
