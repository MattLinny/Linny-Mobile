import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  performancePartBlock,
  zoneSettingBlock,
  arpeggioPartBlock,
  partParamAddress,
  PART_PARAMS,
  bankLsb,
  partChannel,
  BLOCK,
  BANK_SELECT,
  partBlock,
  awm2ElementBlock,
  fmOperatorBlock,
  drumKeyBlock,
  motionSeqLaneBlock,
  scenePartBlock,
  SYSTEM_PARAMS,
  PERFORMANCE_COMMON_PARAMS,
  MIDI_IO_MODE,
  systemParamAddress,
  performanceCommonAddress,
  CC,
  CENTERED_CCS,
} from '../js/modx-map.js';

test('Part-indexed blocks follow 31 0p 00 / 31 5p 00 / 31 6p 00', () => {
  assert.deepEqual(performancePartBlock(0), [0x31, 0x00, 0x00]);
  assert.deepEqual(performancePartBlock(15), [0x31, 0x0f, 0x00]);
  assert.deepEqual(zoneSettingBlock(0), [0x31, 0x50, 0x00]);
  assert.deepEqual(zoneSettingBlock(9), [0x31, 0x59, 0x00]);
  assert.deepEqual(arpeggioPartBlock(15), [0x31, 0x6f, 0x00]);
});

test('Part-indexed blocks reject parts outside 0–15', () => {
  for (const bad of [-1, 16, 1.5, '3', undefined]) {
    assert.throws(() => performancePartBlock(bad), RangeError);
  }
});

test('Performance-level base addresses match the Data List values', () => {
  assert.deepEqual(BLOCK.SYSTEM, [0x00, 0x00, 0x00]);
  assert.deepEqual(BLOCK.PERFORMANCE_COMMON, [0x30, 0x40, 0x00]);
  assert.deepEqual(BLOCK.PERFORMANCE_REVERB.slice(0, 2), [0x30, 0x41]);
  assert.deepEqual(BLOCK.PERFORMANCE_VARIATION.slice(0, 2), [0x30, 0x42]);
  assert.deepEqual(BLOCK.PERFORMANCE_MASTER_EQ.slice(0, 2), [0x30, 0x45]);
  assert.deepEqual(BLOCK.PERFORMANCE_ARPEGGIO_COMMON.slice(0, 2), [0x30, 0x47]);
  assert.deepEqual(BLOCK.PERFORMANCE_SCENE_COMMON.slice(0, 2), [0x30, 0x4c]);
  assert.deepEqual(BLOCK.BULK_HEADER, [0x0e, 0x00, 0x00]);
  assert.deepEqual(BLOCK.BULK_FOOTER, [0x0f, 0x00, 0x00]);
});

test('unverified Part parameter offsets refuse to produce an address', () => {
  for (const key of Object.keys(PART_PARAMS)) {
    assert.equal(PART_PARAMS[key].offset, null, `${key} must stay null until verified`);
    assert.throws(() => partParamAddress(0, key), /no verified address/);
  }
  assert.throws(() => partParamAddress(0, 'NOT_A_PARAM'), RangeError);
});

test('Bank Select LSB: Preset 1–32 → 0–31, User 1–5 → 32–36, Library 1–40 → 40–79', () => {
  assert.equal(bankLsb('preset', 1), 0);
  assert.equal(bankLsb('preset', 32), 31);
  assert.equal(bankLsb('user', 1), 32);
  assert.equal(bankLsb('user', 5), 36);
  assert.equal(bankLsb('library', 1), 40);
  assert.equal(bankLsb('library', 40), 79);
});

test('Bank Select LSB rejects out-of-range banks', () => {
  assert.throws(() => bankLsb('preset', 0), RangeError);
  assert.throws(() => bankLsb('preset', 33), RangeError);
  assert.throws(() => bankLsb('user', 6), RangeError);
  assert.throws(() => bankLsb('library', 41), RangeError);
  assert.throws(() => bankLsb('rom', 1), RangeError);
});

