// Reusable controls: a vertical fader and a horizontal slider. Both treat `null` as "auto" —
// the control is not sent and the MODX keeps the sound's own value. Touch the control to set a
// value; double-click / Delete / the ↺ button puts it back to auto.

import { CC_CENTER } from './modx-map.js';
import { h } from './dom.js';

export function formatPan(value) {
  if (value === CC_CENTER) return 'C';
  return value < CC_CENTER ? `L${CC_CENTER - value}` : `R${value - CC_CENTER}`;
}

export function formatOffset(value) {
  const offset = value - CC_CENTER;
  return offset > 0 ? `+${offset}` : String(offset);
}

/** Display text for a Part control (see PART_CONTROLS in patch.js). */
export function formatControl(ctl, value) {
  if (ctl.key === 'pan') return formatPan(value);
  return ctl.centered ? formatOffset(value) : String(value);
}

/**
 * Vertical fader. Returns `{ el, set(value) }`. `onChange(value | null)` fires for every
 * change; the caller owns the state.
 */
export function createFader({ label, value, initial, min = 0, max = 127, format = String, onChange }) {
  let current = value;
  let dragging = false;

  const track = h('div', { class: 'fader-track' }, h('div', { class: 'fader-fill' }), h('div', { class: 'fader-thumb' }));
  const slider = h('div', {
    class: 'fader',
    role: 'slider',
    tabindex: 0,
    'aria-label': label,
    'aria-valuemin': min,
    'aria-valuemax': max,
  }, track);
  const readout = h('output', { class: 'fader-value' });

  function render() {
    const shown = current ?? initial;
    slider.style.setProperty('--pos', String((shown - min) / (max - min)));
    slider.classList.toggle('auto', current === null);
    slider.setAttribute('aria-valuenow', String(shown));
    const text = current === null ? 'auto' : format(current);
    slider.setAttribute('aria-valuetext', text);
    readout.textContent = text;
  }

  function commit(next) {
    current = next === null ? null : Math.min(max, Math.max(min, Math.round(next)));
    render();
    onChange(current);
  }

  const fromPointer = (e) => {
    const rect = track.getBoundingClientRect();
    commit(min + (1 - (e.clientY - rect.top) / rect.height) * (max - min));
  };

  slider.addEventListener('pointerdown', (e) => {
    slider.setPointerCapture(e.pointerId);
    dragging = true;
    slider.focus();
    fromPointer(e);
    e.preventDefault();
  });
  slider.addEventListener('pointermove', (e) => dragging && fromPointer(e));
  for (const type of ['pointerup', 'pointercancel']) slider.addEventListener(type, () => (dragging = false));
  slider.addEventListener('dblclick', () => commit(null));
  slider.addEventListener('keydown', (e) => {
    const base = current ?? initial;
    const step = e.shiftKey ? 10 : 1;
    const moves = {
      ArrowUp: base + step, ArrowRight: base + step, ArrowDown: base - step, ArrowLeft: base - step,
      PageUp: base + 10, PageDown: base - 10, Home: min, End: max, Delete: null, Backspace: null,
    };
    if (!Object.hasOwn(moves, e.key)) return;
    e.preventDefault();
    commit(moves[e.key]);
  });

  render();
  return {
    el: h('div', { class: 'fader-wrap' }, slider, readout),
    set(next) {
      current = next;
      render();
    },
  };
}

/** Horizontal slider with a readout and a ↺ "back to auto" button. */
export function createSlider({ label, value, initial, min = 0, max = 127, format = String, onChange }) {
  let current = value;
  const input = h('input', { type: 'range', min, max, 'aria-label': label });
  input.value = current ?? initial;
  const readout = h('output');
  const reset = h('button', { type: 'button', class: 'reset', 'aria-label': `Reset ${label} to auto`, title: 'Back to auto (as loaded)' }, '↺');
  const el = h('div', { class: 'slider' }, h('span', { class: 'slider-label' }, label), input, readout, reset);

  function render() {
    el.classList.toggle('auto', current === null);
    readout.textContent = current === null ? 'auto' : format(current);
    reset.hidden = current === null;
  }

  input.addEventListener('input', () => {
    current = Number(input.value);
    render();
    onChange(current);
  });
  reset.addEventListener('click', () => {
    current = null;
    input.value = initial;
    render();
    onChange(null);
  });

  render();
  return { el };
}
