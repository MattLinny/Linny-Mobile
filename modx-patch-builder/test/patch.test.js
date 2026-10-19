import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createPatch, createPart, normalizePatch, normalizePart, buildSendPlan, PatchError } from '../js/patch.js';

const midiBytes = (plan) => plan.filter((s) => s.type === 'midi').map((s) => s.bytes);

test('createPatch gives two parts with no controls set', () => {
  const p = createPatch('Piano + Pad');
  assert.equal(p.name, 'Piano + Pad');
  assert.deepEqual(p.parts.map((x) => x.part), [0, 1]);
  assert.ok(Object.values(p.parts[0].controls).every((v) => v === null));
  assert.doesNotThrow(() => normalizePatch(p));
});

test('send plan loads a single-Part Performance: Bank MSB 63, LSB, then Program Change, on the Part channel', () => {
  const part = createPart(2);
  part.bank = { type: 'user', number: 3 }; // LSB 34
  part.program = 9;
  assert.deepEqual(midiBytes(buildSendPlan([part])), [
    [0xb2, 0, 63],
    [0xb2, 32, 34],
    [0xc2, 9],
  ]);
});

test('send plan with no controls has no wait step', () => {
  const plan = buildSendPlan([createPart(0)]);
  assert.equal(plan.length, 3);
  assert.ok(plan.every((s) => s.type === 'midi'));
});

test('send plan loads every Part first, waits, then sends controls', () => {
  const a = createPart(0);
  a.controls.volume = 100;
  const b = createPart(1);
  b.bank = { type: 'library', number: 2 }; // LSB 41
  b.controls.cutoff = 70;
  b.controls.reverb = 20;

  const plan = buildSendPlan([b, a], { settleMs: 123 }); // order of input must not matter

  const kinds = plan.map((s) => s.type);
  assert.deepEqual(kinds, ['midi', 'midi', 'midi', 'midi', 'midi', 'midi', 'wait', 'midi', 'midi', 'midi']);
  assert.equal(plan[6].ms, 123);
  assert.deepEqual(midiBytes(plan), [
    [0xb0, 0, 63], [0xb0, 32, 0], [0xc0, 0],
    [0xb1, 0, 63], [0xb1, 32, 41], [0xc1, 0],
    [0xb0, 7, 100], // Part 1 volume
    [0xb1, 91, 20], // Part 2 reverb send (strip controls are sent before tone controls)
    [0xb1, 74, 70], // Part 2 cutoff
  ]);
});

test('send plan skips controls that are null but keeps 0 and 64', () => {
  const p = createPart(0);
  p.controls.volume = 0;
  p.controls.resonance = 64;
  const ccs = midiBytes(buildSendPlan([p])).slice(3);
  assert.deepEqual(ccs, [[0xb0, 7, 0], [0xb0, 71, 64]]);
});

test('every control maps to the documented CC number', () => {
  const p = createPart(0);
  for (const k of Object.keys(p.controls)) p.controls[k] = 1;
  const ccNumbers = midiBytes(buildSendPlan([p])).slice(3).map((b) => b[1]);
  assert.deepEqual(ccNumbers, [7, 10, 91, 94, 11, 74, 71, 73, 75, 72]);
});

test('normalizePart rejects out-of-range values', () => {
  const ok = createPart(0);
  const bad = (mutate) => {
    const p = structuredClone(ok);
    mutate(p);
    assert.throws(() => normalizePart(p), PatchError);
  };
  bad((p) => (p.part = 16));
  bad((p) => (p.program = 128));
  bad((p) => (p.bank = { type: 'preset', number: 33 }));
  bad((p) => (p.bank = { type: 'rom', number: 1 }));
  bad((p) => (p.controls.volume = 200));
  bad((p) => (p.controls.pan = 1.5));
});

test('normalizePatch rejects duplicate or missing parts and fills defaults', () => {
  const p = createPatch('x');
  assert.throws(() => normalizePatch({ ...p, parts: [] }), PatchError);
  assert.throws(() => normalizePatch({ ...p, parts: [p.parts[0], p.parts[0]] }), /twice/);
  assert.throws(() => normalizePatch({ ...p, name: 5 }), PatchError);
  assert.throws(() => normalizePatch(null), PatchError);

  const { id, ...noId } = p;
  const fixed = normalizePatch({ ...noId, name: '   ' });
  assert.ok(fixed.id);
  assert.equal(fixed.name, 'Untitled');
});

