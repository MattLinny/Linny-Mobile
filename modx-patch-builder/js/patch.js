// Patch data model and the MIDI "send plan" for a patch. Pure — no DOM, no Web MIDI — so it
// is unit-tested under Node.
//
// A patch is a named set of Parts (layers). Each Part loads a single-Part Performance (Bank
// Select MSB 63 + LSB + Program Change) onto its own channel, then optionally applies
// mixer-style Control Changes. A patch also carries optional Reverb / Variation settings
// (Parameter Change to the Performance Common effect blocks). Each Part also has keyboard
// "play" settings — Keyboard Control, key range (split), transpose and mute — sent as Parameter
// Changes to the Performance Part block (Data List p.207).
//
// "null" always means "don't send — keep whatever the MODX currently has".

import {
  BANKS,
  CC,
  BANK_SELECT,
  PART_COUNT,
  KEYBOARD_PART_COUNT,
  PROGRAM_COUNT,
  bankLsb,
  partChannel,
  partParamAddress,
  reverbParamAddress,
  variationParamAddress,
} from './modx-map.js';
import { controlChange, programChange } from './midi.js';
import { buildParameterChange } from './sysex.js';

export const PATCH_VERSION = 1;
export const DEFAULT_SETTLE_MS = 200;

/**
 * Per-Part controls sent as Control Changes. `centered` controls have 64 as their neutral
 * value (CC 71–75 are offsets around 64; Pan is centre at 64) and are shown as −64…+63.
 * `group` decides where the UI puts it. `initial` is only where a control starts when you
 * first touch it — not a claim about the sound's own value. Order here is the send order.
 */
export const PART_CONTROLS = Object.freeze([
  { key: 'volume', cc: CC.VOLUME, label: 'Volume', centered: false, initial: 100, group: 'strip' },
  { key: 'pan', cc: CC.PAN, label: 'Pan', centered: true, initial: 64, group: 'strip' },
  { key: 'reverb', cc: CC.REVERB_SEND, label: 'Reverb send', centered: false, initial: 40, group: 'strip' },
  { key: 'variation', cc: CC.VARIATION_SEND, label: 'Variation send', centered: false, initial: 0, group: 'strip' },
  { key: 'expression', cc: CC.EXPRESSION, label: 'Expression', centered: false, initial: 127, group: 'tone' },
  { key: 'cutoff', cc: CC.CUTOFF, label: 'Cutoff', centered: true, initial: 64, group: 'tone' },
  { key: 'resonance', cc: CC.RESONANCE, label: 'Resonance', centered: true, initial: 64, group: 'tone' },
  { key: 'attack', cc: CC.ATTACK, label: 'Attack', centered: true, initial: 64, group: 'tone' },
  { key: 'decay', cc: CC.DECAY, label: 'Decay', centered: true, initial: 64, group: 'tone' },
  { key: 'release', cc: CC.RELEASE, label: 'Release', centered: true, initial: 64, group: 'tone' },
]);

/**
 * Patch-wide effect settings (Performance Common, p.198). The effect *type* is not settable
 * yet — it needs the Effect Parameter List — so only on/off, return, pan and the
 * variation→reverb send are exposed.
 */
export const FX_UNITS = Object.freeze([
  {
    key: 'reverb',
    label: 'Reverb',
    address: reverbParamAddress,
    controls: [
      { key: 'return', param: 'RETURN', label: 'Return', min: 0, max: 127, initial: 64 },
      { key: 'pan', param: 'PAN', label: 'Pan', min: 1, max: 127, initial: 64, centered: true },
    ],
  },
  {
    key: 'variation',
    label: 'Variation',
    address: variationParamAddress,
    controls: [
      { key: 'return', param: 'RETURN', label: 'Return', min: 0, max: 127, initial: 64 },
      { key: 'pan', param: 'PAN', label: 'Pan', min: 1, max: 127, initial: 64, centered: true },
      { key: 'toReverb', param: 'SEND_TO_REVERB', label: 'To reverb', min: 0, max: 127, initial: 0 },
    ],
  },
]);

