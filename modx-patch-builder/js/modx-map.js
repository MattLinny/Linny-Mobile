// Yamaha MODX (original MODX — not MODX+ / MODX M): addresses and constants.
//
// Pure data and tiny helpers, no DOM / Web MIDI access, so Node tests can import it.
//
// Page references are to the MODX Data List ("MODX Data List" page numbers as printed).
// Transcribed so far: pp. 187, 188, 190, 191, 193–198.
// NOT yet supplied: p. 192 (Bulk Dump Block table: byte counts) and pp. 199+ (Performance
// Part, Zone Setting and the rest of the Performance tables).
//
// Anything not yet verified is marked TODO and deliberately has NO address, so the UI
// cannot send a guessed value by accident. See docs/midi-notes.md.

export const DATA_LIST = Object.freeze({
  model: 'MODX (original)',
  transcribed: 'pp.187, 188, 190, 191, 193–198',
  outstanding: 'p.192 (Bulk Dump Block), pp.199+ (Performance Part, Zone Setting, …)',
});

const REF = Object.freeze({
  receiveFlow: 'Data List p.187',
  formats: 'Data List p.188',
  bankSelect: 'Data List pp.187, 190–191',
  baseAddress: 'Data List p.191',
  bulkControl: 'Data List p.193',
  system: 'Data List p.194',
  performanceCommon: 'Data List p.197',
  effects: 'Data List p.198',
});

// ---------------------------------------------------------------------------
// SysEx framing
// ---------------------------------------------------------------------------

export const SYSEX = Object.freeze({
  START: 0xf0,
  END: 0xf7,
  YAMAHA_ID: 0x43,
  GROUP_ID: Object.freeze([0x7f, 0x1c]),
  // The `07` after the group ID (Parameter Change / Request) and before the address in a
  // Bulk Dump. The Data List calls it "Model ID".
  MODEL_ID: 0x07,
  ref: REF.formats,
});

// High nibble of the byte after 0x43: F0 43 [type|n] 7F 1C ...
// n (low nibble) is the MIDI Device Number.
export const MESSAGE_TYPE = Object.freeze({
  BULK_DUMP: 0x0,
  PARAMETER_CHANGE: 0x1,
  DUMP_REQUEST: 0x2,
  PARAMETER_REQUEST: 0x3,
  ref: REF.formats,
});

// ---------------------------------------------------------------------------
// Address blocks (Parameter Base Address table, p.191)
// ---------------------------------------------------------------------------

export const PART_COUNT = 16;

/** Blocks with a fixed 3-byte top address. */
export const BLOCK = Object.freeze({
  SYSTEM: Object.freeze([0x00, 0x00, 0x00]),
  SEQUENCER_SETUP: Object.freeze([0x00, 0x05, 0x00]),
  LIVE_SET_BANK_NAME: Object.freeze([0x02, 0x00, 0x00]),
  BULK_HEADER: Object.freeze([0x0e, 0x00, 0x00]),
  BULK_FOOTER: Object.freeze([0x0f, 0x00, 0x00]),
  PERFORMANCE_COMMON: Object.freeze([0x30, 0x40, 0x00]),
  PERFORMANCE_REVERB: Object.freeze([0x30, 0x41, 0x00]),
  PERFORMANCE_VARIATION: Object.freeze([0x30, 0x42, 0x00]),
  PERFORMANCE_INSERTION_A_AD: Object.freeze([0x30, 0x43, 0x00]),
  PERFORMANCE_INSERTION_B_AD: Object.freeze([0x30, 0x44, 0x00]),
  PERFORMANCE_MASTER_EQ: Object.freeze([0x30, 0x45, 0x00]),
  PERFORMANCE_MASTER_EFFECT: Object.freeze([0x30, 0x46, 0x00]),
  PERFORMANCE_ARPEGGIO_COMMON: Object.freeze([0x30, 0x47, 0x00]),
  PERFORMANCE_MOTION_SEQ_COMMON: Object.freeze([0x30, 0x48, 0x00]),
  PERFORMANCE_MOTION_SEQ_AD_PART_LANE: Object.freeze([0x30, 0x49, 0x00]),
  PERFORMANCE_SUPER_KNOB_LANE: Object.freeze([0x30, 0x4a, 0x00]),
  PERFORMANCE_SUPER_KNOB_SETTINGS: Object.freeze([0x30, 0x4b, 0x00]),
  PERFORMANCE_SCENE_COMMON: Object.freeze([0x30, 0x4c, 0x00]),
  PERFORMANCE_AUDITION: Object.freeze([0x30, 0x4d, 0x00]),
  PERFORMANCE_AUDIO_IN_PART1: Object.freeze([0x30, 0x4e, 0x00]),
  PERFORMANCE_AUDIO_IN_PART2: Object.freeze([0x30, 0x4f, 0x00]),
  PERFORMANCE_ASSIGNABLE_KNOB_NAME: Object.freeze([0x30, 0x50, 0x00]),
  PERFORMANCE_COMMON_AD_CONTROLLER_1_13: Object.freeze([0x30, 0x51, 0x00]),
  PERFORMANCE_COMMON_AD_CONTROLLER_14_16: Object.freeze([0x30, 0x52, 0x00]),
  ref: REF.baseAddress,
});