test('normalizePatch drops unknown fields and sorts parts', () => {
  const p = createPatch('x');
  const out = normalizePatch({ ...p, extra: 1, parts: [{ ...p.parts[1], junk: true }, p.parts[0]] });
  assert.equal('extra' in out, false);
  assert.equal('junk' in out.parts[0], false);
  assert.deepEqual(out.parts.map((x) => x.part), [0, 1]);
});

// --- effects and sets -------------------------------------------------------------

import { buildFxSteps, createFx, normalizeFx, normalizeSound, FX_UNITS } from '../js/patch.js';

test('createPatch has a set and an all-null fx block', () => {
  const p = createPatch('x');
  assert.equal(p.set, '');
  assert.equal(p.fx.reverb.on, null);
  assert.equal(p.fx.variation.toReverb, null);
  assert.deepEqual(Object.keys(p.fx), ['reverb', 'variation']);
});

test('fx steps are Parameter Changes to the verified Reverb / Variation addresses (p.198)', () => {
  const fx = createFx();
  fx.reverb.on = true;
  fx.reverb.return = 80;
  fx.reverb.pan = 64;
  fx.variation.on = false;
  fx.variation.return = 10;
  fx.variation.toReverb = 25;
  const bytes = buildFxSteps(fx, 2).map((s) => s.bytes);
  const pc = (addr, value) => [0xf0, 0x43, 0x12, 0x7f, 0x1c, 0x07, ...addr, value, 0xf7];
  assert.deepEqual(bytes, [
    pc([0x30, 0x41, 0x46], 1), // Reverb switch on
    pc([0x30, 0x41, 0x44], 80), // Reverb return
    pc([0x30, 0x41, 0x45], 64), // Reverb pan
    pc([0x30, 0x42, 0x47], 0), // Variation switch off
    pc([0x30, 0x42, 0x44], 10), // Variation return
    pc([0x30, 0x42, 0x46], 25), // Variation → reverb
  ]);
});

test('fx is only sent when requested, and after the settle wait', () => {
  const p = createPart(0);
  const fx = createFx();
  fx.reverb.return = 50;
  assert.equal(buildSendPlan([p]).length, 3, 'no fx option → no fx steps');
  const plan = buildSendPlan([p], { fx, settleMs: 77 });
  assert.deepEqual(plan.map((s) => s.type), ['midi', 'midi', 'midi', 'wait', 'midi']);
  assert.equal(plan[3].ms, 77);
  assert.equal(plan[4].bytes[0], 0xf0);
  assert.equal(buildSendPlan([p], { fx: createFx() }).length, 3, 'all-null fx adds nothing');
});

test('normalizeFx validates ranges and defaults old patches', () => {
  assert.deepEqual(normalizeFx(undefined), createFx());
  assert.throws(() => normalizeFx({ reverb: { pan: 0 } }), PatchError, 'pan min is 1');
  assert.throws(() => normalizeFx({ reverb: { return: 128 } }), PatchError);
  assert.throws(() => normalizeFx({ reverb: { on: 1 } }), PatchError);
  assert.equal(normalizeFx({ variation: { on: false } }).variation.on, false);
  assert.equal(FX_UNITS.length, 2);
});

test('normalizePatch keeps the set name trimmed', () => {
  const p = createPatch('x');
  assert.equal(normalizePatch({ ...p, set: '  Sunday  ' }).set, 'Sunday');
  assert.equal(normalizePatch({ ...p, set: 5 }).set, '');
});

test('normalizeSound', () => {
  const ok = normalizeSound({ name: ' Grand ', category: 'Piano', bank: { type: 'library', number: 2 }, program: 9 });
  assert.deepEqual(ok, { name: 'Grand', category: 'Piano', bank: { type: 'library', number: 2 }, program: 9 });
  assert.throws(() => normalizeSound(null), PatchError);
  assert.throws(() => normalizeSound({ name: 'x', bank: { type: 'user', number: 9 }, program: 0 }), PatchError);
});
