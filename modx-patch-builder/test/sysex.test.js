import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildParameterChange,
  buildParameterRequest,
  buildDumpRequest,
  buildBulkDump,
  bulkDumpChecksum,
  bulkByteCount,
  CHECKSUM_RULES,
  BUILD_CHECKSUM_RULE,
  parseSysex,
  toHex,
  fromHex,
} from '../js/sysex.js';

// Expected bytes below are written out by hand from the Data List formats, not produced by
// the code under test.

test('Parameter Change: F0 43 1n 7F 1C 07 aH aM aL dd F7', () => {
  assert.deepEqual(
    buildParameterChange(0, [0x31, 0x00, 0x17], [0x01]),
    [0xf0, 0x43, 0x10, 0x7f, 0x1c, 0x07, 0x31, 0x00, 0x17, 0x01, 0xf7],
  );
});

test('Parameter Change: device number goes in the low nibble', () => {
  assert.equal(buildParameterChange(5, [0x30, 0x40, 0x00], [0x10])[2], 0x15);
  assert.equal(buildParameterChange(15, [0x30, 0x40, 0x00], [0x10])[2], 0x1f);
});

test('Parameter Change: multi-byte data is passed through in order', () => {
  assert.deepEqual(
    buildParameterChange(0, [0x31, 0x03, 0x10], [0x01, 0x7f, 0x00]),
    [0xf0, 0x43, 0x10, 0x7f, 0x1c, 0x07, 0x31, 0x03, 0x10, 0x01, 0x7f, 0x00, 0xf7],
  );
});

test('Parameter Request: F0 43 3n 7F 1C 07 aH aM aL F7', () => {
  assert.deepEqual(
    buildParameterRequest(2, [0x31, 0x00, 0x05]),
    [0xf0, 0x43, 0x32, 0x7f, 0x1c, 0x07, 0x31, 0x00, 0x05, 0xf7],
  );
});

test('Dump Request: F0 43 2n 7F 1C 07 aH aM aL F7', () => {
  assert.deepEqual(
    buildDumpRequest(0, [0x0e, 0x00, 0x00]),
    [0xf0, 0x43, 0x20, 0x7f, 0x1c, 0x07, 0x0e, 0x00, 0x00, 0xf7],
  );
});

test('Bulk Dump: layout, byte count and checksum for a small known case', () => {
  // byte count = 1 (model) + 3 (address) + 3 (data) = 7
  // sum = 0x07 + 0x0E + 0x00 + 0x00 + 0x01 + 0x02 + 0x03 = 27 → checksum = 128 − 27 = 101 = 0x65
  assert.deepEqual(
    buildBulkDump(0, [0x0e, 0x00, 0x00], [0x01, 0x02, 0x03]),
    [0xf0, 0x43, 0x00, 0x7f, 0x1c, 0x00, 0x07, 0x07, 0x0e, 0x00, 0x00, 0x01, 0x02, 0x03, 0x65, 0xf7],
  );
});

test('Bulk Dump: checksum is 0 when the sum wraps exactly to a multiple of 128', () => {
  // 0x07 + 0x30 + 0x40 + 0x00 = 119; one data byte of 9 brings the sum to exactly 128.
  assert.equal(bulkDumpChecksum([0x30, 0x40, 0x00], [0x09]), 0x00);
});

test('Bulk Dump: sum of model ID, address, data and checksum is 0 mod 128', () => {
  const address = [0x31, 0x05, 0x00];
  const data = Array.from({ length: 200 }, (_, i) => (i * 37 + 11) & 0x7f);
  const cs = bulkDumpChecksum(address, data);
  const total = [0x07, ...address, ...data, cs].reduce((a, b) => a + b, 0);
  assert.equal(total & 0x7f, 0);
  assert.ok(cs >= 0 && cs <= 0x7f);
});

test('Bulk Dump: byte count is split into two 7-bit bytes', () => {
  const data = new Array(200).fill(0x01); // count = 204 = 0b1_1001100 → MSB 1, LSB 76
  const msg = buildBulkDump(0, [0x0e, 0x00, 0x00], data);
  assert.equal(bulkByteCount(200), 204);
  assert.equal(msg[5], 0x01);
  assert.equal(msg[6], 0x4c);
});

test('Bulk Dump: refuses data that overflows the 14-bit byte count', () => {
  assert.throws(() => buildBulkDump(0, [0x0e, 0x00, 0x00], new Array(0x4000).fill(0)), RangeError);
});

test('validation: bad device number, address or data throws', () => {
  const addr = [0x31, 0x00, 0x00];
  assert.throws(() => buildParameterChange(16, addr, [1]), RangeError);
  assert.throws(() => buildParameterChange(-1, addr, [1]), RangeError);
  assert.throws(() => buildParameterChange(1.5, addr, [1]), RangeError);
  assert.throws(() => buildParameterChange(0, [0x31, 0x00], [1]), TypeError);
  assert.throws(() => buildParameterChange(0, [0x31, 0x80, 0x00], [1]), RangeError);
  assert.throws(() => buildParameterChange(0, addr, []), TypeError);
  assert.throws(() => buildParameterChange(0, addr, [0x80]), RangeError);
  assert.throws(() => buildParameterRequest(0, [1, 2, 3, 4]), TypeError);
  assert.throws(() => buildBulkDump(0, addr, [0xf7]), RangeError);
});

