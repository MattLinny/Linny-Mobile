// The patch canvas: one channel strip per Part (layer), a Reverb / Variation row, and an
// inspector for the selected strip. These functions only build DOM and call back into `ctx`
// (see ui.js); they hold no state of their own.

import { BANKS, PART_COUNT } from './modx-map.js';
import { PART_CONTROLS, FX_UNITS } from './patch.js';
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

function strip(ctx, part) {
  const { title, category, slot, named } = describeSound(part, ctx.sounds);
  const volume = control('volume');

  const play = h('button', { type: 'button', class: 'play', title: 'Hold to play C4 on this layer' }, 'Hold to play');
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
    disabled: ctx.patch.parts.length >= PART_COUNT,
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
    h('section', {},
      h('h3', {}, 'Coming soon'),
      h('p', { class: 'todo' },
        'Key range, split, transpose and insertion effects need the Performance Part table ',
        '(Data List pp.199+), which has not been transcribed yet.')));
}
