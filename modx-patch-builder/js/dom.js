// Small DOM helpers shared by the UI modules. No innerHTML anywhere — user-typed text only
// ever goes through textContent / text nodes.

export const $ = (id) => document.getElementById(id);

/** Tiny element factory. `value` is applied last so range min/max and <option>s exist first. */
export function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  let value;
  for (const [key, val] of Object.entries(props)) {
    if (key === 'value') value = val;
    else if (key === 'class') el.className = val;
    else if (key.startsWith('on') && typeof val === 'function') el.addEventListener(key.slice(2), val);
    else if (val === true) el.setAttribute(key, '');
    else if (val !== false && val != null) el.setAttribute(key, val);
  }
  el.append(...children.flat().filter((c) => c != null && c !== false));
  if (value !== undefined) el.value = value;
  return el;
}

export function clampInt(raw, min, max, fallback) {
  const n = Number.parseInt(raw, 10);
  return Number.isNaN(n) ? fallback : Math.min(max, Math.max(min, n));
}

export const pad3 = (n) => String(n).padStart(3, '0');

export const setStatus = (node, text, kind = '') => {
  node.textContent = text;
  node.dataset.kind = kind;
};
