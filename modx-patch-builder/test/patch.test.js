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
    [0xb1, 74, 70], // Part 2 cutoff
    [0xb1, 91, 20], // Part 2 reverb send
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
  assert.deepEqual(ccNumbers, [7, 10, 11, 74, 71, 73, 75, 72, 91, 94]);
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
