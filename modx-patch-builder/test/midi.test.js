import { test } from 'node:test';
import assert from 'node:assert/strict';
import { controlChange, programChange, noteOn, noteOff, allNotesOff, allSoundOff, ModxMidi } from '../js/midi.js';

test('channel message builders', () => {
  assert.deepEqual(controlChange(0, 7, 100), [0xb0, 7, 100]);
  assert.deepEqual(controlChange(15, 74, 64), [0xbf, 74, 64]);
  assert.deepEqual(programChange(2, 127), [0xc2, 127]);
  assert.deepEqual(noteOn(1, 60), [0x91, 60, 100]);
  assert.deepEqual(noteOn(1, 60, 1), [0x91, 60, 1]);
  assert.deepEqual(noteOff(1, 60), [0x81, 60, 0]);
  assert.deepEqual(allNotesOff(3), [0xb3, 123, 0]);
  assert.deepEqual(allSoundOff(3), [0xb3, 120, 0]); // also silences held and keyboard-played notes (p.188)
});

test('channel message builders validate their arguments', () => {
  assert.throws(() => controlChange(16, 7, 0), RangeError);
  assert.throws(() => controlChange(-1, 7, 0), RangeError);
  assert.throws(() => controlChange(0, 128, 0), RangeError);
  assert.throws(() => controlChange(0, 7, 128), RangeError);
  assert.throws(() => programChange(0, 128), RangeError);
  assert.throws(() => noteOn(0, 60, 128), RangeError);
  assert.throws(() => noteOff(0, 1.5), RangeError);
});

// A minimal stand-in for MIDIAccess.
function fakeAccess({ outputs = [], inputs = [] } = {}) {
  const sent = [];
  const mk = (id, name) => ({ id, name, send: (b) => sent.push(Array.from(b)), onmidimessage: null });
  const access = {
    outputs: new Map(outputs.map(([id, name]) => [id, mk(id, name)])),
    inputs: new Map(inputs.map(([id, name]) => [id, mk(id, name)])),
    onstatechange: null,
  };
  return { access, sent };
}

test('connect requests SysEx access and auto-selects a MODX port', async () => {
  const { access } = fakeAccess({
    outputs: [['o1', 'Other synth'], ['o2', 'MODX-1 MIDI']],
    inputs: [['i1', 'MODX-1 MIDI']],
  });
  let requested;
  const midi = new ModxMidi({ requestMIDIAccess: async (opts) => ((requested = opts), access) });
  await midi.connect();
  assert.deepEqual(requested, { sysex: true });
  assert.equal(midi.output.id, 'o2');
  assert.equal(midi.input.id, 'i1');
});

test('send writes to the selected output and emits an "out" message event', async () => {
  const { access, sent } = fakeAccess({ outputs: [['o1', 'MODX']] });
  const midi = new ModxMidi({ requestMIDIAccess: async () => access });
  await midi.connect();
  const events = [];
  midi.addEventListener('message', (e) => events.push(e.detail));

  midi.send([0xb0, 7, 100]);
  midi.sendParameterRequest([0x31, 0x00, 0x00]);

  assert.deepEqual(sent[0], [0xb0, 7, 100]);
  assert.deepEqual(sent[1], [0xf0, 0x43, 0x30, 0x7f, 0x1c, 0x07, 0x31, 0, 0, 0xf7]);
  assert.equal(events[0].direction, 'out');
  assert.equal(events[1].parsed.kind, 'parameterRequest');
});

test('device number is applied to SysEx sent through the wrapper', async () => {
  const { access, sent } = fakeAccess({ outputs: [['o1', 'MODX']] });
  const midi = new ModxMidi({ requestMIDIAccess: async () => access });
  await midi.connect();
  midi.deviceNumber = 3;
  midi.sendDumpRequest([0x0e, 0, 0]);
  assert.equal(sent[0][2], 0x23);
});

test('send without an output throws a clear error', () => {
  const midi = new ModxMidi({ requestMIDIAccess: async () => ({}) });
  assert.throws(() => midi.send([0xb0, 7, 1]), /No MIDI output/);
});

test('incoming messages are reported with parsed SysEx', async () => {
  const { access } = fakeAccess({ inputs: [['i1', 'MODX']] });
  const midi = new ModxMidi({ requestMIDIAccess: async () => access });
  await midi.connect();
  const events = [];
  midi.addEventListener('message', (e) => events.push(e.detail));

  access.inputs.get('i1').onmidimessage({ data: new Uint8Array([0xf0, 0x43, 0x10, 0x7f, 0x1c, 0x07, 0x31, 0, 0x17, 0x01, 0xf7]) });
  access.inputs.get('i1').onmidimessage({ data: new Uint8Array([0x90, 60, 64]) });

  assert.equal(events[0].direction, 'in');
  assert.equal(events[0].parsed.kind, 'parameterChange');
  assert.equal(events[1].parsed, null);
});

test('runPlan sends midi steps in order, waits, and reports progress', async () => {
  const { access, sent } = fakeAccess({ outputs: [['o1', 'MODX']] });
  const midi = new ModxMidi({ requestMIDIAccess: async () => access });
  await midi.connect();
  const seen = [];
  const t0 = Date.now();
  await midi.runPlan(
    [
      { type: 'midi', bytes: [0xb0, 0, 63] },
      { type: 'wait', ms: 30 },
      { type: 'midi', bytes: [0xb0, 7, 100] },
    ],
    { onStep: (s, i, n) => seen.push([s.type, i, n]) },
  );
  assert.deepEqual(sent, [[0xb0, 0, 63], [0xb0, 7, 100]]);
  assert.deepEqual(seen, [['midi', 0, 3], ['wait', 1, 3], ['midi', 2, 3]]);
  assert.ok(Date.now() - t0 >= 25);
});

test('runPlan can be aborted', async () => {
  const { access, sent } = fakeAccess({ outputs: [['o1', 'MODX']] });
  const midi = new ModxMidi({ requestMIDIAccess: async () => access });
  await midi.connect();
  const ctl = new AbortController();
  const run = midi.runPlan(
    [{ type: 'midi', bytes: [0xb0, 0, 63] }, { type: 'wait', ms: 1000 }, { type: 'midi', bytes: [0xb0, 7, 1] }],
    { signal: ctl.signal },
  );
  setTimeout(() => ctl.abort(), 20);
  await assert.rejects(run, { name: 'AbortError' });
  assert.deepEqual(sent, [[0xb0, 0, 63]]);
});
