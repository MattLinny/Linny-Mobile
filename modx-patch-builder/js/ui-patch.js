// The patch canvas: one channel strip per Part (layer), a Reverb / Variation row, and an
// inspector for the selected strip. These functions only build DOM and call back into `ctx`
// (see ui.js); they hold no state of their own.

import { BANKS, KEYBOARD_PART_COUNT, noteName } from './modx-map.js';
import { PART_CONTROLS, FX_UNITS, SHIFT_RANGE } from './patch.js';
import { createFader, createSlider, formatControl, formatPan } from './controls.js';
import { h, pad3 } from './dom.js';

const control = (key) => PART_CONTROLS.find((c) => c.key === key);

/** What to show for a Part's sound: the layer label, else the saved sound name, else the slot. */
export function describeSound(part, sounds) {
  const named = sounds.find(part.bank, part.program);
  const slot = `${BANKS[part.bank.type].label} ${part.bank.number} · ${pad3(part.program + 1)}`;
  return { title: part.label || named?.name || 'Choose a sound', category: named?.category ?? '', slot, named: Boolean(named) };
}

function partSlider(ctx, part, ctl, shortLabel) {
  return createSlider({
    label: shortLabel ?? ctl.label,
    value: part.controls[ctl.key],
    initial: ctl.initial,
    format: (v) => formatControl(ctl, v),
    onChange: (v) => {
      part.controls[ctl.key] = v;
      ctx.markDirty();
      ctx.sendControl(part, ctl, v);
    },
  }).el;
}

const signed = (v) => (v > 0 ? `+${v}` : String(v));

/** Short chips for the play settings that have been set on a layer. */
function playBadges(part) {
  const p = part.play;
  const bits = [];
  if (p.keyboard === true) bits.push('KBD');
  if (p.keyboard === false) bits.push('kbd off');
  if (p.mute === true) bits.push('MUTED');
  if (p.low !== null || p.high !== null) bits.push(`${noteName(p.low ?? 0)}–${noteName(p.high ?? 127)}`);
  if (p.shift) bits.push(`${signed(p.shift)} st`);
  return bits;
}

function strip(ctx, part) {
  const { title, category, slot, named } = describeSound(part, ctx.sounds);
  const volume = control('volume');

  const play = h('button', { type: 'button', class: 'play', title: 'Hold to play middle C (C3) on this layer' }, 'Hold to play');
  let held = false;
  const release = () => {
    if (!held) return;
    held = false;
    ctx.audition(part, false);
  };
  play.addEventListener('pointerdown', (e) => {
    play.setPointerCapture(e.pointerId);
    held = true;
    ctx.audition(part, true);
  });
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) play.addEventListener(type, release);

  return h('article', {
    class: `strip${ctx.selected === part.part ? ' selected' : ''}`,
    'data-part': part.part,
    onclick: () => ctx.select(part.part),
  },
    h('header', { class: 'strip-head' },
      h('span', { class: 'strip-num', title: `Part ${part.part + 1} · MIDI channel ${part.part + 1}` }, String(part.part + 1)),
      category ? h('span', { class: 'strip-cat' }, category) : null,
      h('button', {
        type: 'button',
        class: 'strip-remove edit-only',
        'aria-label': `Remove layer ${part.part + 1}`,
        title: 'Remove layer',
        onclick: (e) => {
          e.stopPropagation();
          ctx.removePart(part);
        },
      }, '×')),
    h('button', {
      type: 'button',
      class: `strip-sound${named ? '' : ' unnamed'}`,
      title: 'Choose a sound',
      onclick: () => ctx.pickSound(part),
    }, h('span', { class: 'strip-name' }, title), h('span', { class: 'strip-slot' }, slot)),
    h('div', { class: 'strip-badges' }, playBadges(part).map((b) => h('span', { class: 'chip-tag' }, b))),
    h('div', { class: 'strip-mix' },
      createFader({
        label: `Layer ${part.part + 1} volume`,
        value: part.controls.volume,
        initial: volume.initial,
        onChange: (v) => {
          part.controls.volume = v;
          ctx.markDirty();
          ctx.sendControl(part, volume, v);
        },
      }).el,
      h('div', { class: 'strip-sliders' },
        partSlider(ctx, part, control('pan'), 'Pan'),
        partSlider(ctx, part, control('reverb'), 'Rev'),
        partSlider(ctx, part, control('variation'), 'Var'))),
    play);
}

