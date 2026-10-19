// Sound picker: a modal dialog for choosing a Performance bank + program for one Part.
//
//  * "My Sounds": the player's named sounds, searchable and filterable by category.
//  * "By number": pick a bank and click any of the 128 programs; named ones are marked.
//  * "Learn": choose the sound on the MODX itself and the picker follows it (needs a MIDI
//    input and Bank Select / Program Change transmit enabled on the MODX).
//
// While the dialog is open, every selection is previewed on the Part (when `live()` is true),
// so you hear what you pick. Cancel restores the Part's original sound.

import { BANKS, BANK_SELECT, PROGRAM_COUNT, CC, bankFromLsb } from './modx-map.js';
import { SOUND_CATEGORIES } from './patch.js';
import { h, clampInt, pad3 } from './dom.js';

const same = (a, b) => a.bank.type === b.bank.type && a.bank.number === b.bank.number && a.program === b.program;
const slotLabel = (c) => `${BANKS[c.bank.type].label} ${c.bank.number} · ${pad3(c.program + 1)}`;

/**
 * Resolves to `{ bank, program }` when the user presses "Use sound", or null on cancel.
 * `preview(choice)` should load the choice onto the Part; `live()` says whether to call it.
 */
export function openSoundPicker({ part, sounds, midi, preview, live }) {
  return new Promise((resolve) => {
    const original = { bank: { ...part.bank }, program: part.program };
    let choice = structuredClone(original);
    let query = '';
    let category = '';
    let learning = false;
    const lastBank = new Map(); // channel → { msb, lsb } seen while learning

    // --- elements ------------------------------------------------------------
    const search = h('input', { type: 'search', placeholder: 'Search my sounds', 'aria-label': 'Search my sounds' });
    const chips = h('div', { class: 'chips' });
    const list = h('ul', { class: 'sound-list' });
    const bankType = h('select', { 'aria-label': 'Bank type' },
      ...Object.entries(BANKS).map(([type, b]) => h('option', { value: type }, b.label)));
    const bankNumber = h('input', { type: 'number', class: 'narrow', 'aria-label': 'Bank number' });
    const grid = h('div', { class: 'prog-grid', role: 'group', 'aria-label': 'Programs' });
    const learn = h('button', { type: 'button', class: 'learn', 'aria-pressed': 'false' }, 'Learn from MODX');
    const learnNote = h('span', { class: 'hint' });
    const summary = h('strong', { class: 'picker-summary' });
    const nameInput = h('input', { type: 'text', maxlength: 40, placeholder: 'Name this sound', 'aria-label': 'Sound name' });
    const categorySelect = h('select', { 'aria-label': 'Sound category' },
      ...SOUND_CATEGORIES.map((c) => h('option', { value: c }, c)));
    const saveName = h('button', { type: 'button' }, 'Save name');
    const nameNote = h('span', { class: 'hint' });

    const dialog = h('dialog', { class: 'picker', 'aria-label': `Choose a sound for layer ${part.part + 1}` },
      h('header', { class: 'picker-head' },
        h('h2', {}, `Choose a sound`, h('small', {}, `Layer ${part.part + 1}`)),
        h('button', { type: 'button', class: 'icon', 'aria-label': 'Close', onclick: () => dialog.close('cancel') }, '×')),
      h('div', { class: 'picker-body' },
        h('section', { class: 'picker-col' }, h('h3', {}, 'My sounds'), search, chips, list),
        h('section', { class: 'picker-col' },
          h('h3', {}, 'By number'),
          h('div', { class: 'row' }, bankType, bankNumber, learn),
          learnNote,
          grid)),
      h('footer', { class: 'picker-foot' },
        h('div', { class: 'picker-naming' }, summary, nameInput, categorySelect, saveName, nameNote),
        h('div', { class: 'row' },
          h('button', { type: 'button', onclick: () => dialog.close('cancel') }, 'Cancel'),
          h('button', { type: 'button', class: 'primary', onclick: () => dialog.close('use') }, 'Use sound'))));

    // --- rendering -------------------------------------------------------------
    function renderChips() {
      const present = new Set(sounds.list().map((s) => s.category));
      const cats = ['', ...SOUND_CATEGORIES.filter((c) => present.has(c))];
      chips.replaceChildren(...cats.map((c) => h('button', {
        type: 'button',
        class: 'chip',
        'aria-pressed': String(category === c),
        onclick: () => {
          category = c;
          renderChips();
          renderList();
        },
      }, c || 'All')));
    }

    function renderList() {
      const q = query.trim().toLowerCase();
      const items = sounds.list().filter((s) => (!category || s.category === category) && (!q || s.name.toLowerCase().includes(q)));
      if (items.length === 0) {
        list.replaceChildren(h('li', { class: 'empty' },
          sounds.list().length === 0
            ? 'No named sounds yet. Pick one by number, then give it a name below.'
            : 'No sounds match.'));
        return;
      }
      list.replaceChildren(...items.map((s) => h('li', {},
        h('button', {
          type: 'button',
          class: 'sound-item',
          'aria-current': String(same(s, choice)),
          onclick: () => select({ bank: { ...s.bank }, program: s.program }),
        }, h('span', { class: 'sound-item-name' }, s.name), h('small', {}, `${s.category} · ${slotLabel(s)}`)),
        h('button', {
          type: 'button',
          class: 'icon',
          'aria-label': `Forget the name "${s.name}"`,
          title: 'Forget this name',
          onclick: () => {
            sounds.remove(s.bank, s.program);
            refresh();
          },
        }, '×'))));
    }

    function renderGrid() {
      grid.replaceChildren(...Array.from({ length: PROGRAM_COUNT }, (_, i) => {
        const named = sounds.find(choice.bank, i);
        return h('button', {
          type: 'button',
          class: `prog${named ? ' named' : ''}`,
          'aria-pressed': String(i === choice.program),
          title: named ? `${i + 1} · ${named.name}` : String(i + 1),
          onclick: () => select({ bank: choice.bank, program: i }),
        }, String(i + 1));
      }));
    }

    function refresh() {
      const named = sounds.find(choice.bank, choice.program);
      summary.textContent = `${named ? `${named.name} — ` : ''}${slotLabel(choice)}`;
      bankType.value = choice.bank.type;
      bankNumber.min = BANKS[choice.bank.type].first;
      bankNumber.max = BANKS[choice.bank.type].last;
      bankNumber.value = choice.bank.number;
      nameInput.value = named?.name ?? '';
      categorySelect.value = named?.category ?? 'Other';
      nameNote.textContent = '';
      renderChips();
      renderList();
      renderGrid();
    }

    function select(next, { send = true } = {}) {
      choice = next;
      refresh();
      if (send && live()) preview(choice);
    }

    // --- events ----------------------------------------------------------------
    search.addEventListener('input', () => {
      query = search.value;
      renderList();
    });
    bankType.addEventListener('change', () => {
      const bank = BANKS[bankType.value];
      select({ bank: { type: bankType.value, number: Math.min(Math.max(choice.bank.number, bank.first), bank.last) }, program: choice.program });
    });
    bankNumber.addEventListener('input', () => {
      const bank = BANKS[choice.bank.type];
      const number = clampInt(bankNumber.value, bank.first, bank.last, choice.bank.number);
      if (number !== choice.bank.number) select({ bank: { type: choice.bank.type, number }, program: choice.program });
    });
    saveName.addEventListener('click', () => {
      try {
        sounds.save({ name: nameInput.value, category: categorySelect.value, bank: choice.bank, program: choice.program });
        refresh();
        nameNote.textContent = 'Saved';
      } catch (err) {
        nameNote.textContent = err.message;
      }
    });
    nameInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        saveName.click();
      }
    });

    // Learn: follow Bank Select + Program Change coming from the MODX.
    function onMessage(e) {
      const { direction, bytes } = e.detail;
      if (!learning || direction !== 'in') return;
      const ch = bytes[0] & 0x0f;
      const type = bytes[0] & 0xf0;
      const bank = lastBank.get(ch) ?? {};
      if (type === 0xb0 && bytes[1] === CC.BANK_SELECT_MSB) lastBank.set(ch, { ...bank, msb: bytes[2] });
      else if (type === 0xb0 && bytes[1] === CC.BANK_SELECT_LSB) lastBank.set(ch, { ...bank, lsb: bytes[2] });
      else if (type === 0xc0) {
        const found = (bank.msb === BANK_SELECT.SINGLE_PART_MSB || bank.msb === BANK_SELECT.MULTI_PART_MSB) && bankFromLsb(bank.lsb);
        if (found) {
          select({ bank: found, program: bytes[1] }, { send: false });
          learnNote.textContent = `Heard ${slotLabel(choice)}`;
        } else {
          learnNote.textContent = 'Heard a sound outside the Preset / User / Library performance banks — ignored.';
        }
      }
    }
    midi.addEventListener('message', onMessage);
    learn.addEventListener('click', () => {
      learning = !learning;
      learn.setAttribute('aria-pressed', String(learning));
      learn.textContent = learning ? 'Listening…' : 'Learn from MODX';
      learnNote.textContent = !learning ? '' : midi.input
        ? 'Choose a sound on the MODX; it will appear here.'
        : 'No MIDI input selected — choose one in Settings first.';
    });

    dialog.addEventListener('close', () => {
      midi.removeEventListener('message', onMessage);
      const used = dialog.returnValue === 'use';
      if (!used && !same(choice, original) && live()) preview(original);
      dialog.remove();
      resolve(used ? { bank: choice.bank, program: choice.program } : null);
    });

    refresh();
    document.body.append(dialog);
    dialog.showModal();
    search.focus();
  });
}
