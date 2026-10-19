// Patch data model and the MIDI "send plan" for a patch. Pure — no DOM, no Web MIDI — so it
// is unit-tested under Node.
//
// A patch is a named set of Parts. Each Part loads a single-Part Performance (Bank Select
// MSB 63 + LSB + Program Change) onto its own channel, then optionally applies mixer-style
// Control Changes. Split / transpose / Keyboard Control are NOT modelled yet: their Part
// offsets are unverified (see modx-map.js).

import { BANKS, CC, BANK_SELECT, PART_COUNT, PROGRAM_COUNT, bankLsb, partChannel } from './modx-map.js';
import { controlChange, programChange } from './midi.js';

export const PATCH_VERSION = 1;
export const DEFAULT_SETTLE_MS = 200;

/**
 * Per-Part controls sent as Control Changes. A value of `null` means "don't send — keep
 * whatever the loaded sound has". `centered` controls have 64 as their neutral value (CC 71–75
 * are offsets around 64; Pan is centre at 64) and are shown as −64…+63 in the UI.
 * `initial` is only where the slider starts when you switch a control on — not a claim about
 * the sound's own value. Order here is the order they are sent.
 */
export const PART_CONTROLS = Object.freeze([
  { key: 'volume', cc: CC.VOLUME, label: 'Volume', centered: false, initial: 100 },
  { key: 'pan', cc: CC.PAN, label: 'Pan', centered: true, initial: 64 },
  { key: 'expression', cc: CC.EXPRESSION, label: 'Expression', centered: false, initial: 127 },
  { key: 'cutoff', cc: CC.CUTOFF, label: 'Cutoff', centered: true, initial: 64 },
  { key: 'resonance', cc: CC.RESONANCE, label: 'Resonance', centered: true, initial: 64 },
  { key: 'attack', cc: CC.ATTACK, label: 'Attack', centered: true, initial: 64 },
  { key: 'decay', cc: CC.DECAY, label: 'Decay', centered: true, initial: 64 },
  { key: 'release', cc: CC.RELEASE, label: 'Release', centered: true, initial: 64 },
  { key: 'reverb', cc: CC.REVERB_SEND, label: 'Reverb send', centered: false, initial: 40 },
  { key: 'variation', cc: CC.VARIATION_SEND, label: 'Variation send', centered: false, initial: 0 },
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

export function createPart(part) {
  return {
    part,
    label: '',
    bank: { type: 'preset', number: 1 },
    program: 0,
    controls: Object.fromEntries(PART_CONTROLS.map((c) => [c.key, null])),
  };
}

/** A fresh patch with two Parts (Part 1 and Part 2), ready for e.g. piano + pad. */
export function createPatch(name = 'New patch') {
  return {
    version: PATCH_VERSION,
    id: newId(),
    name,
    notes: '',
    updated: new Date().toISOString(),
    parts: [createPart(0), createPart(1)],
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

export function normalizePart(raw) {
  if (!isObject(raw)) throw new PatchError('Part must be an object');
  const part = intInRange(raw.part, 0, PART_COUNT - 1, 'Part index');
  const where = `Part ${part + 1}`;

  const bankRaw = isObject(raw.bank) ? raw.bank : {};
  const type = bankRaw.type;
  if (!Object.hasOwn(BANKS, type)) throw new PatchError(`${where}: unknown bank type ${JSON.stringify(type)}`);
  const number = intInRange(bankRaw.number, BANKS[type].first, BANKS[type].last, `${where} ${BANKS[type].label} bank`);

  const controlsRaw = isObject(raw.controls) ? raw.controls : {};
  const controls = {};
  for (const { key, label } of PART_CONTROLS) {
    const v = controlsRaw[key];
    controls[key] = v === null || v === undefined ? null : intInRange(v, 0, 127, `${where} ${label}`);
  }

  return {
    part,
    label: typeof raw.label === 'string' ? raw.label.trim().slice(0, 40) : '',
    bank: { type, number },
    program: intInRange(raw.program, 0, PROGRAM_COUNT - 1, `${where} program`),
    controls,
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
    notes: typeof raw.notes === 'string' ? raw.notes.slice(0, 2000) : '',
    updated: typeof raw.updated === 'string' && raw.updated ? raw.updated : new Date().toISOString(),
    parts,
  };
}

// ---------------------------------------------------------------------------
// Send plan
// ---------------------------------------------------------------------------

const partName = (p) => `Part ${p.part + 1}`;

function loadSteps(p) {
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

/**
 * Steps to send one or more Parts: load every sound first, wait `settleMs` for the MODX to
 * finish loading, then apply the Control Changes (a CC sent mid-load could be overwritten by
 * the sound's own value). `settleMs` is an empirical, tunable delay — not a documented figure.
 */
export function buildSendPlan(parts, { settleMs = DEFAULT_SETTLE_MS } = {}) {
  const list = (Array.isArray(parts) ? parts : [parts]).slice().sort((a, b) => a.part - b.part);
  const steps = list.flatMap(loadSteps);
  const ccs = list.flatMap(controlSteps);
  if (ccs.length > 0) steps.push({ type: 'wait', ms: settleMs, label: `Wait ${settleMs} ms` }, ...ccs);
  return steps;
}
