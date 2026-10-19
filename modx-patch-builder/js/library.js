// Named-patch library: persistence in localStorage plus JSON export / import.
//
// Storage is injected (anything with getItem / setItem) so the class is testable under Node
// and degrades to memory-only when browser storage is blocked (private window, blocked site
// data). Every storage access is wrapped in try/catch; `persistent` tells the UI whether
// changes will survive a reload.

import { normalizePatch, newId, PatchError } from './patch.js';

export const STORAGE_KEY = 'modx-patch-builder:library:v1';
export const EXPORT_FORMAT = 'modx-patch-builder';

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

const byName = (a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });

export class Library {
  constructor(storage = null) {
    this.storage = storage;
    this.persistent = storage !== null;
    this.patches = new Map();
    this._load();
  }

  _load() {
    if (!this.storage) return;
    try {
      const raw = this.storage.getItem(STORAGE_KEY);
      if (!raw) return;
      for (const item of JSON.parse(raw)) {
        try {
          const patch = normalizePatch(item);
          this.patches.set(patch.id, patch);
        } catch {
          // Skip a single corrupt entry rather than losing the whole library.
        }
      }
    } catch {
      this.persistent = false;
    }
  }

  _persist() {
    if (!this.storage) return;
    try {
      this.storage.setItem(STORAGE_KEY, JSON.stringify([...this.patches.values()]));
      this.persistent = true;
    } catch {
      this.persistent = false;
    }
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
    this._persist();
    return structuredClone(clean);
  }

  remove(id) {
    const existed = this.patches.delete(id);
    if (existed) this._persist();
    return existed;
  }

  exportJson() {
    return JSON.stringify({ format: EXPORT_FORMAT, version: 1, patches: this.list() }, null, 2);
  }

  /**
   * Import patches from exportJson() output. Imported patches always get fresh ids, so an
   * import never overwrites existing patches (importing the same file twice adds copies).
   * Returns `{ added, errors }`; an invalid patch is reported and skipped, not fatal.
   */
  importJson(text) {
    let data;
    try {
      data = JSON.parse(text);
    } catch (e) {
      throw new PatchError(`Not valid JSON: ${e.message}`);
    }
    if (!data || data.format !== EXPORT_FORMAT || !Array.isArray(data.patches)) {
      throw new PatchError('Not a modx-patch-builder export file');
    }
    const added = [];
    const errors = [];
    data.patches.forEach((raw, i) => {
      try {
        added.push(this.save({ ...raw, id: newId() }));
      } catch (e) {
        errors.push(`Patch #${i + 1}: ${e.message}`);
      }
    });
    return { added, errors };
  }
}
