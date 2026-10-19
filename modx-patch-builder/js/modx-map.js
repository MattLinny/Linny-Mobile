// Yamaha MODX (original MODX — not MODX+ / MODX M): addresses and constants.
//
// Pure data and tiny helpers, no DOM / Web MIDI access, so Node tests can import it.
//
// Page references: the MODX Data List "MIDI Data Format" section, pp. 186–191 (see
// DATA_LIST). Finer per-item page numbers have not been supplied yet, so every `ref`
// below points at that range rather than at an invented page. Narrow them as the
// individual tables are checked against the PDF.
//
// Anything not yet verified is marked TODO and deliberately has NO address, so the UI
// cannot send a guessed value by accident. See docs/midi-notes.md.

export const DATA_LIST = Object.freeze({
  model: 'MODX (original)',
  section: 'MIDI Data Format',
  pages: '186–191',
});

const REF = `Data List pp.${DATA_LIST.pages}`;

// ---------------------------------------------------------------------------
// SysEx framing
// ---------------------------------------------------------------------------

export const SYSEX = Object.freeze({
  START: 0xf0,
  END: 0xf7,
  YAMAHA_ID: 0x43,
  GROUP_ID: Object.freeze([0x7f, 0x1c]),
  // 07 follows the group ID in Parameter Change / Request and sits just before the
  // address in a Bulk Dump. Treated as the MODX model ID (Yamaha convention) — see the
  // checksum note in docs/midi-notes.md.
  MODEL_ID: 0x07,
  ref: REF,
});

// High nibble of the status-like byte after 0x43: F0 43 [type|n] 7F 1C ...
// n (low nibble) is the MIDI Device Number.
export const MESSAGE_TYPE = Object.freeze({
  BULK_DUMP: 0x0,
  PARAMETER_CHANGE: 0x1,
  DUMP_REQUEST: 0x2,
  PARAMETER_REQUEST: 0x3,
  ref: REF,
});

// ---------------------------------------------------------------------------
// Address blocks
// ---------------------------------------------------------------------------

export const PART_COUNT = 16;

export const BLOCK = Object.freeze({
  SYSTEM: Object.freeze([0x00, 0x00, 0x00]),
  PERFORMANCE_COMMON: Object.freeze([0x30, 0x40, 0x00]),
  // Only the high/middle bytes were given for these; the low byte is taken as 00 (start of block).
  PERFORMANCE_REVERB: Object.freeze([0x30, 0x41, 0x00]),
  PERFORMANCE_VARIATION: Object.freeze([0x30, 0x42, 0x00]),
  PERFORMANCE_MASTER_EQ: Object.freeze([0x30, 0x45, 0x00]),
  PERFORMANCE_ARPEGGIO_COMMON: Object.freeze([0x30, 0x47, 0x00]),
  PERFORMANCE_SCENE_COMMON: Object.freeze([0x30, 0x4c, 0x00]),
  BULK_HEADER: Object.freeze([0x0e, 0x00, 0x00]),
  BULK_FOOTER: Object.freeze([0x0f, 0x00, 0x00]),
  ref: REF,
});

// Blocks that are indexed by Part. The notation "0p" / "5p" / "6p" in the Data List is read
// as: high nibble fixed, low nibble = Part number (0–15).
function partIndexedBlock(high, middleHighNibble, part) {
  assertPart(part);
  return [high, (middleHighNibble << 4) | part, 0x00];
}

/** Performance Part block, 31 0p 00. */
export const performancePartBlock = (part) => partIndexedBlock(0x31, 0x0, part);
/** Zone Setting block, 31 5p 00. */
export const zoneSettingBlock = (part) => partIndexedBlock(0x31, 0x5, part);
/** Arpeggio Part block, 31 6p 00. */
export const arpeggioPartBlock = (part) => partIndexedBlock(0x31, 0x6, part);

/**
 * Block patterns whose index nibbles are NOT yet resolved. Kept as documentation strings
 * only — there is intentionally no helper that builds an address from them.
 * TODO: confirm how element / part / operator / key numbers pack into these bytes.
 */
export const UNRESOLVED_BLOCK_PATTERNS = Object.freeze({
  AWM2_ELEMENT_GROUP_1: '41 ep 00',
  AWM2_ELEMENT_GROUP_2: '42 ep 00',
  DRUM_KEY: '5p kk 00',
  FM_COMMON: '48 0p 00',
  FM_OPERATOR: '49 op 00',
  ref: REF,
});