test('every built message is well-formed SysEx (F0 … F7, data bytes < 0x80)', () => {
  const addr = [0x31, 0x0a, 0x00];
  for (const msg of [
    buildParameterChange(3, addr, [0x00, 0x7f]),
    buildParameterRequest(3, addr),
    buildDumpRequest(3, addr),
    buildBulkDump(3, addr, [0, 1, 2, 3, 127]),
  ]) {
    assert.equal(msg[0], 0xf0);
    assert.equal(msg.at(-1), 0xf7);
    assert.ok(msg.slice(1, -1).every((b) => b < 0x80));
  }
});

test('parseSysex round-trips every message type', () => {
  const addr = [0x31, 0x02, 0x10];

  assert.deepEqual(parseSysex(buildParameterChange(4, addr, [0x20, 0x01])), {
    kind: 'parameterChange',
    deviceNumber: 4,
    address: addr,
    data: [0x20, 0x01],
  });
  assert.deepEqual(parseSysex(buildParameterRequest(1, addr)), {
    kind: 'parameterRequest',
    deviceNumber: 1,
    address: addr,
  });
  assert.deepEqual(parseSysex(buildDumpRequest(0, addr)), {
    kind: 'dumpRequest',
    deviceNumber: 0,
    address: addr,
  });

  const bulk = parseSysex(buildBulkDump(2, addr, [5, 6, 7, 8]));
  assert.equal(bulk.kind, 'bulkDump');
  assert.equal(bulk.deviceNumber, 2);
  assert.deepEqual(bulk.address, addr);
  assert.deepEqual(bulk.data, [5, 6, 7, 8]);
  assert.equal(bulk.byteCountOk, true);
  assert.equal(bulk.checksumOk, true);
});

test('parseSysex flags a corrupted bulk dump', () => {
  const msg = buildBulkDump(0, [0x0e, 0, 0], [1, 2, 3]);
  msg[msg.length - 2] ^= 0x01; // flip a checksum bit
  assert.equal(parseSysex(msg).checksumOk, false);

  const wrongCount = buildBulkDump(0, [0x0e, 0, 0], [1, 2, 3]);
  wrongCount[6] += 1;
  assert.equal(parseSysex(wrongCount).byteCountOk, false);
});

test('parseSysex rejects anything that is not a MODX message', () => {
  assert.equal(parseSysex([0xf0, 0x7e, 0x7f, 0x09, 0x01, 0xf7]).kind, 'unknown'); // GM mode on
  assert.equal(parseSysex([0xf0, 0x43, 0x10, 0x7f, 0x1c, 0x08, 0x31, 0, 0, 1, 0xf7]).kind, 'unknown'); // other model
  assert.equal(parseSysex([0x90, 0x3c, 0x40]).kind, 'unknown');
  assert.equal(parseSysex([]).kind, 'unknown');
});

test('toHex / fromHex', () => {
  assert.equal(toHex([0xf0, 0x43, 0x0a, 0xf7]), 'F0 43 0A F7');
  assert.deepEqual(fromHex('f0 43 0a  f7'), [0xf0, 0x43, 0x0a, 0xf7]);
  assert.deepEqual(fromHex('F0,43\n0A'), [0xf0, 0x43, 0x0a]);
  assert.throws(() => fromHex('F0 ZZ'), SyntaxError);
  assert.throws(() => fromHex('F0 123'), SyntaxError);
});

test('checksum rules: documented (Data List p.188) vs forum report differ once the byte count is not 7', () => {
  // 5 data bytes → byte count 1 + 3 + 5 = 9 (MSB 0, LSB 9).
  const address = [0x0e, 0x00, 0x00];
  const data = [1, 2, 3, 4, 5];
  // documented: 0 + 9 + 0x0E + 0 + 0 + 15 = 38 → 128 − 38 = 90
  // forum:      7     + 0x0E + 0 + 0 + 15 = 36 → 128 − 36 = 92
  assert.equal(bulkDumpChecksum(address, data, 'documented'), 90);
  assert.equal(bulkDumpChecksum(address, data, 'forum'), 92);
  assert.equal(BUILD_CHECKSUM_RULE, 'forum');
  assert.equal(bulkDumpChecksum(address, data), 92);
  assert.deepEqual(Object.keys(CHECKSUM_RULES).sort(), ['documented', 'forum']);
  assert.throws(() => bulkDumpChecksum(address, data, 'nope'), RangeError);
});