export function assertPart(part) {
  if (!Number.isInteger(part) || part < 0 || part >= PART_COUNT) {
    throw new RangeError(`Part must be an integer 0–${PART_COUNT - 1}, got ${part}`);
  }
}

function assertIndex(value, max, what) {
  if (!Number.isInteger(value) || value < 0 || value > max) {
    throw new RangeError(`${what} must be an integer 0–${max}, got ${value}`);
  }
}

/** Two 4-bit indices packed into one byte: the Data List's "ep", "op", "sp", "cp" notation. */
const packNibbles = (high, low) => (high << 4) | low;

/**
 * Blocks addressed as `[H] 0p 00` / `[H] 1p 00` … where the middle byte is a fixed high
 * nibble plus the Part number (0–15) in the low nibble (p.191).
 */
const PART_BLOCKS = Object.freeze({
  PERFORMANCE_PART: [0x31, 0x0],
  MOTION_SEQ_PART_LANE: [0x31, 0x1],
  INSERTION_A: [0x31, 0x2],
  INSERTION_B: [0x31, 0x3],
  LFO: [0x31, 0x4],
  ZONE_SETTING: [0x31, 0x5],
  ARPEGGIO_PART: [0x31, 0x6],
  ASSIGNABLE_KNOB_NAME: [0x37, 0x0],
  CONTROLLER_1_13: [0x38, 0x0],
  CONTROLLER_14_16: [0x38, 0x1],
  FM_COMMON: [0x48, 0x0],
});

export function partBlock(name, part) {
  const def = PART_BLOCKS[name];
  if (!def) throw new RangeError(`Unknown Part block: ${name}`);
  assertPart(part);
  return [def[0], packNibbles(def[1], part), 0x00];
}

/** Performance Part block, 31 0p 00. */
export const performancePartBlock = (part) => partBlock('PERFORMANCE_PART', part);
/** Zone Setting block, 31 5p 00. */
export const zoneSettingBlock = (part) => partBlock('ZONE_SETTING', part);
/** Arpeggio Part block, 31 6p 00. */
export const arpeggioPartBlock = (part) => partBlock('ARPEGGIO_PART', part);

/**
 * Normal Part element groups: 41 ep 00 (Oscillator + Amplitude + Pitch) and
 * 42 ep 00 (Filter + EQ + LFO); e = element, p = Part. The element range is assumed 0–7
 * (the printed note is cut off in the screenshot; MODX Parts have 8 elements).
 */
export function awm2ElementBlock(group, part, element) {
  if (group !== 1 && group !== 2) throw new RangeError(`Element group must be 1 or 2, got ${group}`);
  assertPart(part);
  assertIndex(element, 7, 'Element');
  return [0x40 + group, packNibbles(element, part), 0x00];
}

/** FM Part Operator, 49 op 00; o = operator 0–7, p = Part. */
export function fmOperatorBlock(part, operator) {
  assertPart(part);
  assertIndex(operator, 7, 'Operator');
  return [0x49, packNibbles(operator, part), 0x00];
}

/** Drum Part key, 5p kk 00; kk = key number 0–72, p = Part (the Part is in the HIGH byte). */
export function drumKeyBlock(part, key) {
  assertPart(part);
  assertIndex(key, 72, 'Drum key');
  return [packNibbles(0x5, part), key, 0x00];
}