test('Part n receives on channel n (zero-based nibble in Multi mode)', () => {
  assert.equal(partChannel(0), 0);
  assert.equal(partChannel(15), 15);
  assert.throws(() => partChannel(16), RangeError);
});

test('CC numbers and the centred set', () => {
  assert.deepEqual(
    [CC.VOLUME, CC.PAN, CC.EXPRESSION, CC.REVERB_SEND, CC.VARIATION_SEND],
    [7, 10, 11, 91, 94],
  );
  assert.deepEqual([...CENTERED_CCS].sort((a, b) => a - b), [71, 72, 73, 74, 75]);
});

test('all Part-indexed blocks follow the Parameter Base Address table (p.191)', () => {
  assert.deepEqual(partBlock('MOTION_SEQ_PART_LANE', 3), [0x31, 0x13, 0x00]);
  assert.deepEqual(partBlock('INSERTION_A', 4), [0x31, 0x24, 0x00]);
  assert.deepEqual(partBlock('INSERTION_B', 5), [0x31, 0x35, 0x00]);
  assert.deepEqual(partBlock('LFO', 15), [0x31, 0x4f, 0x00]);
  assert.deepEqual(partBlock('ASSIGNABLE_KNOB_NAME', 2), [0x37, 0x02, 0x00]);
  assert.deepEqual(partBlock('CONTROLLER_1_13', 2), [0x38, 0x02, 0x00]);
  assert.deepEqual(partBlock('CONTROLLER_14_16', 2), [0x38, 0x12, 0x00]);
  assert.deepEqual(partBlock('FM_COMMON', 7), [0x48, 0x07, 0x00]);
  assert.throws(() => partBlock('NOPE', 0), RangeError);
});

test('element / operator / key / lane / scene blocks pack their two indices', () => {
  assert.deepEqual(awm2ElementBlock(1, 3, 2), [0x41, 0x23, 0x00]); // 41 ep 00
  assert.deepEqual(awm2ElementBlock(2, 15, 7), [0x42, 0x7f, 0x00]); // 42 ep 00
  assert.deepEqual(fmOperatorBlock(1, 5), [0x49, 0x51, 0x00]); // 49 op 00
  assert.deepEqual(drumKeyBlock(2, 72), [0x52, 0x48, 0x00]); // 5p kk 00 — Part is in the high byte
  assert.deepEqual(motionSeqLaneBlock(1, 3, 4), [0x32, 0x34, 0x00]); // 32 sp 00
  assert.deepEqual(motionSeqLaneBlock(4, 0, 15), [0x35, 0x0f, 0x00]);
  assert.deepEqual(scenePartBlock(7, 9), [0x36, 0x79, 0x00]); // 36 cp 00
  assert.throws(() => awm2ElementBlock(3, 0, 0), RangeError);
  assert.throws(() => awm2ElementBlock(1, 0, 8), RangeError);
  assert.throws(() => fmOperatorBlock(0, 8), RangeError);
  assert.throws(() => drumKeyBlock(0, 73), RangeError);
  assert.throws(() => motionSeqLaneBlock(0, 0, 0), RangeError);
  assert.throws(() => scenePartBlock(8, 0), RangeError);
});