export function renderStrips(ctx, root) {
  const strips = ctx.patch.parts.map((p) => strip(ctx, p));
  const add = h('button', {
    type: 'button',
    class: 'strip-add edit-only',
    disabled: !ctx.canAddPart(),
    title: `Layers 1–${KEYBOARD_PART_COUNT} can be played from the keyboard`,
    onclick: () => ctx.addPart(),
  }, h('span', {}, '+'), 'Add layer');
  root.replaceChildren(...strips, add);
}

// ---------------------------------------------------------------------------
// Effects
// ---------------------------------------------------------------------------

const fxFormat = (control) => (control.centered ? formatPan : String);

function fxCard(ctx, unit) {
  const settings = ctx.patch.fx[unit.key];
  const power = h('select', { 'aria-label': `${unit.label} on or off`, class: 'fx-power' },
    h('option', { value: '' }, 'As loaded'),
    h('option', { value: 'on' }, 'On'),
    h('option', { value: 'off' }, 'Off'));
  power.value = settings.on === null ? '' : settings.on ? 'on' : 'off';
  power.addEventListener('change', () => {
    settings.on = power.value === '' ? null : power.value === 'on';
    ctx.markDirty();
    ctx.sendFx(unit, 'on', settings.on);
  });

  return h('article', { class: 'fx-card' },
    h('header', {}, h('h3', {}, unit.label), power),
    ...unit.controls.map((c) =>
      createSlider({
        label: c.label,
        value: settings[c.key],
        initial: c.initial,
        min: c.min,
        max: c.max,
        format: fxFormat(c),
        onChange: (v) => {
          settings[c.key] = v;
          ctx.markDirty();
          ctx.sendFx(unit, c.key, v);
        },
      }).el),
    h('p', { class: 'hint' }, 'Effect type: choose on the MODX for now.'));
}

export function renderFx(ctx, root) {
  root.replaceChildren(...FX_UNITS.map((unit) => fxCard(ctx, unit)));
}

// ---------------------------------------------------------------------------
// Inspector
// ---------------------------------------------------------------------------

export function renderInspector(ctx, root) {
  const part = ctx.patch.parts.find((p) => p.part === ctx.selected) ?? ctx.patch.parts[0];
  const { title, slot } = describeSound(part, ctx.sounds);

  const label = h('input', {
    type: 'text',
    maxlength: 40,
    placeholder: 'e.g. Grand piano',
    'aria-label': 'Layer label',
    value: part.label,
  });
  label.addEventListener('input', () => {
    part.label = label.value;
    ctx.markDirty();
    ctx.refreshStrips();
  });

  const tone = PART_CONTROLS.filter((c) => c.group === 'tone');

  root.replaceChildren(
    h('h2', {}, `Layer ${part.part + 1}`, h('small', {}, `MIDI channel ${part.part + 1}`)),
    h('section', {},
      h('h3', {}, 'Sound'),
      h('p', { class: 'inspector-sound' }, h('strong', {}, title), h('span', {}, slot)),
      h('div', { class: 'row' },
        h('button', { type: 'button', class: 'primary', onclick: () => ctx.pickSound(part) }, 'Choose sound…'),
        h('button', { type: 'button', onclick: () => ctx.sendPart(part) }, 'Send layer')),
      h('label', { class: 'field' }, 'Layer label', label)),
    h('section', {},
      h('h3', {}, 'Tone'),
      h('p', { class: 'hint' }, 'Each control starts on auto (the sound as loaded). Move it to set a value; ↺ puts it back.'),
      ...tone.map((c) => partSlider(ctx, part, c))),
    keysSection(ctx, part),
    h('section', {},
      h('h3', {}, 'Coming soon'),
      h('p', { class: 'todo' },
        'Insertion effects and effect types need the Effect Parameter List, which has not been supplied yet.')));
}

// ---------------------------------------------------------------------------
// Keys: Keyboard Control, key range (split), transpose, mute
// ---------------------------------------------------------------------------

