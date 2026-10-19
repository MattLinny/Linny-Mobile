// Pure SysEx builders / parsers for the Yamaha MODX. No DOM or Web MIDI access, so this
// module runs unchanged in the browser and under `node --test`.
//
// All builders return plain arrays of byte values (0x00–0xFF) including F0 and F7.
// `deviceNumber` is the raw `n` nibble (0–15) of the MIDI Device Number.

import { SYSEX, MESSAGE_TYPE, IDENTITY, findBulkBlock } from './modx-map.js';

const { START, END, YAMAHA_ID, GROUP_ID, MODEL_ID } = SYSEX;

const MAX_BYTE_COUNT = 0x3fff; // two 7-bit bytes

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

function assertDeviceNumber(n) {
  if (!Number.isInteger(n) || n < 0 || n > 0x0f) {
    throw new RangeError(`Device number must be an integer 0–15, got ${n}`);
  }
}

function assertDataByte(value, what) {
  if (!Number.isInteger(value) || value < 0 || value > 0x7f) {
    throw new RangeError(`${what} must be an integer 0x00–0x7F, got ${value}`);
  }
}

function assertAddress(address) {
  if (!Array.isArray(address) || address.length !== 3) {
    throw new TypeError('Address must be an array of 3 bytes [high, mid, low]');
  }
  address.forEach((b, i) => assertDataByte(b, `Address byte ${i}`));
}

function assertData(data) {
  if (!Array.isArray(data) || data.length === 0) {
    throw new TypeError('Data must be a non-empty array of bytes');
  }
  data.forEach((b, i) => assertDataByte(b, `Data byte ${i}`));
}

// ---------------------------------------------------------------------------
// Builders
// ---------------------------------------------------------------------------

function header(type, deviceNumber) {
  assertDeviceNumber(deviceNumber);
  return [START, YAMAHA_ID, (type << 4) | deviceNumber, ...GROUP_ID];
}

/** F0 43 1n 7F 1C 07 aH aM aL dd... F7 */
export function buildParameterChange(deviceNumber, address, data) {
  assertAddress(address);
  assertData(data);
  return [...header(MESSAGE_TYPE.PARAMETER_CHANGE, deviceNumber), MODEL_ID, ...address, ...data, END];
}

/** F0 43 3n 7F 1C 07 aH aM aL F7 */
export function buildParameterRequest(deviceNumber, address) {
  assertAddress(address);
  return [...header(MESSAGE_TYPE.PARAMETER_REQUEST, deviceNumber), MODEL_ID, ...address, END];
}

/** F0 43 2n 7F 1C 07 aH aM aL F7 */
export function buildDumpRequest(deviceNumber, address) {
  assertAddress(address);
  return [...header(MESSAGE_TYPE.DUMP_REQUEST, deviceNumber), MODEL_ID, ...address, END];
}

/**
 * Universal Identity Request, `F0 7E 0n 06 01 F7` (p.188). The MODX answers whatever `n` is
 * ("receives under omni").
 */
export function buildIdentityRequest(deviceNumber = 0) {
  assertDeviceNumber(deviceNumber);
  return [START, 0x7e, deviceNumber, 0x06, 0x01, END];
}

/**
 * Parse an Identity Reply (`F0 7E 7F 06 02 43 00 41 dd dd mm … F7`). Returns
 * `{ family, model, version }` — `model` is 'MODX6' / 'MODX7' / 'MODX8' or null for another
 * family, `version` is `1 + mm / 10` — or null if the bytes are not a Yamaha identity reply.
 */
export function parseIdentityReply(bytes) {
  const b = Array.from(bytes);
  if (b.length < 12 || b[0] !== START || b[b.length - 1] !== END) return null;
  if (b[1] !== 0x7e || b[3] !== 0x06 || b[4] !== 0x02 || b[5] !== YAMAHA_ID) return null;
  const family = [b[8], b[9]];
  const model = Object.entries(IDENTITY.FAMILIES).find(([, f]) => f[0] === family[0] && f[1] === family[1])?.[0] ?? null;
  return { family, model, version: 1 + b[10] / 10 };
}

// --- Bulk Dump -------------------------------------------------------------
//
// F0 43 0n 7F 1C [count MSB] [count LSB] 07 aH aM aL dd... [checksum] F7        (Data List p.188)
//
// Two things are still unconfirmed against real hardware, and both live in this block so a
// captured MODX dump can settle them in one place (parseSysex() reports which rules a real dump
// satisfies):
//
//  * Byte count — p.188 defers to the Bulk Dump Block table (p.192), whose "Byte Count" column is
//    each block's *data size* (e.g. 94 for Performance Common). Whether the count field in the
//    message is that size, or that size plus the address / Model ID bytes, is not stated. Candidate
//    rules are below; builds use BUILD_BYTE_COUNT_RULE.
//  * Checksum — p.188 says the value that makes the lower 7 bits of "Byte Count, Start
//    Address, Data and Check sum itself" add to 0 (rule `documented`). A MODX forum poster
//    reports that is not what the instrument does: Byte Count excluded, Model ID included
//    (rule `forum`). Builds use BUILD_CHECKSUM_RULE.

/** Candidate meanings of the Byte Count field, as a function of the data length. */
export const BYTE_COUNT_RULES = Object.freeze({
  dataOnly: (dataLength) => dataLength,
  addressAndData: (dataLength) => 3 + dataLength,
  modelAddressData: (dataLength) => 1 + 3 + dataLength,
});

export const BUILD_BYTE_COUNT_RULE = 'modelAddressData';

export function bulkByteCount(dataLength, rule = BUILD_BYTE_COUNT_RULE) {
  if (!Object.hasOwn(BYTE_COUNT_RULES, rule)) throw new RangeError(`Unknown byte count rule: ${rule}`);
  return BYTE_COUNT_RULES[rule](dataLength);
}

