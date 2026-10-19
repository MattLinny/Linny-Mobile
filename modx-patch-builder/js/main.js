import { ModxMidi } from './midi.js';
import { Library, SoundLibrary, Preferences, browserStorage } from './library.js';
import { mountApp } from './ui.js';

const storage = browserStorage();

mountApp({
  midi: new ModxMidi(),
  library: new Library(storage),
  sounds: new SoundLibrary(storage),
  prefs: new Preferences(storage),
});
