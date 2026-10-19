// App shell: connection, patch list (sets), the patch bar, Edit / Perform modes, sending and
// the MIDI monitor. Builds on ui-patch.js (strips, FX, inspector) and ui-sounds.js (picker).
// No innerHTML anywhere — everything user-typed goes through textContent.

import { KEYBOARD_PART_COUNT, partChannel } from './modx-map.js';
import { createPatch, createPart, buildSendPlan, buildLoadSteps, buildPlayStep, newId, DEFAULT_SETTLE_MS } from './patch.js';
import { controlChange, noteOn, noteOff, allNotesOff, allSoundOff } from './midi.js';
import { toHex, fromHex, buildIdentityRequest } from './sysex.js';
import { exportBackup, importBackup } from './library.js';
import { $, h, clampInt, setStatus } from './dom.js';
import { renderStrips, renderFx, renderInspector } from './ui-patch.js';
import { openSoundPicker } from './ui-sounds.js';

const AUDITION_NOTE = 60; // C4
const LOG_LIMIT = 300;
const HEX_PREVIEW_BYTES = 24;

// Natural order, so "Song 2" sorts before "Song 10" and "Sunday 9am" before "Sunday 11am".
const byName = (a, b) => a.localeCompare(b, undefined, { sensitivity: 'base', numeric: true });

// ---------------------------------------------------------------------------
// MIDI monitor text
// ---------------------------------------------------------------------------

function describeMessage({ bytes, parsed }) {
  const status = bytes[0];
  if (status === 0xf0) {
    if (parsed?.kind === 'identityRequest') return 'identity request';
    if (parsed?.kind === 'identityReply') {
      return `identity reply: ${parsed.model ?? `family ${toHex(parsed.family)}`} v${parsed.version.toFixed(1)}`;
    }
    if (!parsed || parsed.kind === 'unknown') return 'SysEx (not a MODX message)';
    const addr = toHex(parsed.address);
    if (parsed.kind === 'bulkDump') {
      const rules = (list) => (list.length ? `ok (${list.join(' + ')})` : 'MISMATCH');
      const block = parsed.block
        ? `, block ${parsed.block.name} ${parsed.block.sizeOk ? `size ok (${parsed.block.size})` : `size MISMATCH (expected ${parsed.block.size})`}`
        : '';
      return `bulkDump @ ${addr}, ${parsed.data.length} data bytes${block}, byte count ${parsed.byteCount} ${rules(parsed.byteCountMatches)}, checksum ${rules(parsed.checksumMatches)}`;
    }
    const data = parsed.data ? `, data ${toHex(parsed.data)}` : '';
    return `${parsed.kind} @ ${addr}${data}`;
  }
  const ch = (status & 0x0f) + 1;
  switch (status & 0xf0) {
    case 0xb0: return `ch ${ch} CC ${bytes[1]} = ${bytes[2]}`;
    case 0xc0: return `ch ${ch} Program Change ${bytes[1] + 1}`;
    case 0x90: return `ch ${ch} Note On ${bytes[1]} vel ${bytes[2]}`;
    case 0x80: return `ch ${ch} Note Off ${bytes[1]}`;
    default: return '';
  }
}

/** Notes, aftertouch, pitch bend and real-time bytes are hidden unless asked for. */
const isNoise = (bytes) => {
  const s = bytes[0];
  return s >= 0xf8 || [0x80, 0x90, 0xa0, 0xd0, 0xe0].includes(s & 0xf0);
};

const hexPreview = (bytes) =>
  bytes.length <= HEX_PREVIEW_BYTES ? toHex(bytes) : `${toHex(bytes.slice(0, HEX_PREVIEW_BYTES))} … (${bytes.length} bytes)`;

// ---------------------------------------------------------------------------
// App
// ---------------------------------------------------------------------------

