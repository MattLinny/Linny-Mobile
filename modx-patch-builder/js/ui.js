// DOM layer: binds the static layout in index.html, renders the library list and the patch
// editor, and wires buttons to midi.js / library.js / patch.js. No innerHTML anywhere —
// everything user-typed goes through textContent.

import { BANKS, BANK_SELECT, PART_COUNT, PROGRAM_COUNT, CC_CENTER, bankLsb, partChannel } from './modx-map.js';
import { PART_CONTROLS, createPatch, createPart, buildSendPlan, newId, DEFAULT_SETTLE_MS } from './patch.js';
import { controlChange, noteOn, noteOff, allNotesOff } from './midi.js';
import { toHex, fromHex } from './sysex.js';

const AUDITION_NOTE = 60; // C4
const LOG_LIMIT = 300;
const HEX_PREVIEW_BYTES = 24;

const $ = (id) => document.getElementById(id);

/** Tiny element factory. `value` is applied last so range min/max/options exist first. */
function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  let value;
  for (const [key, val] of Object.entries(props)) {
    if (key === 'value') value = val;
    else if (key === 'class') el.className = val;
    else if (key.startsWith('on') && typeof val === 'function') el.addEventListener(key.slice(2), val);
    else if (val === true) el.setAttribute(key, '');
    else if (val !== false && val != null) el.setAttribute(key, val);
  }
  el.append(...children.flat().filter((c) => c != null && c !== false));
  if (value !== undefined) el.value = value;
  return el;
}

const clampInt = (raw, min, max, fallback) => {
  const n = Number.parseInt(raw, 10);
  return Number.isNaN(n) ? fallback : Math.min(max, Math.max(min, n));
};

function formatControl(ctl, value) {
  if (value === null) return '—';
  if (ctl.key === 'pan') return value === CC_CENTER ? 'C' : value < CC_CENTER ? `L${CC_CENTER - value}` : `R${value - CC_CENTER}`;
  if (ctl.centered) {
    const offset = value - CC_CENTER;
    return offset > 0 ? `+${offset}` : String(offset);
  }
  return String(value);
}

// ---------------------------------------------------------------------------
// MIDI monitor text
// ---------------------------------------------------------------------------