function triSelect(label, value, options, onChange, disabled = false) {
  const select = h('select', { 'aria-label': label, disabled }, ...options.map(([v, text]) => h('option', { value: v }, text)));
  select.value = value === null ? '' : String(value);
  select.addEventListener('change', () => onChange(select.value === '' ? null : select.value === 'true'));
  return select;
}

function keybed(part) {
  const { low, high } = part.play;
  const from = low ?? 0;
  const to = high ?? 127;
  const bar = h('div', { class: `keybed${low === null && high === null ? ' auto' : ''}`, role: 'img', 'aria-label': `Key range ${noteName(from)} to ${noteName(to)}` },
    h('div', { class: 'keybed-range' }));
  bar.style.setProperty('--from', String(from / 128));
  bar.style.setProperty('--span', String((to - from + 1) / 128));
  return h('div', { class: 'keybed-wrap' }, bar, h('div', { class: 'keybed-labels' }, h('span', {}, 'C-2'), h('span', {}, 'C3'), h('span', {}, 'G8')));
}

function keysSection(ctx, part) {
  const canKeyboard = part.part < KEYBOARD_PART_COUNT;
  const apply = (key, value) => {
    part.play[key] = value;
    ctx.markDirty();
    ctx.sendPlay(part, key, value);
  };
  const setRange = (low, high) => {
    apply('low', low);
    apply('high', high);
    ctx.refreshStrips();
    ctx.refreshInspector();
  };

  const rangeSlider = (key, label, initial) => createSlider({
    label,
    value: part.play[key],
    initial,
    format: noteName,
    onChange: (v) => {
      apply(key, v);
      // Keep low <= high: dragging one past the other pulls the other along.
      const { low, high } = part.play;
      if (low !== null && high !== null && low > high) apply(key === 'low' ? 'high' : 'low', v);
      ctx.refreshStrips();
      ctx.refreshInspector();
    },
  }).el;

  let splitNote = 60;
  const splitSelect = h('select', { 'aria-label': 'Split note' },
    ...Array.from({ length: 88 }, (_, i) => h('option', { value: i + 21 }, noteName(i + 21))));
  splitSelect.value = String(splitNote);
  splitSelect.addEventListener('change', () => (splitNote = Number(splitSelect.value)));

  return h('section', {},
    h('h3', {}, 'Keys'),
    canKeyboard
      ? null
      : h('p', { class: 'todo' }, `Layers above ${KEYBOARD_PART_COUNT} can't be played from the keyboard (Keyboard Control is fixed Off for Part 9 and later).`),
    h('label', { class: 'field' }, 'Keyboard control',
      triSelect('Keyboard control', part.play.keyboard, [['', 'As loaded'], ['true', 'On'], ['false', 'Off']],
        (v) => { apply('keyboard', v); ctx.refreshStrips(); }, !canKeyboard)),
    keybed(part),
    rangeSlider('low', 'From', 0),
    rangeSlider('high', 'To', 127),
    h('div', { class: 'split' },
      h('div', { class: 'row' }, h('span', { class: 'slider-label' }, 'Split at'), splitSelect),
      h('div', { class: 'row' },
        h('button', { type: 'button', title: 'This layer plays the keys below the split', onclick: () => setRange(0, splitNote - 1) }, 'Keys below'),
        h('button', { type: 'button', title: 'This layer plays the split note and above', onclick: () => setRange(splitNote, 127) }, 'Keys above'),
        h('button', { type: 'button', title: 'Back to the full keyboard', onclick: () => setRange(0, 127) }, 'Full'))),
    createSlider({
      label: 'Transpose',
      value: part.play.shift,
      initial: 0,
      min: SHIFT_RANGE.min,
      max: SHIFT_RANGE.max,
      format: (v) => `${signed(v)} st`,
      onChange: (v) => { apply('shift', v); ctx.refreshStrips(); },
    }).el,
    h('label', { class: 'field' }, 'Mute',
      triSelect('Mute', part.play.mute, [['', 'As loaded'], ['true', 'Muted'], ['false', 'Not muted']],
        (v) => { apply('mute', v); ctx.refreshStrips(); })));
}