test('System parameters (p.194)', () => {
  assert.deepEqual(systemParamAddress('KEYBOARD_TRANSPOSE'), [0x00, 0x00, 0x07]);
  assert.deepEqual(systemParamAddress('KEYBOARD_OCTAVE_SHIFT'), [0x00, 0x00, 0x08]);
  assert.deepEqual(systemParamAddress('MIDI_IO_MODE'), [0x00, 0x00, 0x30]);
  assert.deepEqual(systemParamAddress('MIDI_IO_CHANNEL'), [0x00, 0x00, 0x31]);
  assert.deepEqual(systemParamAddress('TONE_GENERATOR_NOTE_SHIFT'), [0x00, 0x00, 0x01]);
  assert.equal(MIDI_IO_MODE.MULTI, 0);
  assert.equal(MIDI_IO_MODE.SINGLE, 1);
  // Transpose 0x35–0x4B around centre 0x40 is −11…+11; octave 0x3D–0x43 is −3…+3.
  assert.equal(SYSTEM_PARAMS.KEYBOARD_TRANSPOSE.min - SYSTEM_PARAMS.KEYBOARD_TRANSPOSE.default, -11);
  assert.equal(SYSTEM_PARAMS.KEYBOARD_TRANSPOSE.max - SYSTEM_PARAMS.KEYBOARD_TRANSPOSE.default, 11);
  assert.equal(SYSTEM_PARAMS.KEYBOARD_OCTAVE_SHIFT.min - SYSTEM_PARAMS.KEYBOARD_OCTAVE_SHIFT.default, -3);
  assert.equal(SYSTEM_PARAMS.KEYBOARD_OCTAVE_SHIFT.max - SYSTEM_PARAMS.KEYBOARD_OCTAVE_SHIFT.default, 3);
  assert.throws(() => systemParamAddress('NOPE'), RangeError);
});

test('Performance Common parameters (p.197)', () => {
  assert.deepEqual(performanceCommonAddress('NAME'), [0x30, 0x40, 0x00]);
  assert.deepEqual(performanceCommonAddress('PAN'), [0x30, 0x40, 0x1f]);
  assert.deepEqual(performanceCommonAddress('VOLUME'), [0x30, 0x40, 0x38]);
  assert.equal(PERFORMANCE_COMMON_PARAMS.NAME.length, 20);
  assert.throws(() => performanceCommonAddress('NOPE'), RangeError);
});

test('Bank Select MSBs (pp.187, 190–191)', () => {
  assert.equal(BANK_SELECT.SINGLE_PART_MSB, 0x3f);
  assert.equal(BANK_SELECT.MULTI_PART_MSB, 0x40);
  assert.equal(BANK_SELECT.LIVE_SET_MSB, 0x3e);
});

import { REVERB_PARAMS, VARIATION_PARAMS, reverbParamAddress, variationParamAddress, bankFromLsb } from '../js/modx-map.js';

test('Reverb and Variation level / pan / switch addresses (p.198)', () => {
  assert.deepEqual(reverbParamAddress('RETURN'), [0x30, 0x41, 0x44]);
  assert.deepEqual(reverbParamAddress('PAN'), [0x30, 0x41, 0x45]);
  assert.deepEqual(reverbParamAddress('SWITCH'), [0x30, 0x41, 0x46]);
  assert.deepEqual(variationParamAddress('RETURN'), [0x30, 0x42, 0x44]);
  assert.deepEqual(variationParamAddress('PAN'), [0x30, 0x42, 0x45]);
  assert.deepEqual(variationParamAddress('SEND_TO_REVERB'), [0x30, 0x42, 0x46]);
  assert.deepEqual(variationParamAddress('SWITCH'), [0x30, 0x42, 0x47]);
  assert.equal(REVERB_PARAMS.PAN.min, 1);
  assert.equal(VARIATION_PARAMS.SWITCH.max, 1);
  assert.throws(() => reverbParamAddress('TYPE'), RangeError);
  assert.throws(() => variationParamAddress('NOPE'), RangeError);
});

test('bankFromLsb inverts bankLsb and rejects reserved LSBs', () => {
  for (const [type, number] of [['preset', 1], ['preset', 32], ['user', 1], ['user', 5], ['library', 1], ['library', 40]]) {
    assert.deepEqual(bankFromLsb(bankLsb(type, number)), { type, number });
  }
  for (const lsb of [37, 38, 39, 80, 127, -1, 1.5]) assert.equal(bankFromLsb(lsb), null, `LSB ${lsb}`);
});