test('parseSysex reports which checksum rule(s) a bulk dump satisfies', () => {
  const address = [0x0e, 0x00, 0x00];
  const data = [1, 2, 3, 4, 5];
  const forum = buildBulkDump(0, address, data);
  assert.deepEqual(parseSysex(forum).checksumMatches, ['forum']);
  assert.equal(parseSysex(forum).checksumOk, true);

  // A dump from an instrument that follows the documented wording.
  const documented = [...forum];
  documented[documented.length - 2] = 90;
  const parsed = parseSysex(documented);
  assert.deepEqual(parsed.checksumMatches, ['documented']);
  assert.equal(parsed.checksumOk, false); // not what we build, but visibly a match for the other rule

  // Both rules agree when the byte count happens to be 7 (3 data bytes).
  assert.deepEqual(parseSysex(buildBulkDump(0, address, [1, 2, 3])).checksumMatches, ['documented', 'forum']);
});

import { BYTE_COUNT_RULES, BUILD_BYTE_COUNT_RULE } from '../js/sysex.js';

test('byte count rules: data only, address + data, model + address + data', () => {
  assert.deepEqual(Object.keys(BYTE_COUNT_RULES), ['dataOnly', 'addressAndData', 'modelAddressData']);
  assert.equal(bulkByteCount(94, 'dataOnly'), 94);
  assert.equal(bulkByteCount(94, 'addressAndData'), 97);
  assert.equal(bulkByteCount(94, 'modelAddressData'), 98);
  assert.equal(BUILD_BYTE_COUNT_RULE, 'modelAddressData');
  assert.equal(bulkByteCount(94), 98);
  assert.throws(() => bulkByteCount(1, 'nope'), RangeError);
});

test('parseSysex reports which byte count rule a bulk dump follows, and checks the block size', () => {
  const addr = [0x30, 0x40, 0x00]; // Performance Common = 94 bytes
  const data = new Array(94).fill(0x10);
  const built = buildBulkDump(0, addr, data);
  const p = parseSysex(built);
  assert.deepEqual(p.byteCountMatches, ['modelAddressData']);
  assert.equal(p.byteCountOk, true);
  assert.deepEqual(p.block, { name: 'PERFORMANCE_COMMON', size: 94, sizeOk: true });

  // A sender whose count field is just the data size (94 = 0x5E)
  const dataOnly = [...built];
  dataOnly[5] = 0;
  dataOnly[6] = 94;
  const q = parseSysex(dataOnly);
  assert.deepEqual(q.byteCountMatches, ['dataOnly']);
  assert.equal(q.byteCountOk, false);

  // Wrong amount of data for the block
  const short = parseSysex(buildBulkDump(0, addr, data.slice(0, 90)));
  assert.equal(short.block.sizeOk, false);
  // Unknown address → no block info
  assert.equal(parseSysex(buildBulkDump(0, [0x7a, 0, 0], [1, 2, 3])).block, null);
});

import { buildIdentityRequest, parseIdentityReply } from '../js/sysex.js';

test('Identity Request: F0 7E 0n 06 01 F7 (p.188)', () => {
  assert.deepEqual(buildIdentityRequest(), [0xf0, 0x7e, 0x00, 0x06, 0x01, 0xf7]);
  assert.deepEqual(buildIdentityRequest(5), [0xf0, 0x7e, 0x05, 0x06, 0x01, 0xf7]);
  assert.throws(() => buildIdentityRequest(16), RangeError);
  assert.deepEqual(parseSysex(buildIdentityRequest(3)), { kind: 'identityRequest', deviceNumber: 3 });
});

test('Identity Reply: model from the family code, version = 1 + mm / 10', () => {
  const reply = (dd1, dd2, mm) => [0xf0, 0x7e, 0x7f, 0x06, 0x02, 0x43, 0x00, 0x41, dd1, dd2, mm, 0x00, 0x00, 0x7f, 0xf7];
  assert.deepEqual(parseIdentityReply(reply(0x58, 0x06, 0)), { family: [0x58, 0x06], model: 'MODX8', version: 1 });
  assert.equal(parseIdentityReply(reply(0x57, 0x06, 0)).model, 'MODX7');
  assert.equal(parseIdentityReply(reply(0x56, 0x06, 0)).model, 'MODX6');
  assert.equal(parseIdentityReply(reply(0x58, 0x06, 5)).version, 1.5);
  assert.equal(parseIdentityReply(reply(0x01, 0x02, 0)).model, null, 'other Yamaha family');
  assert.deepEqual(parseSysex(reply(0x58, 0x06, 12)), { kind: 'identityReply', family: [0x58, 0x06], model: 'MODX8', version: 2.2 });
});

test('Identity Reply parser rejects other manufacturers and malformed data', () => {
  assert.equal(parseIdentityReply([0xf0, 0x7e, 0x7f, 0x06, 0x02, 0x41, 0x00, 0x41, 0x58, 0x06, 0x00, 0x00, 0x00, 0x7f, 0xf7]), null);
  assert.equal(parseIdentityReply([0xf0, 0x7e, 0x7f, 0x06, 0x01, 0xf7]), null);
  assert.equal(parseIdentityReply([]), null);
  assert.equal(parseSysex([0xf0, 0x7e, 0x7f, 0x06, 0x02, 0x43, 0x00, 0xf7]).kind, 'unknown');
});