export function mountApp({ midi, library, sounds, prefs }) {
  let patch = null; // working copy being edited
  let selected = 0; // selected Part index
  let dirty = false;
  let perform = false;
  let sending = null; // AbortController of the send in progress

  const el = {
    connect: $('connect'), status: $('status'), out: $('out'), in: $('in'),
    devnum: $('devnum'), settle: $('settle'), live: $('live'), autoSend: $('auto-send'),
    search: $('search'), list: $('patch-list'), note: $('library-note'), setNames: $('set-names'),
    name: $('patch-name'), set: $('patch-set'), notes: $('patch-notes'), dirty: $('dirty'),
    save: $('save-patch'), del: $('delete-patch'), send: $('send-patch'), sendStatus: $('send-status'),
    strips: $('strips'), fx: $('fx'), inspector: $('inspector'),
    log: $('log'), showNotes: $('show-notes'), reqAddr: $('req-addr'), reqStatus: $('req-status'),
  };

  const isSaved = () => library.get(patch.id) !== null;
  const freePart = () => {
    const used = new Set(patch.parts.map((p) => p.part));
    return [...Array(KEYBOARD_PART_COUNT).keys()].find((i) => !used.has(i));
  };
  const output = () => Boolean(midi.output);
  const livePossible = () => prefs.get('live') && output();

  // --- context handed to the render modules ----------------------------------

  const ctx = {
    get patch() { return patch; },
    get selected() { return selected; },
    get perform() { return perform; },
    sounds,
    markDirty,
    select,
    refreshStrips: () => renderStrips(ctx, el.strips),
    refreshInspector: () => renderInspector(ctx, el.inspector),
    pickSound,
    sendPart: (part) => sendParts([part], `layer ${part.part + 1}`),

    /** Layers are Parts 1–8: only those can be played from the keyboard. */
    canAddPart: () => freePart() !== undefined,

    addPart() {
      const free = freePart();
      if (free === undefined) return;
      patch.parts.push(createPart(free));
      patch.parts.sort((a, b) => a.part - b.part);
      selected = free;
      markDirty();
      renderCanvas();
    },

    removePart(part) {
      if (patch.parts.length <= 1) return setStatus(el.sendStatus, 'A patch needs at least one layer', 'warn');
      patch.parts = patch.parts.filter((p) => p !== part);
      if (selected === part.part) selected = patch.parts[0].part;
      markDirty();
      renderCanvas();
    },

    /** Live Control Change while editing. */
    sendControl(part, ctl, value) {
      if (value === null || !livePossible()) return;
      midi.send(controlChange(partChannel(part.part), ctl.cc, value));
    },

    /** Live play-setting change (keyboard control, range, transpose, mute). */
    sendPlay(part, key, value) {
      if (value === null || !livePossible()) return;
      midi.send(buildPlayStep(part, key, value, midi.deviceNumber).bytes);
    },

    /** Live effect change while editing: `key` is 'on' or one of the unit's control keys. */
    sendFx(unit, key, value) {
      if (value === null || !livePossible()) return;
      const control = unit.controls.find((c) => c.key === key);
      const address = unit.address(key === 'on' ? 'SWITCH' : control.param);
      midi.sendParameterChange(address, [key === 'on' ? Number(value) : value]);
    },

    audition(part, down) {
      if (!output()) return setStatus(el.sendStatus, 'Connect MIDI and choose an output first', 'warn');
      const ch = partChannel(part.part);
      midi.send(down ? noteOn(ch, AUDITION_NOTE, 100) : noteOff(ch, AUDITION_NOTE));
    },
  };

  // --- connection --------------------------------------------------------------

  function fillPortSelect(select, ports, current) {
    select.replaceChildren(
      h('option', { value: '' }, ports.length ? '— none —' : '(no ports)'),
      ...ports.map((p) => h('option', { value: p.id }, p.name ?? p.id)),
    );
    select.value = current?.id ?? '';
    select.disabled = !midi.connected;
  }

  // Identity check: proves the ports reach a MODX and that SysEx gets through.
  let identity = null; // e.g. "MODX8 v1.0" once the MODX has answered
  let identityNote = ''; // why there was no answer
  let checkedPair = '';
  let identityTimer = null;

  function checkConnection() {
    clearTimeout(identityTimer);
    identity = null;
    identityNote = '';
    if (!midi.output || !midi.input) {
      identityNote = 'choose both an input and an output in Settings to check the MODX is answering';
      return refreshPorts();
    }
    checkedPair = `${midi.output.id}|${midi.input.id}`;
    midi.send(buildIdentityRequest(0));
    identityTimer = setTimeout(() => {
      identityNote = 'no reply to the identity request — check the input port, MIDI IN/OUT = USB and the Device Number on the MODX';
      refreshPorts();
    }, 1500);
    refreshPorts();
  }

  function refreshPorts() {
    fillPortSelect(el.out, midi.outputs, midi.output);
    fillPortSelect(el.in, midi.inputs, midi.input);
    el.connect.hidden = midi.connected;
    if (!midi.connected) return;
    if (!midi.output) return setStatus(el.status, 'Connected — choose an output in Settings', 'warn');
    if (midi.input && checkedPair !== `${midi.output.id}|${midi.input.id}`) return checkConnection();
    const base = `Connected → ${midi.output.name}`;
    if (identity) setStatus(el.status, `${base} · ${identity}`, 'ok');
    else setStatus(el.status, identityNote ? `${base} — ${identityNote}` : base, identityNote ? 'warn' : 'ok');
  }

  async function connect() {
    if (!midi.supported) return setStatus(el.status, 'Web MIDI is not available — use Chrome', 'error');
    try {
      await midi.connect();
    } catch (err) {
      setStatus(el.status, `MIDI access failed: ${err.message || err.name} (SysEx permission is required)`, 'error');
    }
  }

  el.connect.addEventListener('click', connect);
  el.out.addEventListener('change', () => midi.selectOutput(el.out.value));
  el.in.addEventListener('change', () => midi.selectInput(el.in.value));
  midi.addEventListener('ports', refreshPorts);

  // Preferences
  midi.deviceNumber = prefs.get('deviceNumber');
  el.devnum.value = midi.deviceNumber;
  el.settle.value = prefs.get('settleMs');
  el.live.checked = prefs.get('live');
  el.autoSend.checked = prefs.get('autoSend');
  el.devnum.addEventListener('input', () => {
    midi.deviceNumber = clampInt(el.devnum.value, 0, 15, midi.deviceNumber);
    prefs.set('deviceNumber', midi.deviceNumber);
  });
  el.settle.addEventListener('input', () => prefs.set('settleMs', clampInt(el.settle.value, 0, 5000, prefs.get('settleMs'))));
  el.live.addEventListener('change', () => prefs.set('live', el.live.checked));
  el.autoSend.addEventListener('change', () => prefs.set('autoSend', el.autoSend.checked));

  $('check-connection').addEventListener('click', () => {
    if (!midi.connected) return setStatus(el.status, 'Press Connect MIDI first', 'warn');
    checkedPair = '';
    refreshPorts();
  });

  $('panic').addEventListener('click', () => {
    if (!output()) return setStatus(el.status, 'Choose a MIDI output first', 'warn');
    for (let ch = 0; ch < 16; ch++) midi.send(allSoundOff(ch)), midi.send(allNotesOff(ch));
  });

  // --- monitor -----------------------------------------------------------------

  const logLines = [];
  midi.addEventListener('message', (e) => {
    const { direction, bytes, parsed } = e.detail;
    if (direction === 'in' && parsed?.kind === 'identityReply') {
      clearTimeout(identityTimer);
      identityNote = '';
      identity = `${parsed.model ?? 'unknown device'} v${parsed.version.toFixed(1)}`;
      refreshPorts();
    }
    if (!el.showNotes.checked && isNoise(bytes)) return;
    const note = describeMessage(e.detail);
    logLines.push(`${direction === 'in' ? 'IN ' : 'OUT'}  ${hexPreview(bytes)}${note ? `   ${note}` : ''}`);
    if (logLines.length > LOG_LIMIT) logLines.splice(0, logLines.length - LOG_LIMIT);
    el.log.textContent = logLines.join('\n');
    el.log.scrollTop = el.log.scrollHeight;
  });
  $('clear-log').addEventListener('click', () => {
    logLines.length = 0;
    el.log.textContent = '';
  });

  function sendRequest(kind) {
    try {
      const address = fromHex(el.reqAddr.value);
      if (address.length !== 3) throw new Error('Address needs exactly 3 hex bytes, e.g. 30 40 00');
      if (kind === 'dump') midi.sendDumpRequest(address);
      else midi.sendParameterRequest(address);
      setStatus(el.reqStatus, 'Request sent — watch the monitor for a reply', 'ok');
    } catch (err) {
      setStatus(el.reqStatus, err.message, 'error');
    }
  }
  $('req-dump').addEventListener('click', () => sendRequest('dump'));
  $('req-param').addEventListener('click', () => sendRequest('param'));

  // --- sending -----------------------------------------------------------------

  /**
   * Send Parts (and, for a whole patch, its effect settings). A newer send cancels one still
   * in progress, so tapping through patches in Perform mode always ends on the last one.
   */
  async function sendParts(parts, what, { withFx = false } = {}) {
    if (!output()) return setStatus(el.sendStatus, 'Connect MIDI and choose an output first', 'warn');
    sending?.abort();
    const mine = new AbortController();
    sending = mine;
    try {
      const plan = buildSendPlan(parts, {
        settleMs: clampInt(el.settle.value, 0, 5000, DEFAULT_SETTLE_MS),
        deviceNumber: midi.deviceNumber,
        fx: withFx ? patch.fx : null,
      });
      await midi.runPlan(plan, {
        signal: mine.signal,
        onStep: (step, i, n) => setStatus(el.sendStatus, `Sending ${i + 1}/${n}: ${step.label}`),
      });
      const count = plan.filter((s) => s.type === 'midi').length;
      setStatus(el.sendStatus, `Sent ${what} (${count} messages). Press [STORE] on the MODX to keep it.`, 'ok');
    } catch (err) {
      if (err.name !== 'AbortError') setStatus(el.sendStatus, `Send failed: ${err.message}`, 'error');
    } finally {
      if (sending === mine) sending = null;
    }
  }

  const sendPatch = () => sendParts(patch.parts, `"${patch.name || 'Untitled'}"`, { withFx: true });
  el.send.addEventListener('click', sendPatch);

  // --- sound picker ----------------------------------------------------------------

  async function pickSound(part) {
    select(part.part);
    const chosen = await openSoundPicker({
      part,
      sounds,
      midi,
      live: livePossible,
      preview: (choice) => {
        for (const step of buildLoadSteps({ ...part, bank: choice.bank, program: choice.program })) midi.send(step.bytes);
      },
    });
    if (chosen) {
      part.bank = chosen.bank;
      part.program = chosen.program;
      markDirty();
      if (livePossible()) sendParts([part], `layer ${part.part + 1}`); // reload + re-apply its controls
    }
    renderCanvas(); // names may have been added even if the pick was cancelled
  }

  // --- patch list ----------------------------------------------------------------------

  /** In Perform mode there is nothing to lose: faders are momentary. */
  const confirmDiscard = () => perform || !dirty || window.confirm('Discard unsaved changes to this patch?');

  function renderLibrary() {
    const q = el.search.value.trim().toLowerCase();
    // The working copy replaces its saved version so renames show up immediately.
    const items = [...library.list().filter((p) => p.id !== patch.id), patch]
      .filter((p) => p.id === patch.id || !q || `${p.name} ${p.set}`.toLowerCase().includes(q));
    const bySet = Map.groupBy(items, (p) => p.set);
    const names = [...bySet.keys()].sort((a, b) => (a === '' ? 1 : b === '' ? -1 : byName(a, b)));
    const saved = isSaved();

    el.list.replaceChildren(...names.flatMap((set) => [
      h('h3', { class: 'set-title' }, set || 'No set'),
      h('ul', {}, ...bySet.get(set)
        .sort((a, b) => byName(a.name, b.name))
        .map((p) => {
          const current = p.id === patch.id;
          return h('li', {}, h('button', {
            type: 'button',
            class: `patch-item${current && !saved ? ' unsaved' : ''}`,
            'aria-current': String(current),
            onclick: () => selectPatch(p.id),
          },
          h('span', { class: 'patch-item-name' }, p.name || 'Untitled'),
          h('small', {}, current && !saved ? 'not saved' : `${p.parts.length} layer${p.parts.length === 1 ? '' : 's'}`)));
        })),
    ]));

    el.setNames.replaceChildren(...library.setNames().map((s) => h('option', { value: s })));
    el.note.hidden = library.persistent;
    el.note.textContent = library.persistent
      ? ''
      : 'Browser storage is unavailable, so patches will be lost when you reload. Use Export backup to keep them.';
  }

  function selectPatch(id) {
    if (id === patch.id || !confirmDiscard()) return;
    const next = library.get(id);
    if (!next) return;
    loadPatch(next, { send: perform || prefs.get('autoSend') });
  }

  el.search.addEventListener('input', renderLibrary);
  $('new-patch').addEventListener('click', () => {
    if (confirmDiscard()) loadPatch(createPatch());
  });

  // --- patch bar -----------------------------------------------------------------------

  function renderDirty() {
    el.dirty.hidden = !(dirty || !isSaved());
    el.del.disabled = !isSaved();
  }

  function markDirty() {
    dirty = true;
    renderDirty();
  }

  function select(partIndex) {
    selected = partIndex;
    for (const s of el.strips.querySelectorAll('.strip')) s.classList.toggle('selected', Number(s.dataset.part) === partIndex);
    renderInspector(ctx, el.inspector);
  }

  function renderCanvas() {
    renderStrips(ctx, el.strips);
    renderFx(ctx, el.fx);
    renderInspector(ctx, el.inspector);
  }

  function loadPatch(next, { send = false } = {}) {
    patch = next;
    dirty = false;
    selected = next.parts[0].part;
    el.name.value = patch.name;
    el.set.value = patch.set;
    el.notes.value = patch.notes;
    setStatus(el.sendStatus, '');
    renderCanvas();
    renderLibrary();
    renderDirty();
    if (send) sendPatch();
  }

  el.name.addEventListener('input', () => {
    patch.name = el.name.value;
    markDirty();
    renderLibrary();
  });
  el.set.addEventListener('input', () => {
    patch.set = el.set.value;
    markDirty();
    renderLibrary();
  });
  el.notes.addEventListener('input', () => {
    patch.notes = el.notes.value;
    markDirty();
  });

  el.save.addEventListener('click', () => {
    try {
      const keep = selected;
      loadPatch(library.save(patch));
      select(keep);
      setStatus(el.sendStatus, 'Saved', 'ok');
    } catch (err) {
      setStatus(el.sendStatus, `Could not save: ${err.message}`, 'error');
    }
  });

  // Duplicate copies what is on screen (including unsaved edits) into a new saved patch.
  $('duplicate-patch').addEventListener('click', () => {
    try {
      loadPatch(library.save({ ...structuredClone(patch), id: newId(), name: `${patch.name} copy` }));
    } catch (err) {
      setStatus(el.sendStatus, `Could not duplicate: ${err.message}`, 'error');
    }
  });

  el.del.addEventListener('click', () => {
    if (!window.confirm(`Delete "${patch.name}"? This cannot be undone.`)) return;
    library.remove(patch.id);
    const next = library.list()[0];
    loadPatch(next ? library.get(next.id) : createPatch());
  });

  // --- backup ----------------------------------------------------------------------------

  $('export-patches').addEventListener('click', () => {
    const url = URL.createObjectURL(new Blob([exportBackup(library, sounds)], { type: 'application/json' }));
    const a = h('a', { href: url, download: `modx-patch-builder-${new Date().toISOString().slice(0, 10)}.json` });
    document.body.append(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  });

  $('import-patches').addEventListener('click', () => $('import-file').click());
  $('import-file').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    try {
      const res = importBackup(await file.text(), library, sounds);
      renderLibrary();
      renderCanvas();
      const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
      const skipped = res.errors.length ? ` Skipped ${res.errors.length}: ${res.errors.join('; ')}` : '';
      setStatus(el.sendStatus, `Imported ${plural(res.patches, 'patch', 'patches')} and ${plural(res.sounds, 'sound name', 'sound names')}.${skipped}`, res.errors.length ? 'warn' : 'ok');
    } catch (err) {
      setStatus(el.sendStatus, `Import failed: ${err.message}`, 'error');
    }
  });

  // --- modes -------------------------------------------------------------------------------

  function setMode(next) {
    perform = next === 'perform';
    document.body.classList.toggle('perform', perform);
    $('mode-edit').setAttribute('aria-pressed', String(!perform));
    $('mode-perform').setAttribute('aria-pressed', String(perform));
    $('settings').open = false;
  }
  $('mode-edit').addEventListener('click', () => setMode('edit'));
  $('mode-perform').addEventListener('click', () => setMode('perform'));

  // Perform mode: Up / Down step through patches (when nothing is being typed into).
  document.addEventListener('keydown', (e) => {
    if (!perform || (e.key !== 'ArrowDown' && e.key !== 'ArrowUp')) return;
    const t = e.target;
    if (t !== document.body && !(t instanceof HTMLButtonElement && t.classList.contains('patch-item'))) return;
    const buttons = [...el.list.querySelectorAll('.patch-item')];
    const index = buttons.findIndex((b) => b.getAttribute('aria-current') === 'true');
    const next = buttons[index + (e.key === 'ArrowDown' ? 1 : -1)];
    if (!next) return;
    e.preventDefault();
    next.click();
    el.list.querySelector('.patch-item[aria-current="true"]')?.focus();
  });

  // --- start ----------------------------------------------------------------------------------

  refreshPorts();
  if (!midi.supported) setStatus(el.status, 'Web MIDI is not available — use Chrome', 'error');
  else {
    // Chrome remembers the SysEx grant per origin: reconnect silently if it was already given,
    // never trigger the permission prompt without a click.
    globalThis.navigator.permissions
      ?.query({ name: 'midi', sysex: true })
      .then((p) => p.state === 'granted' && connect())
      .catch(() => {});
  }

  const newest = library.list().sort((a, b) => b.updated.localeCompare(a.updated))[0];
  loadPatch(newest ? library.get(newest.id) : createPatch());
}
