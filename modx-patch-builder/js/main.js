import { ModxMidi } from './midi.js';
import { Library, browserStorage } from './library.js';
import { mountApp } from './ui.js';

mountApp({
  midi: new ModxMidi(),
  library: new Library(browserStorage()),
});
