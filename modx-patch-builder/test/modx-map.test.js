import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  performancePartBlock,
  zoneSettingBlock,
  arpeggioPartBlock,
  partParamAddress,
  zoneParamAddress,
  noteName,
  KEYBOARD_PART_COUNT,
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

test('Performance Part parameter addresses (p.207)', () => {
  assert.deepEqual(partParamAddress(0, 'PART_SWITCH'), [0x31, 0x00, 0x16]);
  assert.deepEqual(partParamAddress(0, 'KEYBOARD_CONTROL'), [0x31, 0x00, 0x17]);
  assert.deepEqual(partParamAddress(5, 'KEYBOARD_CONTROL'), [0x31, 0x05, 0x17]);
  assert.deepEqual(partParamAddress(0, 'MUTE_SWITCH'), [0x31, 0x00, 0x18]);
  assert.deepEqual(partParamAddress(3, 'NOTE_LIMIT_LOW'), [0x31, 0x03, 0x1e]);
  assert.deepEqual(partParamAddress(3, 'NOTE_LIMIT_HIGH'), [0x31, 0x03, 0x1f]);
  assert.deepEqual(partParamAddress(15, 'VOLUME'), [0x31, 0x0f, 0x24]);
  assert.deepEqual(partParamAddress(1, 'PAN'), [0x31, 0x01, 0x25]);
  assert.deepEqual(partParamAddress(1, 'REVERB_SEND'), [0x31, 0x01, 0x29]);
  assert.deepEqual(partParamAddress(1, 'VARIATION_SEND'), [0x31, 0x01, 0x2a]);
  assert.deepEqual(partParamAddress(1, 'NOTE_SHIFT'), [0x31, 0x01, 0x2d]);
  assert.throws(() => partParamAddress(16, 'VOLUME'), RangeError);
  assert.throws(() => partParamAddress(0, 'NOPE'), RangeError);
});

test('Part parameter ranges: note shift is 0x40 ± 24, only Parts 1–8 take keyboard control', () => {
  assert.equal(PART_PARAMS.NOTE_SHIFT.min, 0x40 - 24);
  assert.equal(PART_PARAMS.NOTE_SHIFT.max, 0x40 + 24);
  assert.equal(PART_PARAMS.NOTE_SHIFT.default, 0x40);
  assert.equal(PART_PARAMS.NOTE_LIMIT_HIGH.default, 0x7f);
  assert.equal(KEYBOARD_PART_COUNT, 8);
});

test('Zone Setting parameter addresses (p.210)', () => {
  assert.deepEqual(zoneParamAddress(0, 'ZONE_SWITCH'), [0x31, 0x50, 0x00]);
  assert.deepEqual(zoneParamAddress(2, 'ZONE_TRANSPOSE'), [0x31, 0x52, 0x03]);
  assert.deepEqual(zoneParamAddress(2, 'NOTE_LIMIT_HIGH'), [0x31, 0x52, 0x05]);
  assert.deepEqual(zoneParamAddress(2, 'ZONE_INTERNAL_SWITCH'), [0x31, 0x52, 0x06]);
  assert.throws(() => zoneParamAddress(0, 'NOPE'), RangeError);
});

