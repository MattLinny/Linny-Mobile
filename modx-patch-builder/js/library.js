// Persistence: the patch library, the sound-name library and user preferences, all in
// localStorage, plus a combined JSON backup (export / import).
//
// Storage is injected (anything with getItem / setItem) so every class is testable under Node
// and degrades to memory-only when browser storage is blocked (private window, blocked site
// data). Every storage access is wrapped in try/catch; `persistent` tells the UI whether
// changes will survive a reload.

import { normalizePatch, normalizeSound, newId, PatchError } from './patch.js';

export const STORAGE_KEY = 'modx-patch-builder:library:v1';
export const SOUNDS_KEY = 'modx-patch-builder:sounds:v1';
export const PREFS_KEY = 'modx-patch-builder:prefs:v1';
export const EXPORT_FORMAT = 'modx-patch-builder';
export const EXPORT_VERSION = 2;

/** localStorage if it is usable, otherwise null. */
export function browserStorage() {
  try {
    const s = globalThis.localStorage;
    if (!s) return null;
    const probe = `${STORAGE_KEY}:probe`;
    s.setItem(probe, '1');
    s.removeItem(probe);
    return s;
  } catch {
    return null;
  }
}

const natural = { sensitivity: 'base', numeric: true };
const byName = (a, b) => a.name.localeCompare(b.name, undefined, natural);

/** Shared load / save of one JSON array under a storage key. */
class JsonStore {
  constructor(storage, key) {
    this.storage = storage;
    this.key = key;
    this.persistent = storage !== null;
  }

  read() {
    if (!this.storage) return [];
    try {
      const raw = this.storage.getItem(this.key);
      return raw ? JSON.parse(raw) : [];
    } catch {
      this.persistent = false;
      return [];
    }
  }

  write(value) {
    if (!this.storage) return;
    try {
      this.storage.setItem(this.key, JSON.stringify(value));
      this.persistent = true;
    } catch {
      this.persistent = false;
    }
  }
}

export class Library {
  constructor(storage = null) {
    this.store = new JsonStore(storage, STORAGE_KEY);
    this.patches = new Map();
    const items = this.store.read();
    for (const item of Array.isArray(items) ? items : []) {
      try {
        const patch = normalizePatch(item);
        this.patches.set(patch.id, patch);
      } catch {
        // Skip a single corrupt entry rather than losing the whole library.
      }
    }
  }

  get persistent() {
    return this.store.persistent;
  }

  list() {
    return [...this.patches.values()].sort(byName);
  }

  get(id) {
    const patch = this.patches.get(id);
    return patch ? structuredClone(patch) : null;
  }

  /** Validate and store a patch (insert or replace by id). Returns the stored copy. */
  save(patch) {
    const clean = normalizePatch({ ...patch, updated: new Date().toISOString() });
    this.patches.set(clean.id, clean);
    this.store.write([...this.patches.values()]);
    return structuredClone(clean);
  }

  remove(id) {
    const existed = this.patches.delete(id);
    if (existed) this.store.write([...this.patches.values()]);
    return existed;
  }

  /** Distinct, non-empty set names, alphabetically. */
  setNames() {
    return [...new Set(this.list().map((p) => p.set).filter(Boolean))].sort((a, b) => a.localeCompare(b, undefined, natural));
  }
}

/** Identity of a sound: which bank and program it lives at. */
export const soundKey = (bank, program) => `${bank.type}:${bank.number}:${program}`;

/**
 * Names for Performance sounds ("My Sounds"). The MODX's own sound names are not available
 * over MIDI cheaply, so this is the player's own list: bank + program → name + category.
 */
export class SoundLibrary {
  constructor(storage = null) {
    this.store = new JsonStore(storage, SOUNDS_KEY);
    this.sounds = new Map();
    const items = this.store.read();
    for (const item of Array.isArray(items) ? items : []) {
      try {
        const sound = normalizeSound(item);
        this.sounds.set(soundKey(sound.bank, sound.program), sound);
      } catch {
        // skip corrupt entry
      }
    }
  }

  get persistent() {
    return this.store.persistent;
  }

  list() {
    return [...this.sounds.values()].sort(byName);
  }

  find(bank, program) {
    const s = this.sounds.get(soundKey(bank, program));
    return s ? structuredClone(s) : null;
  }

  /** Add or rename: one name per bank + program. */
  save(sound) {
    const clean = normalizeSound(sound);
    this.sounds.set(soundKey(clean.bank, clean.program), clean);
    this.store.write([...this.sounds.values()]);
    return structuredClone(clean);
  }

  remove(bank, program) {
    const existed = this.sounds.delete(soundKey(bank, program));
    if (existed) this.store.write([...this.sounds.values()]);
    return existed;
  }
}

export const DEFAULT_PREFS = Object.freeze({
  live: true, // moving a control sends it immediately
  autoSend: false, // selecting a patch sends it to the MODX (Perform mode forces this on)
  settleMs: 200,
  deviceNumber: 0,
});

export class Preferences {
  constructor(storage = null) {
    this.store = new JsonStore(storage, PREFS_KEY);
    const saved = this.store.read();
    this.values = { ...DEFAULT_PREFS };
    if (saved && typeof saved === 'object' && !Array.isArray(saved)) {
      for (const key of Object.keys(DEFAULT_PREFS)) {
        if (typeof saved[key] === typeof DEFAULT_PREFS[key]) this.values[key] = saved[key];
      }
    }
  }

  get(key) {
    return this.values[key];
  }

  set(key, value) {
    if (!Object.hasOwn(DEFAULT_PREFS, key)) throw new RangeError(`Unknown preference: ${key}`);
    this.values[key] = value;
    this.store.write(this.values);
  }
}

// ---------------------------------------------------------------------------
// Backup file (patches + sound names)
// ---------------------------------------------------------------------------

export function exportBackup(library, sounds) {
  return JSON.stringify(
    { format: EXPORT_FORMAT, version: EXPORT_VERSION, patches: library.list(), sounds: sounds.list() },
    null,
    2,
  );
}

/**
 * Import a backup. Patches always get fresh ids, so an import never overwrites existing
 * patches (importing the same file twice adds copies); sounds are keyed by bank + program, so
 * an imported name replaces the existing name for that slot. Version-1 files (patches only)
 * are accepted. Returns `{ patches, sounds, errors }` with counts; invalid entries are
 * reported and skipped, not fatal.
 */
export function importBackup(text, library, sounds) {
  let data;
  try {
    data = JSON.parse(text);
  } catch (e) {
    throw new PatchError(`Not valid JSON: ${e.message}`);
  }
  if (!data || data.format !== EXPORT_FORMAT || !Array.isArray(data.patches)) {
    throw new PatchError('Not a modx-patch-builder export file');
  }
  const errors = [];
  let patches = 0;
  data.patches.forEach((raw, i) => {
    try {
      library.save({ ...raw, id: newId() });
      patches++;
    } catch (e) {
      errors.push(`Patch #${i + 1}: ${e.message}`);
    }
  });
  let soundCount = 0;
  (Array.isArray(data.sounds) ? data.sounds : []).forEach((raw, i) => {
    try {
      sounds.save(raw);
      soundCount++;
    } catch (e) {
      errors.push(`Sound #${i + 1}: ${e.message}`);
    }
  });
  return { patches, sounds: soundCount, errors };
}