function describeMessage({ bytes, parsed }) {
  const status = bytes[0];
  if (status === 0xf0) {
    if (!parsed || parsed.kind === 'unknown') return 'SysEx (not a MODX message)';
    const addr = toHex(parsed.address);
    if (parsed.kind === 'bulkDump') {
      const count = parsed.byteCountOk ? 'ok' : 'MISMATCH';
      const sum = parsed.checksumMatches.length ? `ok (${parsed.checksumMatches.join(' + ')})` : 'MISMATCH';
      return `bulkDump @ ${addr}, ${parsed.data.length} data bytes, byte count ${count}, checksum ${sum}`;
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

function hexPreview(bytes) {
  if (bytes.length <= HEX_PREVIEW_BYTES) return toHex(bytes);
  return `${toHex(bytes.slice(0, HEX_PREVIEW_BYTES))} … (${bytes.length} bytes)`;
}

// ---------------------------------------------------------------------------
// App
// ---------------------------------------------------------------------------

export function mountApp({ midi, library }) {
  let patch = null; // working copy being edited
  let dirty = false;
  let busy = false;

  const el = {
    connect: $('connect'), out: $('out'), in: $('in'), devnum: $('devnum'), panic: $('panic'), status: $('status'),
    list: $('patch-list'), note: $('library-note'),
    name: $('patch-name'), notes: $('patch-notes'), dirty: $('dirty'), parts: $('parts'),
    addPart: $('add-part'), save: $('save-patch'), dup: $('duplicate-patch'), del: $('delete-patch'),
    send: $('send-patch'), settle: $('settle'), live: $('live'), sendStatus: $('send-status'),
    log: $('log'), showNotes: $('show-notes'), reqAddr: $('req-addr'), reqStatus: $('req-status'),
  };

  const setStatus = (node, text, kind = '') => {
    node.textContent = text;
    node.dataset.kind = kind;
  };

  // --- connection ----------------------------------------------------------

  function fillPortSelect(select, ports, current) {
    select.replaceChildren(
      h('option', { value: '' }, ports.length ? '— none —' : '(no ports)'),
      ...ports.map((p) => h('option', { value: p.id }, p.name ?? p.id)),
    );
    select.value = current?.id ?? '';
    select.disabled = !midi.connected;
  }

  function refreshPorts() {
    fillPortSelect(el.out, midi.outputs, midi.output);
    fillPortSelect(el.in, midi.inputs, midi.input);
    if (!midi.connected) return;
    setStatus(
      el.status,
      midi.output ? `Connected → ${midi.output.name}` : 'Connected — choose an output',
      midi.output ? 'ok' : 'warn',
    );
  }

  async function connect() {
    if (!midi.supported) {
      setStatus(el.status, 'Web MIDI is not available — use Chrome', 'error');
      return;
    }
    try {
      await midi.connect();
    } catch (err) {
      setStatus(el.status, `MIDI access failed: ${err.message || err.name} (SysEx permission is required)`, 'error');
    }
  }
  el.connect.addEventListener('click', connect);
  el.out.addEventListener('change', () => midi.selectOutput(el.out.value));
  el.in.addEventListener('change', () => midi.selectInput(el.in.value));
  el.devnum.addEventListener('input', () => {
    midi.deviceNumber = clampInt(el.devnum.value, 0, 15, midi.deviceNumber);
  });
  midi.addEventListener('ports', refreshPorts);

  el.panic.addEventListener('click', () => {
    if (!midi.output) return setStatus(el.status, 'Choose a MIDI output first', 'warn');
    for (let ch = 0; ch < 16; ch++) midi.send(allNotesOff(ch));
  });

  // --- monitor -------------------------------------------------------------

  const logLines = [];
  midi.addEventListener('message', (e) => {
    const { direction, bytes } = e.detail;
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

  // --- library list --------------------------------------------------------

  function confirmDiscard() {
    return !dirty || window.confirm('Discard unsaved changes to this patch?');
  }

  const isSaved = () => library.get(patch.id) !== null;

  function renderLibrary() {
    const items = library.list().map((p) =>
      h('li', {}, h('button', {
        type: 'button',
        class: 'patch-item',
        'aria-current': p.id === patch.id ? 'true' : null,
        onclick: () => {
          if (p.id === patch.id || !confirmDiscard()) return;
          loadPatch(library.get(p.id));
        },
      }, p.name, h('small', {}, `${p.parts.length} part${p.parts.length === 1 ? '' : 's'}`))),
    );
    if (!isSaved()) {
      items.unshift(h('li', {}, h('button', { type: 'button', class: 'patch-item unsaved', 'aria-current': 'true' }, patch.name || 'Untitled', h('small', {}, 'not saved yet'))));
    }
    el.list.replaceChildren(...items);

    el.note.hidden = library.persistent;
    el.note.textContent = library.persistent
      ? ''
      : 'Browser storage is unavailable, so patches will be lost when you reload. Use Export to keep them.';
  }

  function renderDirty() {
    el.dirty.hidden = !(dirty || !isSaved());
    el.del.disabled = !isSaved();
  }

  function markDirty() {
    dirty = true;
    renderDirty();
  }

  function loadPatch(next, { asDirty = false } = {}) {
    patch = next;
    dirty = asDirty;
    el.name.value = patch.name;
    el.notes.value = patch.notes;
    setStatus(el.sendStatus, '');
    renderParts();
    renderLibrary();
    renderDirty();
  }

  $('new-patch').addEventListener('click', () => {
    if (confirmDiscard()) loadPatch(createPatch());
  });

  el.name.addEventListener('input', () => {
    patch.name = el.name.value;
    markDirty();
  });
  el.notes.addEventListener('input', () => {
    patch.notes = el.notes.value;
    markDirty();
  });

  el.save.addEventListener('click', () => {
    try {
      loadPatch(library.save(patch));
      setStatus(el.sendStatus, 'Saved', 'ok');
    } catch (err) {
      setStatus(el.sendStatus, `Could not save: ${err.message}`, 'error');
    }
  });

  // Duplicate copies what is on screen (including unsaved edits) into a new saved patch.
  el.dup.addEventListener('click', () => {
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

  $('export-patches').addEventListener('click', () => {
    const url = URL.createObjectURL(new Blob([library.exportJson()], { type: 'application/json' }));
    const a = h('a', { href: url, download: `modx-patches-${new Date().toISOString().slice(0, 10)}.json` });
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
      const { added, errors } = library.importJson(await file.text());
      renderLibrary();
      const skipped = errors.length ? ` Skipped ${errors.length}: ${errors.join('; ')}` : '';
      setStatus(el.sendStatus, `Imported ${added.length} patch${added.length === 1 ? '' : 'es'}.${skipped}`, errors.length ? 'warn' : 'ok');
    } catch (err) {
      setStatus(el.sendStatus, `Import failed: ${err.message}`, 'error');
    }
  });

  // --- parts ---------------------------------------------------------------

  function renderParts() {
    el.parts.replaceChildren(...patch.parts.map(partCard));
    el.addPart.disabled = patch.parts.length >= PART_COUNT;
  }

  el.addPart.addEventListener('click', () => {
    const used = new Set(patch.parts.map((p) => p.part));
    const free = [...Array(PART_COUNT).keys()].find((i) => !used.has(i));
    if (free === undefined) return;
    patch.parts.push(createPart(free));
    patch.parts.sort((a, b) => a.part - b.part);
    renderParts();
    markDirty();
  });

  function partCard(p) {
    const channel = partChannel(p.part);

    // Sound selection ---------------------------------------------------------
    const bankType = h('select', { 'aria-label': 'Bank type' },
      ...Object.entries(BANKS).map(([type, b]) => h('option', { value: type }, b.label)));
    bankType.value = p.bank.type;
    const bankNumber = h('input', { type: 'number', class: 'narrow', 'aria-label': 'Bank number' });
    const program = h('input', { type: 'number', min: 1, max: PROGRAM_COUNT, class: 'narrow', 'aria-label': 'Program number', value: p.program + 1 });
    const hint = h('span', { class: 'hint mono' });

    const syncBank = () => {
      const bank = BANKS[p.bank.type];
      bankNumber.min = bank.first;
      bankNumber.max = bank.last;
      bankNumber.value = p.bank.number;
      hint.textContent = `MSB ${BANK_SELECT.SINGLE_PART_MSB} · LSB ${bankLsb(p.bank.type, p.bank.number)} · PC ${p.program} · ch ${channel + 1}`;
    };
    syncBank();

    bankType.addEventListener('change', () => {
      const bank = BANKS[bankType.value];
      p.bank = { type: bankType.value, number: Math.min(Math.max(p.bank.number, bank.first), bank.last) };
      syncBank();
      markDirty();
    });
    bankNumber.addEventListener('input', () => {
      const bank = BANKS[p.bank.type];
      p.bank.number = clampInt(bankNumber.value, bank.first, bank.last, p.bank.number);
      syncBank();
      markDirty();
    });
    // Re-show the clamped value once the user leaves the field, not mid-typing.
    bankNumber.addEventListener('change', syncBank);
    program.addEventListener('input', () => {
      p.program = clampInt(program.value, 1, PROGRAM_COUNT, p.program + 1) - 1;
      syncBank();
      markDirty();
    });
    program.addEventListener('change', () => {
      program.value = p.program + 1;
    });

    // Header actions ------------------------------------------------------------
    const label = h('input', { type: 'text', class: 'part-label', maxlength: 40, placeholder: 'Label, e.g. Grand piano', 'aria-label': 'Part label', value: p.label });
    label.addEventListener('input', () => {
      p.label = label.value;
      markDirty();
    });

    let held = false;
    const release = () => {
      if (!held) return;
      held = false;
      if (midi.output) midi.send(noteOff(channel, AUDITION_NOTE));
    };
    const audition = h('button', { type: 'button', class: 'audition', title: 'Hold to play C4 on this Part' }, 'Hold to play');
    audition.addEventListener('pointerdown', (e) => {
      if (!midi.output) return setStatus(el.sendStatus, 'Choose a MIDI output first', 'warn');
      audition.setPointerCapture(e.pointerId);
      held = true;
      midi.send(noteOn(channel, AUDITION_NOTE, 100));
    });
    for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) audition.addEventListener(type, release);

    const sendPart = h('button', { type: 'button', onclick: () => sendParts([p], `Part ${p.part + 1}`) }, 'Send part');
    const remove = h('button', {
      type: 'button',
      class: 'danger',
      disabled: patch.parts.length <= 1,
      onclick: () => {
        patch.parts = patch.parts.filter((x) => x !== p);
        renderParts();
        markDirty();
      },
    }, 'Remove');

    return h('article', { class: 'part' },
      h('header', { class: 'part-head' },
        h('h3', {}, `Part ${p.part + 1}`),
        label, audition, sendPart, remove),
      h('div', { class: 'sound' },
        h('label', {}, 'Bank ', bankType, ' ', bankNumber),
        h('label', {}, 'Program ', program),
        hint),
      h('div', { class: 'controls' }, PART_CONTROLS.map((ctl) => controlRow(p, ctl, channel))),
    );
  }

  function controlRow(p, ctl, channel) {
    const initial = p.controls[ctl.key];
    const on = h('input', { type: 'checkbox', checked: initial !== null, 'aria-label': `Send ${ctl.label}` });
    const range = h('input', { type: 'range', min: 0, max: 127, disabled: initial === null, 'aria-label': ctl.label, value: initial ?? ctl.initial });
    const readout = h('output', {}, formatControl(ctl, initial));

    on.addEventListener('change', () => {
      p.controls[ctl.key] = on.checked ? Number(range.value) : null;
      range.disabled = !on.checked;
      readout.textContent = formatControl(ctl, p.controls[ctl.key]);
      markDirty();
    });
    range.addEventListener('input', () => {
      const value = Number(range.value);
      p.controls[ctl.key] = value;
      readout.textContent = formatControl(ctl, value);
      markDirty();
      if (el.live.checked && midi.output) midi.send(controlChange(channel, ctl.cc, value));
    });

    return h('div', { class: 'ctl' },
      h('label', { class: 'ctl-name' }, on, ` ${ctl.label}`),
      range,
      readout);
  }

  // --- sending -------------------------------------------------------------

  function setBusy(value) {
    busy = value;
    el.send.disabled = value;
    for (const b of el.parts.querySelectorAll('button')) b.disabled = value || (b.classList.contains('danger') && patch.parts.length <= 1);
  }

  async function sendParts(parts, what) {
    if (busy) return;
    if (!midi.output) return setStatus(el.sendStatus, 'Connect MIDI and choose an output first', 'warn');
    try {
      const settleMs = clampInt(el.settle.value, 0, 5000, DEFAULT_SETTLE_MS);
      const plan = buildSendPlan(parts, { settleMs });
      setBusy(true);
      await midi.runPlan(plan, {
        onStep: (step, i, n) => setStatus(el.sendStatus, `Sending ${i + 1}/${n}: ${step.label}`),
      });
      setStatus(el.sendStatus, `Sent ${what} (${plan.filter((s) => s.type === 'midi').length} messages). Press [STORE] on the MODX to keep it.`, 'ok');
    } catch (err) {
      setStatus(el.sendStatus, `Send failed: ${err.message}`, 'error');
    } finally {
      setBusy(false);
    }
  }

  el.send.addEventListener('click', () => sendParts(patch.parts, `"${patch.name || 'Untitled'}"`));

  // --- start ---------------------------------------------------------------

  el.settle.value = DEFAULT_SETTLE_MS;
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
