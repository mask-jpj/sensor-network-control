import { STATUS } from '../core/config.js';

/** Create an element: h('button', { class: 'x', onclick: fn }, 'Label', child, ...) */
export function h(tag, props = {}, ...children) {
  const element = document.createElement(tag);
  for (const [name, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (name.startsWith('on')) element.addEventListener(name.slice(2), value);
    else if (name === 'class') element.className = value;
    else if (name === 'html') element.innerHTML = value;
    else if (name in element && typeof value !== 'string') element[name] = value;
    else element.setAttribute(name, value === true ? '' : value);
  }
  element.append(...children.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false));
  return element;
}

/** Change text only when it differs, so selections and layout stay calm. */
export function setText(element, text) {
  if (element.textContent !== String(text)) element.textContent = text;
}

/** Text in which device ids such as S-001 never break across lines. */
export const withIds = (text) => text.split(/(\b[STRG]-\d+\b)/).map((part, i) => (i % 2 ? h('span', { class: 'id' }, part) : part));

/** Rebuild an element's content only when `key` changed. */
export function renderWhen(element, key, build) {
  const next = typeof key === 'string' ? key : JSON.stringify(key);
  if (element.dataset.key === next) return;
  element.dataset.key = next;
  element.replaceChildren(...[build()].flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false && c !== ''));
}

export function clock(seconds) {
  const s = Math.max(0, Math.floor(seconds));
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

export const percent = (value, digits = 0) => (value === null || value === undefined ? 'No data' : `${(value * 100).toFixed(digits)}%`);

export const STATUS_LOOK = {
  [STATUS.ACTIVE]: { color: '#3ccf7a', label: 'Active' },
  [STATUS.DEGRADED]: { color: '#fbb315', label: 'Degraded' },
  [STATUS.SUSPECTED]: { color: '#f18a59', label: 'Suspected failure' },
  [STATUS.DEAD]: { color: '#ee5457', label: 'Dead' },
  [STATUS.RECOVERING]: { color: '#6db3ff', label: 'Recovering' },
  [STATUS.DISCONNECTED]: { color: '#8b9bb0', label: 'Disconnected' },
};

/** The same shapes are drawn on the map, so state never depends on colour alone. */
const GLYPHS = {
  [STATUS.ACTIVE]: '<circle cx="8" cy="8" r="3" fill="currentColor" stroke="none"/>',
  [STATUS.DEGRADED]: '<path d="M8 5a3 3 0 0 1 0 6z" fill="currentColor" stroke="none"/>',
  [STATUS.SUSPECTED]: '<path d="M8 4.5v4M8 10.6v.6"/>',
  [STATUS.DEAD]: '<path d="M5.7 5.7l4.6 4.6M10.3 5.7l-4.6 4.6"/>',
  [STATUS.RECOVERING]: '<path d="M8 11V5.4M5.7 7.6L8 5.2l2.3 2.4"/>',
  [STATUS.DISCONNECTED]: '',
};

export function statusIcon(status) {
  const dashed = status === STATUS.DISCONNECTED ? 'stroke-dasharray="2.6 2.2"' : '';
  return h('span', {
    class: 'status-icon',
    style: `color:${STATUS_LOOK[status].color}`,
    html: `<svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true"><circle cx="8" cy="8" r="6.2" ${dashed}/>${GLYPHS[status]}</svg>`,
  });
}

export const statusTag = (status) => h('span', { class: 'status-tag' }, statusIcon(status), STATUS_LOOK[status].label);

const ICONS = {
  play: '<path d="M5 3.5v9l7.5-4.5z" fill="currentColor"/>',
  pause: '<path d="M4.5 3.5h2.4v9H4.5zM9.1 3.5h2.4v9H9.1z" fill="currentColor"/>',
  reset: '<path d="M3.2 8a4.8 4.8 0 1 0 1.5-3.5M4.6 2.2v2.6h2.6" stroke="currentColor" fill="none" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>',
};

export const icon = (name) => h('span', { class: 'icon', html: `<svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true">${ICONS[name]}</svg>` });

export function download(name, text, type) {
  const link = h('a', { href: URL.createObjectURL(new Blob([text], { type })), download: name });
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

/** A labelled slider with its value next to the label. */
export function slider({ label, min, max, step, value, format = String, hint, live = false, onchange }) {
  const output = h('output', {}, format(value));
  const input = h('input', { type: 'range', min: String(min), max: String(max), step: String(step), value: String(value), 'aria-label': label });
  input.addEventListener('input', () => {
    setText(output, format(Number(input.value)));
    if (live) onchange(Number(input.value));
  });
  if (!live) input.addEventListener('change', () => onchange(Number(input.value)));
  const element = h('label', { class: 'slider', title: hint }, h('span', {}, label), output, input);
  element.set = (next) => {
    if (document.activeElement === input && input.matches(':active')) return;
    if (Number(input.value) !== next) input.value = next;
    setText(output, format(next));
  };
  return element;
}