export function assertPart(part) {
  if (!Number.isInteger(part) || part < 0 || part >= PART_COUNT) {
    throw new RangeError(`Part must be an integer 0–${PART_COUNT - 1}, got ${part}`);
  }
}

// ---------------------------------------------------------------------------
// Performance Part parameters (offsets within 31 0p xx)  — NOT VERIFIED
// ---------------------------------------------------------------------------

/**
 * TODO: awaiting the "MIDI Parameter Change Table (Performance Part)" pages.
 * Every offset is null on purpose; partParamAddress() refuses to build an address until
 * a verified offset is filled in. Do not fill these from memory or forum posts.
 */
export const PART_PARAMS = {
  VOLUME: { offset: null, note: 'TODO: Part Volume offset' },
  PAN: { offset: null, note: 'TODO: Part Pan offset' },
  NOTE_LIMIT_LOW: { offset: null, note: 'TODO: Note Limit Low offset' },
  NOTE_LIMIT_HIGH: { offset: null, note: 'TODO: Note Limit High offset' },
  NOTE_SHIFT: { offset: null, note: 'TODO: Note Shift offset' },
  KEYBOARD_CONTROL: {
    offset: null,
    // A forum post claims 31 0p 17. UNCONFIRMED — do not use until checked in the table.
    note: 'TODO: Keyboard Control switch offset (forum claim 0x17 is unconfirmed)',
  },
};

/** Full 3-byte address of a Performance Part parameter, or throws while its offset is unverified. */
export function partParamAddress(part, key) {
  const param = PART_PARAMS[key];
  if (!param) throw new RangeError(`Unknown Part parameter: ${key}`);
  if (param.offset === null) {
    throw new Error(`Part parameter ${key} has no verified address yet. ${param.note}`);
  }
  const [h, m] = performancePartBlock(part);
  return [h, m, param.offset];
}

// ---------------------------------------------------------------------------
// Bank Select / Program Change (single-Part Performances)
// ---------------------------------------------------------------------------

export const BANK_SELECT = Object.freeze({
  // Loads a single-Part Performance into only the addressed Part.
  SINGLE_PART_MSB: 63,
  // Multi-Part Performances use this MSB instead.
  MULTI_PART_MSB: 64,
  ref: REF,
});

/** Single-Part Performance banks: UI bank number (1-based) → Bank Select LSB. */
export const BANKS = Object.freeze({
  preset: Object.freeze({ label: 'Preset', first: 1, last: 32, lsbBase: 0 }),
  user: Object.freeze({ label: 'User', first: 1, last: 5, lsbBase: 32 }),
  library: Object.freeze({ label: 'Library', first: 1, last: 40, lsbBase: 40 }),
});

export function bankLsb(type, number) {
  const bank = BANKS[type];
  if (!bank) throw new RangeError(`Unknown bank type: ${type}`);
  if (!Number.isInteger(number) || number < bank.first || number > bank.last) {
    throw new RangeError(`${bank.label} bank must be ${bank.first}–${bank.last}, got ${number}`);
  }
  return bank.lsbBase + (number - bank.first);
}

export const PROGRAM_COUNT = 128;

// ---------------------------------------------------------------------------
// Control Changes received per channel
// ---------------------------------------------------------------------------

export const CC = Object.freeze({
  BANK_SELECT_MSB: 0, // standard MIDI
  BANK_SELECT_LSB: 32, // standard MIDI
  VOLUME: 7,
  PAN: 10,
  EXPRESSION: 11,
  RESONANCE: 71,
  RELEASE: 72,
  ATTACK: 73,
  CUTOFF: 74, // "brightness" in the Data List
  DECAY: 75,
  REVERB_SEND: 91,
  VARIATION_SEND: 94,
  ref: REF,
});

/** CCs 71–75 are offsets centred on 64 (64 = no change). */
export const CENTERED_CCS = Object.freeze([
  CC.RESONANCE,
  CC.RELEASE,
  CC.ATTACK,
  CC.CUTOFF,
  CC.DECAY,
]);
export const CC_CENTER = 64;

// ---------------------------------------------------------------------------
// MIDI channel routing
// ---------------------------------------------------------------------------

/**
 * With MIDI I/O Mode = Multi, Part n receives on channel n. Part index 0–15 maps to the
 * zero-based channel nibble 0–15 in a channel-voice status byte.
 */
export function partChannel(part) {
  assertPart(part);
  return part;
}
