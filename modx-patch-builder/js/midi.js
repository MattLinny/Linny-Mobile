// Web MIDI + SysEx helpers.
//
// Two layers:
//  * pure channel-message builders (controlChange, programChange, noteOn, noteOff) — no
//    browser APIs, unit-tested under Node;
//  * ModxMidi, a thin wrapper over navigator.requestMIDIAccess({ sysex: true }) that
//    selects ports, sends messages, runs send plans and reports everything as events.
//
// Chrome only (Web MIDI with SysEx permission). The page must be served from localhost or
// https — see README.

import { CC } from './modx-map.js';
import { parseSysex, buildParameterChange, buildParameterRequest, buildDumpRequest, buildBulkDump } from './sysex.js';

// ---------------------------------------------------------------------------
// Channel messages (channel is the zero-based nibble 0–15)
// ---------------------------------------------------------------------------

function assertChannel(channel) {
  if (!Number.isInteger(channel) || channel < 0 || channel > 15) {
    throw new RangeError(`MIDI channel must be an integer 0–15, got ${channel}`);
  }
}

function assertData(value, what) {
  if (!Number.isInteger(value) || value < 0 || value > 0x7f) {
    throw new RangeError(`${what} must be an integer 0–127, got ${value}`);
  }
}

export function controlChange(channel, controller, value) {
  assertChannel(channel);
  assertData(controller, 'Controller number');
  assertData(value, 'Controller value');
  return [0xb0 | channel, controller, value];
}

export function programChange(channel, program) {
  assertChannel(channel);
  assertData(program, 'Program');
  return [0xc0 | channel, program];
}

export function noteOn(channel, note, velocity = 100) {
  assertChannel(channel);
  assertData(note, 'Note');
  assertData(velocity, 'Velocity');
  return [0x90 | channel, note, velocity];
}

export function noteOff(channel, note) {
  assertChannel(channel);
  assertData(note, 'Note');
  return [0x80 | channel, note, 0];
}

/** CC 123 — releases notes on a channel (notes held by sustain / sostenuto keep sounding). */
export function allNotesOff(channel) {
  return controlChange(channel, CC.ALL_NOTES_OFF, 0);
}

/** CC 120 — silences everything on a channel, including held and keyboard-played notes. */
export function allSoundOff(channel) {
  return controlChange(channel, CC.ALL_SOUND_OFF, 0);
}

// ---------------------------------------------------------------------------
// Port wrapper
// ---------------------------------------------------------------------------

const sleep = (ms, signal) =>
  new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new DOMException('Aborted', 'AbortError'));
    const t = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => {
      clearTimeout(t);
      reject(new DOMException('Aborted', 'AbortError'));
    }, { once: true });
  });

/**
 * Events (CustomEvent, `detail` payloads):
 *  - 'ports'   {}                                  port list or selection changed
 *  - 'message' { direction: 'in'|'out', bytes, parsed }   every message sent or received
 */
export class ModxMidi extends EventTarget {
  constructor({ requestMIDIAccess } = {}) {
    super();
    this._request = requestMIDIAccess ?? ((opts) => globalThis.navigator.requestMIDIAccess(opts));
    this.access = null;
    this.output = null;
    this.input = null;
    /** Raw `n` nibble of the MIDI Device Number (0–15) used in SysEx messages. */
    this.deviceNumber = 0;
  }

  get supported() {
    return typeof globalThis.navigator?.requestMIDIAccess === 'function';
  }

  get connected() {
    return this.access !== null;
  }

  /** Ask for MIDI access with SysEx permission. Throws if unsupported or denied. */
  async connect() {
    this.access = await this._request({ sysex: true });
    this.access.onstatechange = () => this._refreshPorts();
    this._refreshPorts();
  }

  get outputs() {
    return this.access ? [...this.access.outputs.values()] : [];
  }

  get inputs() {
    return this.access ? [...this.access.inputs.values()] : [];
  }

  selectOutput(id) {
    this.output = this.outputs.find((p) => p.id === id) ?? null;
    this._emit('ports', {});
  }

  selectInput(id) {
    if (this.input) this.input.onmidimessage = null;
    this.input = this.inputs.find((p) => p.id === id) ?? null;
    if (this.input) this.input.onmidimessage = (e) => this._emit('message', this._describe('in', e.data));
    this._emit('ports', {});
  }

  _refreshPorts() {
    // Drop selections whose port disappeared; auto-pick a MODX when nothing is selected.
    if (this.output && !this.outputs.some((p) => p.id === this.output.id)) this.output = null;
    if (this.input && !this.inputs.some((p) => p.id === this.input.id)) this.input = null;
    const looksLikeModx = (p) => /modx/i.test(p.name ?? '');
    if (!this.output) {
      const modx = this.outputs.find(looksLikeModx);
      if (modx) this.output = modx;
    }
    if (!this.input) {
      const modx = this.inputs.find(looksLikeModx);
      if (modx) this.selectInput(modx.id);
    }
    this._emit('ports', {});
  }

  _describe(direction, bytes) {
    const copy = Array.from(bytes);
    return { direction, bytes: copy, parsed: copy[0] === 0xf0 ? parseSysex(copy) : null };
  }

  _emit(type, detail) {
    this.dispatchEvent(new CustomEvent(type, { detail }));
  }

  send(bytes) {
    if (!this.output) throw new Error('No MIDI output selected');
    this.output.send(bytes);
    this._emit('message', this._describe('out', bytes));
  }

  // Convenience wrappers ----------------------------------------------------

  sendParameterChange(address, data) {
    this.send(buildParameterChange(this.deviceNumber, address, data));
  }

  sendParameterRequest(address) {
    this.send(buildParameterRequest(this.deviceNumber, address));
  }

  sendDumpRequest(address) {
    this.send(buildDumpRequest(this.deviceNumber, address));
  }

  sendBulkDump(address, data) {
    this.send(buildBulkDump(this.deviceNumber, address, data));
  }

  /**
   * Run a plan from patch.js: `{type:'midi', bytes, label}` and `{type:'wait', ms}` steps.
   * `onStep(step, index, total)` is called before each step. Pass an AbortSignal to cancel.
   */
  async runPlan(plan, { onStep, signal } = {}) {
    for (let i = 0; i < plan.length; i++) {
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      const step = plan[i];
      onStep?.(step, i, plan.length);
      if (step.type === 'midi') this.send(step.bytes);
      else if (step.type === 'wait') await sleep(step.ms, signal);
    }
  }
}