/** Motion Seq Lane n Sequence, (31+n) sp 00; n = lane 1–4, s = sequence 0–7, p = Part. */
export function motionSeqLaneBlock(lane, sequence, part) {
  if (!Number.isInteger(lane) || lane < 1 || lane > 4) throw new RangeError(`Lane must be 1–4, got ${lane}`);
  assertPart(part);
  assertIndex(sequence, 7, 'Sequence');
  return [0x31 + lane, packNibbles(sequence, part), 0x00];
}

/** Scene Part, 36 cp 00; c = scene 0–7, p = Part. */
export function scenePartBlock(scene, part) {
  assertPart(part);
  assertIndex(scene, 7, 'Scene');
  return [0x36, packNibbles(scene, part), 0x00];
}

// ---------------------------------------------------------------------------
// Performance Part parameters (offsets within 31 0p xx)  — NOT VERIFIED
// ---------------------------------------------------------------------------

/**
 * TODO: awaiting the "MIDI PARAMETER CHANGE TABLE (PERFORMANCE PART)" pages (Data List
 * pp.199+). Every offset is null on purpose; partParamAddress() refuses to build an address
 * until a verified offset is filled in. Do not fill these from memory or forum posts.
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
  RECEIVE_SWITCH: {
    offset: null,
    // p.187 says Multi mode "complies with Part Receive Switch"; the offset is not known yet.
    note: 'TODO: Part Receive Switch offset (honoured in MIDI I/O Mode = Multi, p.187)',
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
// Verified parameter offsets (System, p.194; Performance Common, p.197)
// ---------------------------------------------------------------------------

/**
 * SYSTEM block, 00 00 xx. Values are raw data bytes; ranges are the printed hex ranges.
 * Centre values (e.g. 0x40 = 0) are offset-binary.
 */
export const SYSTEM_PARAMS = Object.freeze({
  TONE_GENERATOR_VOLUME: Object.freeze({ offset: 0x00, min: 0x00, max: 0x7f, default: 0x7f }),
  TONE_GENERATOR_NOTE_SHIFT: Object.freeze({ offset: 0x01, min: 0x28, max: 0x58, default: 0x40, note: '−24…+24 semitones' }),
  KEYBOARD_TRANSPOSE: Object.freeze({ offset: 0x07, min: 0x35, max: 0x4b, default: 0x40, note: '−11…+11 semitones' }),
  KEYBOARD_OCTAVE_SHIFT: Object.freeze({ offset: 0x08, min: 0x3d, max: 0x43, default: 0x40, note: '−3…+3 octaves' }),
  LOCAL_CONTROL: Object.freeze({ offset: 0x09, min: 0x00, max: 0x01, default: 0x01, note: '0 = Off, 1 = On' }),
  MIDI_IO_MODE: Object.freeze({ offset: 0x30, min: 0x00, max: 0x01, default: 0x00, note: '0 = Multi, 1 = Single' }),
  MIDI_IO_CHANNEL: Object.freeze({ offset: 0x31, min: 0x00, max: 0x0f, default: 0x00, note: '0 = Ch 1 … 15 = Ch 16' }),
});

export const MIDI_IO_MODE = Object.freeze({ MULTI: 0, SINGLE: 1 });

/** PERFORMANCE COMMON block, 30 40 xx. */
export const PERFORMANCE_COMMON_PARAMS = Object.freeze({
  NAME: Object.freeze({ offset: 0x00, length: 20, note: '20 ASCII bytes, each 0 or 0x20–0x7E' }),
  PAN: Object.freeze({ offset: 0x1f, min: 0x01, max: 0x7f, default: 0x40, note: 'L63 … C … R63' }),
  VOLUME: Object.freeze({ offset: 0x38, min: 0x00, max: 0x7f, default: 0x7f }),
});

/**
 * REVERB block, 30 41 xx (p.198). Only the level / pan / switch rows are transcribed; the
 * effect Type (2 bytes at offset 00) and its parameters need the separate Effect Parameter
 * List, which has not been supplied.
 */
export const REVERB_PARAMS = Object.freeze({
  RETURN: Object.freeze({ offset: 0x44, min: 0x00, max: 0x7f }),
  PAN: Object.freeze({ offset: 0x45, min: 0x01, max: 0x7f, note: 'L63 … C … R63' }),
  SWITCH: Object.freeze({ offset: 0x46, min: 0x00, max: 0x01, note: '0 = Off, 1 = On' }),
});

