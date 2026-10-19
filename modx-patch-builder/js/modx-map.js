// Yamaha MODX (original MODX — not MODX+ / MODX M): addresses and constants.
//
// Pure data and tiny helpers, no DOM / Web MIDI access, so Node tests can import it.
//
// Page references are to the MODX Data List ("MODX Data List" page numbers as printed).
// Transcribed so far: pp. 187, 188, 190, 191, 192 (Bulk Dump Block), 193–198, plus from pp.
// 207–216 the Performance Part table (p.207) and the Zone Setting table (p.210). The rest of pp. 207–216 (Insertion,
// LFO, Arpeggio Part, Motion Seq, Scene, knob names, controller sets) has been supplied but not
// transcribed.
// NOT yet supplied: the Effect Parameter List.
//
// Anything not yet verified is marked TODO and deliberately has NO address, so the UI
// cannot send a guessed value by accident. See docs/midi-notes.md.

export const DATA_LIST = Object.freeze({
  model: 'MODX (original)',
  transcribed: 'pp.187, 188, 190, 191, 192, 193–198, 207 (Performance Part), 210 (Zone Setting)',
  outstanding: 'Effect Parameter List',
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
  performancePart: 'Data List p.207',
  zoneSetting: 'Data List p.210',
  bulkBlocks: 'Data List p.192',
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
// Bulk Dump blocks (p.192) and Bulk Header addresses (pp.192–193)
// ---------------------------------------------------------------------------

/**
 * Data size, in bytes, of each block in a bulk dump (the "Byte Count" column of the Bulk Dump
 * Block table, which equals each block's TOTAL SIZE in the parameter tables). NOT necessarily the
 * value of the Byte Count field inside the SysEx message — see docs/midi-notes.md.
 * Keys are BLOCK / PART_BLOCKS names.
 */
export const BULK_BLOCK_SIZES = Object.freeze({
  SYSTEM: 60,
  SEQUENCER_SETUP: 22,
  LIVE_SET_BANK_NAME: 20,
  PERFORMANCE_COMMON: 94,
  PERFORMANCE_REVERB: 71,
  PERFORMANCE_VARIATION: 72,
  PERFORMANCE_INSERTION_A_AD: 68,
  PERFORMANCE_INSERTION_B_AD: 68,
  PERFORMANCE_MASTER_EQ: 21,
  PERFORMANCE_MASTER_EFFECT: 72,
  PERFORMANCE_ARPEGGIO_COMMON: 13,
  PERFORMANCE_MOTION_SEQ_COMMON: 6,
  PERFORMANCE_MOTION_SEQ_AD_PART_LANE: 64,
  PERFORMANCE_SUPER_KNOB_LANE: 15,
  PERFORMANCE_SUPER_KNOB_SETTINGS: 28,
  PERFORMANCE_SCENE_COMMON: 128,
  PERFORMANCE_AUDITION: 4,
  PERFORMANCE_AUDIO_IN_PART1: 28,
  PERFORMANCE_AUDIO_IN_PART2: 23,
  PERFORMANCE_ASSIGNABLE_KNOB_NAME: 128,
  PERFORMANCE_COMMON_AD_CONTROLLER_1_13: 117,
  PERFORMANCE_COMMON_AD_CONTROLLER_14_16: 27,
  // Part-indexed (PART_BLOCKS names)
  PERFORMANCE_PART: 121,
  MOTION_SEQ_PART_LANE: 64,
  INSERTION_A: 68,
  INSERTION_B: 68,
  LFO: 39,
  ZONE_SETTING: 17,
  ARPEGGIO_PART: 92,
  ASSIGNABLE_KNOB_NAME: 128,
  CONTROLLER_1_13: 117,
  CONTROLLER_14_16: 27,
  FM_COMMON: 86,
  // Other indexed forms
  MOTION_SEQ_LANE_SEQUENCE: 50,
  SCENE_PART: 26,
  AWM2_ELEMENT_GROUP_1: 103,
  AWM2_ELEMENT_GROUP_2: 70,
  DRUM_KEY: 47,
  FM_OPERATOR: 47,
});

const sameAddress = (a, b) => a[0] === b[0] && a[1] === b[1] && a[2] === b[2];

/**
 * Which known block does a (top) address belong to? Returns `{ name, size }` or null. Used to
 * cross-check the data length of a received Bulk Dump.
 */
export function findBulkBlock(address) {
  const [h, m, l] = address;
  for (const [name, def] of Object.entries(PART_BLOCKS)) {
    if (h === def[0] && m >> 4 === def[1] && l === 0) return { name, size: BULK_BLOCK_SIZES[name] };
  }
  for (const [name, fixed] of Object.entries(BLOCK)) {
    if (Array.isArray(fixed) && name in BULK_BLOCK_SIZES && sameAddress(fixed, address)) {
      return { name, size: BULK_BLOCK_SIZES[name] };
    }
  }
  if (l !== 0) return null;
  if (h === 0x41 || h === 0x42) return { name: `AWM2_ELEMENT_GROUP_${h - 0x40}`, size: BULK_BLOCK_SIZES[`AWM2_ELEMENT_GROUP_${h - 0x40}`] };
  if (h === 0x49) return { name: 'FM_OPERATOR', size: BULK_BLOCK_SIZES.FM_OPERATOR };
  if (h === 0x36) return { name: 'SCENE_PART', size: BULK_BLOCK_SIZES.SCENE_PART };
  if (h >= 0x32 && h <= 0x35) return { name: 'MOTION_SEQ_LANE_SEQUENCE', size: BULK_BLOCK_SIZES.MOTION_SEQ_LANE_SEQUENCE };
  if (h >> 4 === 0x5) return { name: 'DRUM_KEY', size: BULK_BLOCK_SIZES.DRUM_KEY };
  return null;
}

/**
 * Bulk Header addresses: a Dump Request is made by designating a Bulk Header address, and the
 * MODX answers with the Header, every block of that performance, and the Footer (p.192).
 * A stored performance's header is `0E [Bank Select LSB] [program 0–127]` (p.193).
 */
export const BULK_HEADER = Object.freeze({
  PERFORMANCE_EDIT_BUFFER: Object.freeze([0x0e, 0x25, 0x00]),
  PERFORMANCE_EDIT_BUFFER_COMMON: Object.freeze([0x0e, 0x53, 0x00]),
  CURVE_EDIT_BUFFER: Object.freeze([0x0e, 0x50, 0x00]),
  LIVE_SET_EDIT_BUFFER: Object.freeze([0x0e, 0x51, 0x00]),
  ref: REF.bulkBlocks,
});

/** Bulk Header of the edit buffer for one Part: `0E 52 nn`. */
export function performanceEditBufferPartHeader(part) {
  assertPart(part);
  return [0x0e, 0x52, part];
}

/** Bulk Header of a stored Performance: `0E [bank LSB] [program]`. */
export function performanceBulkHeader(type, number, program) {
  assertIndex(program, 127, 'Program');
  return [0x0e, bankLsb(type, number), program];
}

// ---------------------------------------------------------------------------
// Performance Part parameters (offsets within 31 0p xx) — Verified (p.207)
// ---------------------------------------------------------------------------

/**
 * Only Parts 1–8 (index 0–7) can be played from the keyboard: the table says Keyboard Control
 * is "fixed to Off for Part 9 or later" (p.207).
 */
export const KEYBOARD_PART_COUNT = 8;

/**
 * A subset of the PERFORMANCE PART table. `min` / `max` are the printed hex data ranges.
 * Note numbers are plain MIDI note numbers 0–127 (Yamaha naming: C-2 = 0, C3 = 60, G8 = 127).
 */
export const PART_PARAMS = Object.freeze({
  PART_NAME: Object.freeze({ offset: 0x00, length: 20, note: '20 ASCII bytes, each 0 or 0x20–0x7E' }),
  PART_SWITCH: Object.freeze({ offset: 0x16, min: 0x00, max: 0x01, default: 0x01, note: 'Off, On' }),
  KEYBOARD_CONTROL: Object.freeze({
    offset: 0x17, min: 0x00, max: 0x01, default: 0x00, note: 'Off, On; fixed Off for Part 9 or later',
  }),
  MUTE_SWITCH: Object.freeze({ offset: 0x18, min: 0x00, max: 0x01, default: 0x00, note: 'Off, On' }),
  VELOCITY_LIMIT_LOW: Object.freeze({ offset: 0x1c, min: 0x01, max: 0x7f, default: 0x01 }),
  VELOCITY_LIMIT_HIGH: Object.freeze({ offset: 0x1d, min: 0x01, max: 0x7f, default: 0x7f }),
  NOTE_LIMIT_LOW: Object.freeze({ offset: 0x1e, min: 0x00, max: 0x7f, default: 0x00, note: 'C-2 … G8' }),
  NOTE_LIMIT_HIGH: Object.freeze({ offset: 0x1f, min: 0x00, max: 0x7f, default: 0x7f, note: 'C-2 … G8' }),
  VOLUME: Object.freeze({ offset: 0x24, min: 0x00, max: 0x7f, default: 0x64 }),
  PAN: Object.freeze({ offset: 0x25, min: 0x01, max: 0x7f, default: 0x40, note: 'L63 … C … R63' }),
  REVERB_SEND: Object.freeze({ offset: 0x29, min: 0x00, max: 0x7f, default: 0x0c }),
  VARIATION_SEND: Object.freeze({ offset: 0x2a, min: 0x00, max: 0x7f, default: 0x00 }),
  DRY_LEVEL: Object.freeze({ offset: 0x2c, min: 0x00, max: 0x7f, default: 0x7f }),
  NOTE_SHIFT: Object.freeze({
    offset: 0x2d, min: 0x28, max: 0x58, default: 0x40, note: '−24…+24 semitones; not available for Drum Parts',
  }),
});

/** Full 3-byte address of a Performance Part parameter. */
export function partParamAddress(part, key) {
  const param = PART_PARAMS[key];
  if (!param) throw new RangeError(`Unknown Part parameter: ${key}`);
  const [h, m] = performancePartBlock(part);
  return [h, m, param.offset];
}

/**
 * ZONE SETTING block, 31 5p xx (p.210): the Part's keyboard zone for transmitting to external
 * MIDI. Offsets 00–0B only; the transmit-switch bit fields at 0C–10 are not transcribed. The app
 * does not use these yet — per-Part Note Limit / Note Shift above are what shape the internal
 * sound.
 */
export const ZONE_PARAMS = Object.freeze({
  ZONE_SWITCH: Object.freeze({ offset: 0x00, min: 0x00, max: 0x01, default: 0x00 }),
  MIDI_TRANSMIT_CHANNEL: Object.freeze({ offset: 0x01, min: 0x00, max: 0x7f, default: 0x7f, note: '0–15 = Ch 1–16, 0x7F = Off' }),
  ZONE_OCTAVE_SHIFT: Object.freeze({ offset: 0x02, min: 0x3d, max: 0x43, default: 0x40, note: '−3…+3' }),
  ZONE_TRANSPOSE: Object.freeze({ offset: 0x03, min: 0x35, max: 0x4b, default: 0x40, note: '−11…+11' }),
  NOTE_LIMIT_LOW: Object.freeze({ offset: 0x04, min: 0x00, max: 0x7f, default: 0x00 }),
  NOTE_LIMIT_HIGH: Object.freeze({ offset: 0x05, min: 0x00, max: 0x7f, default: 0x7f }),
  ZONE_INTERNAL_SWITCH: Object.freeze({ offset: 0x06, min: 0x00, max: 0x01, default: 0x01 }),
  MIDI_VOLUME: Object.freeze({ offset: 0x07, min: 0x00, max: 0x7f, default: 0x64 }),
  MIDI_PAN: Object.freeze({ offset: 0x08, min: 0x00, max: 0x7f, default: 0x40 }),
  MIDI_BANK_MSB: Object.freeze({ offset: 0x09, min: 0x00, max: 0x7f, default: 0x00 }),
  MIDI_BANK_LSB: Object.freeze({ offset: 0x0a, min: 0x00, max: 0x7f, default: 0x00 }),
  MIDI_PROGRAM_NUMBER: Object.freeze({ offset: 0x0b, min: 0x00, max: 0x7f, default: 0x00, note: '1–128' }),
});

export function zoneParamAddress(part, key) {
  const param = ZONE_PARAMS[key];
  if (!param) throw new RangeError(`Unknown Zone parameter: ${key}`);
  const [h, m] = zoneSettingBlock(part);
  return [h, m, param.offset];
}

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

/** Yamaha note naming as printed in the Data List: 0 = C-2, 60 = C3 (middle C), 127 = G8. */
export function noteName(note) {
  if (!Number.isInteger(note) || note < 0 || note > 127) throw new RangeError(`Note must be 0–127, got ${note}`);
  return `${NOTE_NAMES[note % 12]}${Math.floor(note / 12) - 2}`;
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
  RECEIVE_TRANSMIT_BANK_SELECT: Object.freeze({ offset: 0x14, min: 0x00, max: 0x01, default: 0x01, note: 'Off, On — gates Bank Select in and out (p.187 SW6)' }),
  RECEIVE_TRANSMIT_PROGRAM_CHANGE: Object.freeze({ offset: 0x15, min: 0x00, max: 0x01, default: 0x01, note: 'Off, On — gates Program Change in and out (p.187 SW7)' }),
  MIDI_IN_OUT: Object.freeze({ offset: 0x18, min: 0x00, max: 0x01, default: 0x00, note: '0 = MIDI (DIN), 1 = USB: which input feeds the tone generator (p.189)' }),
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
  // Channel Mode messages (value 0), p.188. All Sound Off also silences notes held by sustain /
  // sostenuto and notes played on the keyboard; All Notes Off does neither (p.188, p.189).
  ALL_SOUND_OFF: 120,
  ALL_NOTES_OFF: 123,
  ref: REF.receiveFlow,
});

/**
 * Identity Reply (p.186, p.188): `F0 7E 7F 06 02 43 00 41 dd dd mm 00 00 7F F7`. `dd dd` is the
 * device family code; `mm` is the firmware version, `(version − 1.0) × 10`.
 */
export const IDENTITY = Object.freeze({
  FAMILIES: Object.freeze({
    MODX6: Object.freeze([0x56, 0x06]),
    MODX7: Object.freeze([0x57, 0x06]),
    MODX8: Object.freeze([0x58, 0x06]),
  }),
  ref: REF.formats,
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
 * With MIDI I/O Mode = Multi, Part n receives on channel n; the receive flow "complies with
 * Part Receive Switch" (p.187). The Performance Part table has no parameter by that exact name
 * (see Part Switch / Mute / Receive bit fields in docs/midi-notes.md). Part index 0–15 maps to
 * the zero-based channel nibble 0–15 in a channel-voice status byte.
 */
export function partChannel(part) {
  assertPart(part);
  return part;
}
