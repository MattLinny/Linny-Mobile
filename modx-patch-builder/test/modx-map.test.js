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