/**
 * Per-Part "play" settings, each sent as a Parameter Change (`param` is a PART_PARAMS key).
 * `null` = don't send. `shift` is stored in semitones (−24…+24); the MODX stores 0x40 + shift.
 * Send order is the order listed.
 */
export const PLAY_PARAMS = Object.freeze([
  { key: 'keyboard', param: 'KEYBOARD_CONTROL', label: 'Keyboard control', toData: (v) => (v ? 1 : 0) },
  { key: 'mute', param: 'MUTE_SWITCH', label: 'Mute', toData: (v) => (v ? 1 : 0) },
  { key: 'low', param: 'NOTE_LIMIT_LOW', label: 'Range low', toData: (v) => v },
  { key: 'high', param: 'NOTE_LIMIT_HIGH', label: 'Range high', toData: (v) => v },
  { key: 'shift', param: 'NOTE_SHIFT', label: 'Transpose', toData: (v) => 0x40 + v },
]);

export const SHIFT_RANGE = Object.freeze({ min: -24, max: 24 });

export const SOUND_CATEGORIES = Object.freeze([
  'Piano', 'E. Piano', 'Keys', 'Organ', 'Pad', 'Strings', 'Synth', 'Lead', 'Bass', 'Brass', 'Other',
]);

export class PatchError extends Error {
  constructor(message) {
    super(message);
    this.name = 'PatchError';
  }
}

