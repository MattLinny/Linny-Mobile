import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  Library,
  SoundLibrary,
  Preferences,
  DEFAULT_PREFS,
  exportBackup,
  importBackup,
  soundKey,
  STORAGE_KEY,
  SOUNDS_KEY,
  PREFS_KEY,
} from '../js/library.js';
import { createPatch } from '../js/patch.js';

function memoryStorage(initial = {}) {
  const data = { ...initial };
  return {
    data,
    getItem: (k) => (k in data ? data[k] : null),
    setItem: (k, v) => void (data[k] = String(v)),
    removeItem: (k) => void delete data[k],
  };
}

test('save, get, list (sorted by name) and remove', () => {
  const lib = new Library(memoryStorage());
  const b = lib.save(createPatch('Bravo'));
  lib.save(createPatch('alpha'));
  assert.deepEqual(lib.list().map((p) => p.name), ['alpha', 'Bravo']);
  assert.equal(lib.get(b.id).name, 'Bravo');
  assert.equal(lib.remove(b.id), true);
  assert.equal(lib.remove(b.id), false);
  assert.equal(lib.get(b.id), null);
});

test('get returns a copy, not the stored object', () => {
  const lib = new Library(null);
  const saved = lib.save(createPatch('A'));
  const copy = lib.get(saved.id);
  copy.name = 'changed';
  assert.equal(lib.get(saved.id).name, 'A');
});

test('patches persist across Library instances', () => {
  const storage = memoryStorage();
  const first = new Library(storage);
  const p = createPatch('Persisted');
  p.parts[0].program = 42;
  p.set = 'Sunday';
  p.fx.reverb.return = 70;
  first.save(p);
  const second = new Library(storage);
  assert.equal(second.list()[0].name, 'Persisted');
  assert.equal(second.list()[0].parts[0].program, 42);
  assert.equal(second.list()[0].set, 'Sunday');
  assert.equal(second.list()[0].fx.reverb.return, 70);
});

test('setNames lists distinct non-empty sets alphabetically', () => {
  const lib = new Library(null);
  for (const [name, set] of [['a', 'Zeta'], ['b', 'alpha'], ['c', 'Zeta'], ['d', '']]) {
    lib.save({ ...createPatch(name), set });
  }
  assert.deepEqual(lib.setNames(), ['alpha', 'Zeta']);
});

test('a corrupt entry is skipped without losing the rest', () => {
  const good = createPatch('Good');
  const storage = memoryStorage({ [STORAGE_KEY]: JSON.stringify([good, { name: 'broken', parts: [] }]) });
  const lib = new Library(storage);
  assert.deepEqual(lib.list().map((p) => p.name), ['Good']);
});

test('unparseable storage leaves an empty, non-persistent library', () => {
  const lib = new Library(memoryStorage({ [STORAGE_KEY]: '{not json' }));
  assert.equal(lib.list().length, 0);
  assert.equal(lib.persistent, false);
});

test('works without storage and when storage throws on write', () => {
  const memoryOnly = new Library(null);
  memoryOnly.save(createPatch('A'));
  assert.equal(memoryOnly.persistent, false);
  assert.equal(memoryOnly.list().length, 1);

  const full = { getItem: () => null, setItem: () => { throw new Error('QuotaExceededError'); } };
  const lib = new Library(full);
  assert.doesNotThrow(() => lib.save(createPatch('B')));
  assert.equal(lib.persistent, false);
  assert.equal(lib.list().length, 1);
});

test('older saved patches without set / fx load with defaults', () => {
  const old = createPatch('Old');
  delete old.set;
  delete old.fx;
  const lib = new Library(memoryStorage({ [STORAGE_KEY]: JSON.stringify([old]) }));
  const loaded = lib.list()[0];
  assert.equal(loaded.set, '');
  assert.equal(loaded.fx.reverb.on, null);
  assert.equal(loaded.fx.variation.toReverb, null);
});

// --- sounds ------------------------------------------------------------------

const piano = { name: 'Grand', category: 'Piano', bank: { type: 'preset', number: 1 }, program: 0 };

test('SoundLibrary: save, find, rename in place, remove', () => {
  const sounds = new SoundLibrary(memoryStorage());
  sounds.save(piano);
  assert.equal(sounds.find(piano.bank, 0).name, 'Grand');
  sounds.save({ ...piano, name: 'Warm Grand' });
  assert.equal(sounds.list().length, 1, 'same bank + program is one entry');
  assert.equal(sounds.find(piano.bank, 0).name, 'Warm Grand');
  assert.equal(sounds.find(piano.bank, 1), null);
  assert.equal(sounds.remove(piano.bank, 0), true);
  assert.equal(sounds.remove(piano.bank, 0), false);
});