/** Bytes that are summed for each candidate checksum rule. */
export const CHECKSUM_RULES = Object.freeze({
  documented: (byteCount, address, data) => [(byteCount >> 7) & 0x7f, byteCount & 0x7f, ...address, ...data],
  forum: (_byteCount, address, data) => [MODEL_ID, ...address, ...data],
});

export const BUILD_CHECKSUM_RULE = 'forum';

const checksumOf = (bytes) => -bytes.reduce((acc, b) => acc + b, 0) & 0x7f;

export function bulkDumpChecksum(address, data, rule = BUILD_CHECKSUM_RULE) {
  assertAddress(address);
  assertData(data);
  if (!Object.hasOwn(CHECKSUM_RULES, rule)) throw new RangeError(`Unknown checksum rule: ${rule}`);
  return checksumOf(CHECKSUM_RULES[rule](bulkByteCount(data.length), address, data));
}

export function buildBulkDump(deviceNumber, address, data) {
  assertAddress(address);
  assertData(data);
  const count = bulkByteCount(data.length);
  if (count > MAX_BYTE_COUNT) {
    throw new RangeError(`Bulk data too long: byte count ${count} exceeds ${MAX_BYTE_COUNT}`);
  }
  return [
    ...header(MESSAGE_TYPE.BULK_DUMP, deviceNumber),
    (count >> 7) & 0x7f,
    count & 0x7f,
    MODEL_ID,
    ...address,
    ...data,
    bulkDumpChecksum(address, data),
    END,
  ];
}

// ---------------------------------------------------------------------------
// Parser (for the MIDI monitor and for checking captured dumps)
// ---------------------------------------------------------------------------

const TYPE_NAMES = {
  [MESSAGE_TYPE.BULK_DUMP]: 'bulkDump',
  [MESSAGE_TYPE.PARAMETER_CHANGE]: 'parameterChange',
  [MESSAGE_TYPE.DUMP_REQUEST]: 'dumpRequest',
  [MESSAGE_TYPE.PARAMETER_REQUEST]: 'parameterRequest',
};

/**
 * Identify a SysEx message. Returns `{ kind: 'unknown' }` for anything that is not a
 * well-formed MODX message. For bulk dumps, `byteCountOk` / `checksumOk` report whether the
 * message matches the conventions used for building, `byteCountMatches` / `checksumMatches` list
 * every candidate rule it satisfies, and `block` (when the address is a known block) says whether
 * the data length equals that block's size in the Bulk Dump Block table.
 */
export function parseSysex(bytes) {
  const b = Array.from(bytes);
  const unknown = { kind: 'unknown' };
  if (b[0] === START && b[1] === 0x7e && b.at(-1) === END) {
    if (b.length === 6 && b[3] === 0x06 && b[4] === 0x01) return { kind: 'identityRequest', deviceNumber: b[2] };
    const reply = parseIdentityReply(b);
    return reply ? { kind: 'identityReply', ...reply } : unknown;
  }
  if (b.length < 10 || b[0] !== START || b[b.length - 1] !== END) return unknown;
  if (b[1] !== YAMAHA_ID || b[3] !== GROUP_ID[0] || b[4] !== GROUP_ID[1]) return unknown;

  const kind = TYPE_NAMES[b[2] >> 4];
  if (!kind) return unknown;
  const deviceNumber = b[2] & 0x0f;

  if (kind === 'bulkDump') {
    // F0 43 0n 7F 1C cM cL 07 aH aM aL dd... cs F7
    if (b.length < 15 || b[7] !== MODEL_ID) return unknown;
    const byteCount = (b[5] << 7) | b[6];
    const address = b.slice(8, 11);
    const data = b.slice(11, b.length - 2);
    const checksum = b[b.length - 2];
    // Which candidate rules reproduce the checksum the sender actually wrote (using the
    // byte count as received, not as we would compute it).
    const checksumMatches =
      data.length === 0
        ? []
        : Object.keys(CHECKSUM_RULES).filter(
            (rule) => checksum === checksumOf(CHECKSUM_RULES[rule](byteCount, address, data)),
          );
    const byteCountMatches = Object.keys(BYTE_COUNT_RULES).filter((rule) => byteCount === bulkByteCount(data.length, rule));
    const block = findBulkBlock(address);
    return {
      kind,
      deviceNumber,
      address,
      data,
      byteCount,
      block: block && { ...block, sizeOk: block.size === data.length },
      checksum,
      byteCountMatches,
      byteCountOk: byteCountMatches.includes(BUILD_BYTE_COUNT_RULE),
      checksumMatches,
      checksumOk: checksumMatches.includes(BUILD_CHECKSUM_RULE),
    };
  }

  if (b[5] !== MODEL_ID) return unknown;
  const address = b.slice(6, 9);
  const data = b.slice(9, b.length - 1);
  if (kind === 'parameterChange') {
    return data.length > 0 ? { kind, deviceNumber, address, data } : unknown;
  }
  return data.length === 0 ? { kind, deviceNumber, address } : unknown;
}

// ---------------------------------------------------------------------------
// Hex helpers
// ---------------------------------------------------------------------------

export function toHex(bytes) {
  return Array.from(bytes, (b) => b.toString(16).toUpperCase().padStart(2, '0')).join(' ');
}

export function fromHex(text) {
  const tokens = text.trim().split(/[\s,]+/).filter(Boolean);
  return tokens.map((t) => {
    if (!/^[0-9a-fA-F]{1,2}$/.test(t)) throw new SyntaxError(`Not a hex byte: "${t}"`);
    return parseInt(t, 16);
  });
}