/** VARIATION block, 30 42 xx (p.198). Same caveat as REVERB_PARAMS. */
export const VARIATION_PARAMS = Object.freeze({
  RETURN: Object.freeze({ offset: 0x44, min: 0x00, max: 0x7f }),
  PAN: Object.freeze({ offset: 0x45, min: 0x01, max: 0x7f, note: 'L63 … C … R63' }),
  SEND_TO_REVERB: Object.freeze({ offset: 0x46, min: 0x00, max: 0x7f }),
  SWITCH: Object.freeze({ offset: 0x47, min: 0x00, max: 0x01, note: '0 = Off, 1 = On' }),
});

function paramAddress(block, offset) {
  return [block[0], block[1], offset];
}

export function systemParamAddress(key) {
  const p = SYSTEM_PARAMS[key];
  if (!p) throw new RangeError(`Unknown System parameter: ${key}`);
  return paramAddress(BLOCK.SYSTEM, p.offset);
}

export function reverbParamAddress(key) {
  const p = REVERB_PARAMS[key];
  if (!p) throw new RangeError(`Unknown Reverb parameter: ${key}`);
  return paramAddress(BLOCK.PERFORMANCE_REVERB, p.offset);
}

export function variationParamAddress(key) {
  const p = VARIATION_PARAMS[key];
  if (!p) throw new RangeError(`Unknown Variation parameter: ${key}`);
  return paramAddress(BLOCK.PERFORMANCE_VARIATION, p.offset);
}

export function performanceCommonAddress(key) {
  const p = PERFORMANCE_COMMON_PARAMS[key];
  if (!p) throw new RangeError(`Unknown Performance Common parameter: ${key}`);
  return paramAddress(BLOCK.PERFORMANCE_COMMON, p.offset);
}

// ---------------------------------------------------------------------------
// Bank Select / Program Change (pp.187, 190–191)
// ---------------------------------------------------------------------------

export const BANK_SELECT = Object.freeze({
  // Loads a single-Part Performance into only the addressed Part.
  SINGLE_PART_MSB: 63,
  // Multi-Part Performances (all Parts change) use this MSB instead.
  MULTI_PART_MSB: 64,
  // Live Set pages: MSB 62, LSB 0–15 = Page 1–16, Program 0–15 = slot. Receive only.
  LIVE_SET_MSB: 62,
  ref: REF.bankSelect,
});

/**
 * Performance banks: UI bank number (1-based) → Bank Select LSB. The same LSBs apply to the
 * single-Part (MSB 63) and multi-Part (MSB 64) forms. LSB 37–39 are reserved.
 */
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

/** Inverse of bankLsb(): `{ type, number }` for a Performance bank LSB, or null (reserved / unknown). */
export function bankFromLsb(lsb) {
  for (const [type, bank] of Object.entries(BANKS)) {
    const number = lsb - bank.lsbBase + bank.first;
    if (Number.isInteger(lsb) && number >= bank.first && number <= bank.last) return { type, number };
  }
  return null;
}

export const PROGRAM_COUNT = 128;

// ---------------------------------------------------------------------------
// Control Changes received per channel (p.187)
// ---------------------------------------------------------------------------

export const CC = Object.freeze({
  BANK_SELECT_MSB: 0, // standard MIDI
  BANK_SELECT_LSB: 32, // standard MIDI
  VOLUME: 7,
  PAN: 10,
  EXPRESSION: 11,
  RESONANCE: 71, // "harmonic content" in the Data List
  RELEASE: 72,
  ATTACK: 73,
  CUTOFF: 74, // "brightness" in the Data List
  DECAY: 75,
  REVERB_SEND: 91, // "effects 1 depth"
  VARIATION_SEND: 94, // "effects 4 depth"
  ref: REF.receiveFlow,
});

/** CCs 71–75 are offsets centred on 64 (64 = no change; 0 = −64, 127 = +63). */
export const CENTERED_CCS = Object.freeze([
  CC.RESONANCE,
  CC.RELEASE,
  CC.ATTACK,
  CC.CUTOFF,
  CC.DECAY,
]);
export const CC_CENTER = 64;

// ---------------------------------------------------------------------------
// MIDI channel routing (p.187, note [SW1])
// ---------------------------------------------------------------------------

/**
 * With MIDI I/O Mode = Multi, Part n receives on channel n — "complies with Part Receive
 * Switch" (so a Part whose Receive Switch is off will ignore its channel). Part index 0–15
 * maps to the zero-based channel nibble 0–15 in a channel-voice status byte.
 */
export function partChannel(part) {
  assertPart(part);
  return part;
}