test('note names follow the Data List: C-2 = 0, C3 = 60, G8 = 127', () => {
  assert.equal(noteName(0), 'C-2');
  assert.equal(noteName(21), 'A-1');
  assert.equal(noteName(60), 'C3');
  assert.equal(noteName(61), 'C#3');
  assert.equal(noteName(127), 'G8');
  assert.throws(() => noteName(128), RangeError);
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

import {
  BULK_BLOCK_SIZES,
  BULK_HEADER,
  findBulkBlock,
  performanceEditBufferPartHeader,
  performanceBulkHeader,
} from '../js/modx-map.js';

test('Bulk Dump Block sizes match the decimal and hex columns of p.192', () => {
  const rows = { PERFORMANCE_COMMON: 0x5e, PERFORMANCE_REVERB: 0x47, PERFORMANCE_VARIATION: 0x48, PERFORMANCE_MASTER_EQ: 0x15,
    PERFORMANCE_SCENE_COMMON: 0x80, PERFORMANCE_PART: 0x79, INSERTION_A: 0x44, LFO: 0x27, ZONE_SETTING: 0x11,
    ARPEGGIO_PART: 0x5c, CONTROLLER_1_13: 0x75, CONTROLLER_14_16: 0x1b, SYSTEM: 0x3c, AWM2_ELEMENT_GROUP_1: 0x67,
    AWM2_ELEMENT_GROUP_2: 0x46, DRUM_KEY: 0x2f, FM_COMMON: 0x56, SCENE_PART: 0x1a, MOTION_SEQ_LANE_SEQUENCE: 0x32 };
  for (const [name, hex] of Object.entries(rows)) assert.equal(BULK_BLOCK_SIZES[name], hex, name);
});

test('findBulkBlock identifies fixed and Part-indexed blocks', () => {
  assert.deepEqual(findBulkBlock([0x30, 0x40, 0x00]), { name: 'PERFORMANCE_COMMON', size: 94 });
  assert.deepEqual(findBulkBlock([0x30, 0x41, 0x00]), { name: 'PERFORMANCE_REVERB', size: 71 });
  assert.deepEqual(findBulkBlock([0x31, 0x05, 0x00]), { name: 'PERFORMANCE_PART', size: 121 });
  assert.deepEqual(findBulkBlock([0x31, 0x5f, 0x00]), { name: 'ZONE_SETTING', size: 17 });
  assert.deepEqual(findBulkBlock([0x41, 0x23, 0x00]), { name: 'AWM2_ELEMENT_GROUP_1', size: 103 });
  assert.deepEqual(findBulkBlock([0x42, 0x23, 0x00]), { name: 'AWM2_ELEMENT_GROUP_2', size: 70 });
  assert.deepEqual(findBulkBlock([0x52, 0x10, 0x00]), { name: 'DRUM_KEY', size: 47 });
  assert.deepEqual(findBulkBlock([0x33, 0x25, 0x00]), { name: 'MOTION_SEQ_LANE_SEQUENCE', size: 50 });
  assert.equal(findBulkBlock([0x31, 0x05, 0x01]), null, 'only block tops, not interior offsets');
  assert.equal(findBulkBlock([0x7a, 0x00, 0x00]), null);
});

test('Bulk Header addresses (pp.192–193)', () => {
  assert.deepEqual(BULK_HEADER.PERFORMANCE_EDIT_BUFFER, [0x0e, 0x25, 0x00]);
  assert.deepEqual(BULK_HEADER.PERFORMANCE_EDIT_BUFFER_COMMON, [0x0e, 0x53, 0x00]);
  assert.deepEqual(BULK_HEADER.CURVE_EDIT_BUFFER, [0x0e, 0x50, 0x00]);
  assert.deepEqual(BULK_HEADER.LIVE_SET_EDIT_BUFFER, [0x0e, 0x51, 0x00]);
  assert.deepEqual(performanceEditBufferPartHeader(3), [0x0e, 0x52, 0x03]);
  assert.deepEqual(performanceBulkHeader('preset', 1, 0), [0x0e, 0x00, 0x00]);
  assert.deepEqual(performanceBulkHeader('preset', 32, 127), [0x0e, 0x1f, 0x7f]);
  assert.deepEqual(performanceBulkHeader('user', 1, 5), [0x0e, 0x20, 0x05]);
  assert.deepEqual(performanceBulkHeader('library', 40, 0), [0x0e, 0x4f, 0x00]);
  assert.throws(() => performanceBulkHeader('preset', 1, 128), RangeError);
  assert.throws(() => performanceEditBufferPartHeader(16), RangeError);
});

import { IDENTITY } from '../js/modx-map.js';

test('System receive / transmit switches and MIDI IN/OUT (p.194)', () => {
  assert.deepEqual(systemParamAddress('RECEIVE_TRANSMIT_BANK_SELECT'), [0x00, 0x00, 0x14]);
  assert.deepEqual(systemParamAddress('RECEIVE_TRANSMIT_PROGRAM_CHANGE'), [0x00, 0x00, 0x15]);
  assert.deepEqual(systemParamAddress('MIDI_IN_OUT'), [0x00, 0x00, 0x18]);
  assert.equal(SYSTEM_PARAMS.MIDI_IN_OUT.default, 0, 'defaults to MIDI (DIN), USB must be chosen');
  assert.equal(SYSTEM_PARAMS.RECEIVE_TRANSMIT_BANK_SELECT.default, 1);
});

test('Channel Mode CCs and identity families', () => {
  assert.equal(CC.ALL_SOUND_OFF, 0x78);
  assert.equal(CC.ALL_NOTES_OFF, 0x7b);
  assert.deepEqual(IDENTITY.FAMILIES.MODX8, [0x58, 0x06]);
});
