import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Library, STORAGE_KEY } from '../js/library.js';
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
  first.save(p);
  const second = new Library(storage);
  assert.equal(second.list()[0].name, 'Persisted');
  assert.equal(second.list()[0].parts[0].program, 42);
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

test('export then import round-trips and never overwrites existing patches', () => {
  const src = new Library(null);
  const p = createPatch('Warm Pad');
  p.parts[1].controls.attack = 80;
  p.parts[1].label = 'Pad';
  src.save(p);
  const json = src.exportJson();

  const dst = new Library(null);
  const { added, errors } = dst.importJson(json);
  assert.equal(errors.length, 0);
  assert.equal(added.length, 1);
  assert.notEqual(added[0].id, p.id);
  assert.equal(dst.list()[0].parts[1].controls.attack, 80);
  assert.equal(dst.list()[0].parts[1].label, 'Pad');

  dst.importJson(json); // second import adds a copy
  assert.equal(dst.list().length, 2);
});

test('import reports invalid patches and rejects foreign files', () => {
  const lib = new Library(null);
  const bad = JSON.stringify({
    format: 'modx-patch-builder',
    version: 1,
    patches: [createPatch('Fine'), { name: 'Broken', parts: [{ part: 99 }] }],
  });
  const { added, errors } = lib.importJson(bad);
  assert.equal(added.length, 1);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /Patch #2/);

  assert.throws(() => lib.importJson('nope'), /Not valid JSON/);
  assert.throws(() => lib.importJson('{"hello":1}'), /Not a modx-patch-builder export/);
});