test('SoundLibrary persists, sorts by name and rejects bad sounds', () => {
  const storage = memoryStorage();
  const a = new SoundLibrary(storage);
  a.save({ ...piano, name: 'zed' });
  a.save({ name: 'Alpha', category: 'Pad', bank: { type: 'user', number: 2 }, program: 7 });
  const b = new SoundLibrary(storage);
  assert.deepEqual(b.list().map((s) => s.name), ['Alpha', 'zed']);
  assert.ok(storage.data[SOUNDS_KEY]);

  assert.throws(() => a.save({ ...piano, name: '  ' }), /name/);
  assert.throws(() => a.save({ ...piano, program: 128 }), /program/);
  assert.throws(() => a.save({ ...piano, bank: { type: 'preset', number: 40 } }), /bank/);
  assert.equal(a.save({ ...piano, category: 'Nonsense' }).category, 'Other');
});

test('soundKey identifies bank + program', () => {
  assert.equal(soundKey({ type: 'library', number: 3 }, 12), 'library:3:12');
});

// --- preferences ---------------------------------------------------------------

test('Preferences: defaults, set, persist, and ignore wrongly typed stored values', () => {
  const storage = memoryStorage();
  const prefs = new Preferences(storage);
  assert.deepEqual(prefs.values, { ...DEFAULT_PREFS });
  prefs.set('autoSend', true);
  prefs.set('settleMs', 350);
  assert.equal(new Preferences(storage).get('settleMs'), 350);
  assert.equal(new Preferences(storage).get('autoSend'), true);
  assert.throws(() => prefs.set('nope', 1), RangeError);

  const bad = memoryStorage({ [PREFS_KEY]: JSON.stringify({ settleMs: 'fast', live: false, extra: 1 }) });
  const p = new Preferences(bad);
  assert.equal(p.get('settleMs'), DEFAULT_PREFS.settleMs);
  assert.equal(p.get('live'), false);
});

// --- backup --------------------------------------------------------------------

test('backup round-trips patches and sound names and never overwrites patches', () => {
  const lib = new Library(null);
  const sounds = new SoundLibrary(null);
  const p = createPatch('Warm Pad');
  p.parts[1].controls.attack = 80;
  p.parts[1].label = 'Pad';
  p.fx.variation.toReverb = 33;
  lib.save(p);
  sounds.save(piano);
  const json = exportBackup(lib, sounds);

  const lib2 = new Library(null);
  const sounds2 = new SoundLibrary(null);
  const res = importBackup(json, lib2, sounds2);
  assert.deepEqual(res, { patches: 1, sounds: 1, errors: [] });
  assert.notEqual(lib2.list()[0].id, p.id);
  assert.equal(lib2.list()[0].parts[1].controls.attack, 80);
  assert.equal(lib2.list()[0].fx.variation.toReverb, 33);
  assert.equal(sounds2.find(piano.bank, 0).name, 'Grand');

  importBackup(json, lib2, sounds2); // second import adds a patch copy, sound stays one entry
  assert.equal(lib2.list().length, 2);
  assert.equal(sounds2.list().length, 1);
});

test('version-1 backups (patches only) still import', () => {
  const lib = new Library(null);
  const sounds = new SoundLibrary(null);
  const v1 = JSON.stringify({ format: 'modx-patch-builder', version: 1, patches: [createPatch('Old')] });
  assert.deepEqual(importBackup(v1, lib, sounds), { patches: 1, sounds: 0, errors: [] });
});

test('import reports invalid entries and rejects foreign files', () => {
  const lib = new Library(null);
  const sounds = new SoundLibrary(null);
  const bad = JSON.stringify({
    format: 'modx-patch-builder',
    version: 2,
    patches: [createPatch('Fine'), { name: 'Broken', parts: [{ part: 99 }] }],
    sounds: [piano, { name: '', bank: {}, program: 0 }],
  });
  const res = importBackup(bad, lib, sounds);
  assert.equal(res.patches, 1);
  assert.equal(res.sounds, 1);
  assert.equal(res.errors.length, 2);
  assert.match(res.errors[0], /Patch #2/);
  assert.match(res.errors[1], /Sound #2/);

  assert.throws(() => importBackup('nope', lib, sounds), /Not valid JSON/);
  assert.throws(() => importBackup('{"hello":1}', lib, sounds), /Not a modx-patch-builder export/);
});

test('names sort naturally: Song 2 before Song 10, Sunday 9am before Sunday 11am', () => {
  const lib = new Library(null);
  for (const [name, set] of [['Song 10', 'Sunday 11am'], ['Song 2', 'Sunday 9am'], ['Song 1', 'Sunday 11am']]) {
    lib.save({ ...createPatch(name), set });
  }
  assert.deepEqual(lib.list().map((p) => p.name), ['Song 1', 'Song 2', 'Song 10']);
  assert.deepEqual(lib.setNames(), ['Sunday 9am', 'Sunday 11am']);
});