export function newId() {
  const c = globalThis.crypto;
  if (c && typeof c.randomUUID === 'function') return c.randomUUID();
  return `p-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export function createFx() {
  return Object.fromEntries(
    FX_UNITS.map((unit) => [
      unit.key,
      { on: null, ...Object.fromEntries(unit.controls.map((c) => [c.key, null])) },
    ]),
  );
}

export function createPart(part) {
  return {
    part,
    label: '',
    bank: { type: 'preset', number: 1 },
    program: 0,
    controls: Object.fromEntries(PART_CONTROLS.map((c) => [c.key, null])),
    play: Object.fromEntries(PLAY_PARAMS.map((p) => [p.key, null])),
  };
}

/** A fresh patch with two Parts (Part 1 and Part 2), ready for e.g. piano + pad. */
export function createPatch(name = 'New patch') {
  return {
    version: PATCH_VERSION,
    id: newId(),
    name,
    set: '',
    notes: '',
    updated: new Date().toISOString(),
    parts: [createPart(0), createPart(1)],
    fx: createFx(),
  };
}

// ---------------------------------------------------------------------------
// Validation / normalisation (used for load, save and JSON import)
// ---------------------------------------------------------------------------

function isObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function intInRange(value, min, max, what) {
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new PatchError(`${what} must be an integer ${min}–${max}, got ${JSON.stringify(value)}`);
  }
  return value;
}

const nullableInt = (value, min, max, what) =>
  value === null || value === undefined ? null : intInRange(value, min, max, what);

function normalizeBank(raw, where) {
  const bankRaw = isObject(raw) ? raw : {};
  const type = bankRaw.type;
  if (!Object.hasOwn(BANKS, type)) throw new PatchError(`${where}: unknown bank type ${JSON.stringify(type)}`);
  const number = intInRange(bankRaw.number, BANKS[type].first, BANKS[type].last, `${where} ${BANKS[type].label} bank`);
  return { type, number };
}

export function normalizePart(raw) {
  if (!isObject(raw)) throw new PatchError('Part must be an object');
  const part = intInRange(raw.part, 0, PART_COUNT - 1, 'Part index');
  const where = `Part ${part + 1}`;

  const controlsRaw = isObject(raw.controls) ? raw.controls : {};
  const controls = {};
  for (const { key, label } of PART_CONTROLS) {
    controls[key] = nullableInt(controlsRaw[key], 0, 127, `${where} ${label}`);
  }

  return {
    part,
    label: typeof raw.label === 'string' ? raw.label.trim().slice(0, 40) : '',
    bank: normalizeBank(raw.bank, where),
    program: intInRange(raw.program, 0, PROGRAM_COUNT - 1, `${where} program`),
    controls,
    play: normalizePlay(raw.play, part, where),
  };
}

function nullableBool(value, what) {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'boolean') throw new PatchError(`${what} must be true, false or null`);
  return value;
}

function normalizePlay(raw, part, where) {
  const src = isObject(raw) ? raw : {};
  const play = {
    keyboard: nullableBool(src.keyboard, `${where} keyboard control`),
    mute: nullableBool(src.mute, `${where} mute`),
    low: nullableInt(src.low, 0, 127, `${where} range low`),
    high: nullableInt(src.high, 0, 127, `${where} range high`),
    shift: nullableInt(src.shift, SHIFT_RANGE.min, SHIFT_RANGE.max, `${where} transpose`),
  };
  if (play.keyboard === true && part >= KEYBOARD_PART_COUNT) {
    throw new PatchError(`${where} cannot take keyboard control (only Parts 1–${KEYBOARD_PART_COUNT} can)`);
  }
  if (play.low !== null && play.high !== null && play.low > play.high) {
    throw new PatchError(`${where} range low (${play.low}) is above range high (${play.high})`);
  }
  return play;
}

export function normalizeFx(raw) {
  const src = isObject(raw) ? raw : {};
  const out = createFx();
  for (const unit of FX_UNITS) {
    const u = isObject(src[unit.key]) ? src[unit.key] : {};
    if (u.on !== null && u.on !== undefined && typeof u.on !== 'boolean') {
      throw new PatchError(`${unit.label} on/off must be true, false or null`);
    }
    out[unit.key].on = u.on ?? null;
    for (const c of unit.controls) {
      out[unit.key][c.key] = nullableInt(u[c.key], c.min, c.max, `${unit.label} ${c.label}`);
    }
  }
  return out;
}

/** A named sound in the user's sound library: a Performance bank + program with a label. */
export function normalizeSound(raw) {
  if (!isObject(raw)) throw new PatchError('Sound must be an object');
  if (typeof raw.name !== 'string' || raw.name.trim() === '') throw new PatchError('Sound needs a name');
  const category = SOUND_CATEGORIES.includes(raw.category) ? raw.category : 'Other';
  return {
    name: raw.name.trim().slice(0, 40),
    category,
    bank: normalizeBank(raw.bank, 'Sound'),
    program: intInRange(raw.program, 0, PROGRAM_COUNT - 1, 'Sound program'),
  };
}

/** Returns a clean copy of `raw`, or throws PatchError. Assigns an id / timestamp if missing. */
export function normalizePatch(raw) {
  if (!isObject(raw)) throw new PatchError('Patch must be an object');
  if (typeof raw.name !== 'string') throw new PatchError('Patch name must be a string');
  if (!Array.isArray(raw.parts) || raw.parts.length === 0 || raw.parts.length > PART_COUNT) {
    throw new PatchError(`Patch needs 1–${PART_COUNT} parts`);
  }
  const parts = raw.parts.map(normalizePart).sort((a, b) => a.part - b.part);
  for (let i = 1; i < parts.length; i++) {
    if (parts[i].part === parts[i - 1].part) throw new PatchError(`Part ${parts[i].part + 1} appears twice`);
  }
  return {
    version: PATCH_VERSION,
    id: typeof raw.id === 'string' && raw.id ? raw.id : newId(),
    name: raw.name.trim().slice(0, 60) || 'Untitled',
    set: typeof raw.set === 'string' ? raw.set.trim().slice(0, 40) : '',
    notes: typeof raw.notes === 'string' ? raw.notes.slice(0, 2000) : '',
    updated: typeof raw.updated === 'string' && raw.updated ? raw.updated : new Date().toISOString(),
    parts,
    fx: normalizeFx(raw.fx),
  };
}

// ---------------------------------------------------------------------------
// Send plan
// ---------------------------------------------------------------------------

const partName = (p) => `Part ${p.part + 1}`;

/** Bank Select MSB/LSB + Program Change for one Part: loads its sound. */
export function buildLoadSteps(p) {
  const ch = partChannel(p.part);
  const lsb = bankLsb(p.bank.type, p.bank.number);
  return [
    {
      type: 'midi',
      bytes: controlChange(ch, CC.BANK_SELECT_MSB, BANK_SELECT.SINGLE_PART_MSB),
      label: `${partName(p)}: Bank Select MSB ${BANK_SELECT.SINGLE_PART_MSB}`,
    },
    {
      type: 'midi',
      bytes: controlChange(ch, CC.BANK_SELECT_LSB, lsb),
      label: `${partName(p)}: Bank Select LSB ${lsb} (${BANKS[p.bank.type].label} ${p.bank.number})`,
    },
    {
      type: 'midi',
      bytes: programChange(ch, p.program),
      label: `${partName(p)}: Program Change ${p.program + 1}`,
    },
  ];
}

function controlSteps(p) {
  const ch = partChannel(p.part);
  return PART_CONTROLS.filter(({ key }) => p.controls[key] !== null).map(({ key, cc, label }) => ({
    type: 'midi',
    bytes: controlChange(ch, cc, p.controls[key]),
    label: `${partName(p)}: ${label} (CC ${cc}) = ${p.controls[key]}`,
  }));
}

/** One Parameter Change for a Part's play setting (`key` is a PLAY_PARAMS key). */
export function buildPlayStep(part, key, value, deviceNumber = 0) {
  const def = PLAY_PARAMS.find((p) => p.key === key);
  if (!def) throw new RangeError(`Unknown play setting: ${key}`);
  return {
    type: 'midi',
    bytes: buildParameterChange(deviceNumber, partParamAddress(part.part, def.param), [def.toData(value)]),
    label: `${partName(part)}: ${def.label} = ${value}`,
  };
}

function playSteps(p, deviceNumber) {
  return PLAY_PARAMS.filter(({ key }) => p.play[key] !== null).map(({ key }) => buildPlayStep(p, key, p.play[key], deviceNumber));
}

export function buildFxSteps(fx, deviceNumber = 0) {
  const steps = [];
  for (const unit of FX_UNITS) {
    const settings = fx[unit.key];
    if (settings.on !== null) {
      steps.push({
        type: 'midi',
        bytes: buildParameterChange(deviceNumber, unit.address('SWITCH'), [settings.on ? 1 : 0]),
        label: `${unit.label}: ${settings.on ? 'On' : 'Off'}`,
      });
    }
    for (const c of unit.controls) {
      if (settings[c.key] === null) continue;
      steps.push({
        type: 'midi',
        bytes: buildParameterChange(deviceNumber, unit.address(c.param), [settings[c.key]]),
        label: `${unit.label} ${c.label} = ${settings[c.key]}`,
      });
    }
  }
  return steps;
}

/**
 * Steps to send one or more Parts: load every sound first, wait `settleMs` for the MODX to
 * finish loading, then apply the Control Changes, the play settings (keyboard control, range,
 * transpose, mute) and (if `fx` is given) the effect settings —
 * a value sent mid-load could be overwritten by the sound's own. `settleMs` is an empirical,
 * tunable delay, not a documented figure.
 */
export function buildSendPlan(parts, { settleMs = DEFAULT_SETTLE_MS, fx = null, deviceNumber = 0 } = {}) {
  const list = (Array.isArray(parts) ? parts : [parts]).slice().sort((a, b) => a.part - b.part);
  const steps = list.flatMap(buildLoadSteps);
  const after = [
    ...list.flatMap(controlSteps),
    ...list.flatMap((p) => playSteps(p, deviceNumber)),
    ...(fx ? buildFxSteps(fx, deviceNumber) : []),
  ];
  if (after.length > 0) steps.push({ type: 'wait', ms: settleMs, label: `Wait ${settleMs} ms` }, ...after);
  return steps;
}
