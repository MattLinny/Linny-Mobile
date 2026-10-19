# MODX Patch Builder

A browser-based patch editor for the **Yamaha MODX** (original — not MODX+ or MODX M). Build
piano + pad style patches in a simple UI instead of the MODX's touchscreen menus, save them
as named patches, send them to the MODX over USB, then press **[STORE]** on the keyboard.

No build step, no runtime dependencies. It talks to the synth with Web MIDI (SysEx
permission), so it needs **Chrome**.

## Status

Working now:

- Per-Part sound selection: Preset / User / Library bank + program, sent as Bank Select
  (MSB 63) + Program Change on the Part's channel, so each sound loads into only that Part.
- Per-Part mix: volume, pan, expression, cutoff, resonance, attack, decay, release, reverb
  and variation send (as Control Changes). A control only sends if you switch it on.
- Named patches saved in the browser, plus JSON export / import.
- "Hold to play" audition per Part, optional live slider sending, MIDI monitor, and a
  Dump/Parameter Request tool.

**Not working yet — split point, transpose and Keyboard Control.** They need the Part-level
parameter offsets (`31 0p xx`) from the Data List's Performance Part table (pp.199+), which
has not been transcribed yet. The code refuses to guess them; see
[docs/midi-notes.md](docs/midi-notes.md). Until then the keyboard only
plays the Parts whose Keyboard Control is already on in the Performance you start from.

## MODX setup

1. Connect the MODX to the computer with USB. On Windows you may need the Yamaha Steinberg
   USB Driver; close any DAW or editor that has the MODX's MIDI port open.
2. Set **MIDI I/O Mode** to **Multi** in the Utility settings, so Part *n* listens on
   channel *n* (the Data List lists it as System parameter `00 00 30`: `00` = Multi,
   `01` = Single; check the Reference Manual for the exact screen). A Part whose
   **Part Receive Switch** is off ignores its channel and will stay silent.
3. Start from a Performance with the Parts you want to use.
4. Leave the **Device Number** at its default unless you changed it; the page's *Device n*
   box is the raw header nibble (0–15).

## Run it

Chrome blocks ES modules (and so this app) when `index.html` is opened directly as a file,
so serve the folder locally. This needs only Node 18+ — nothing to install:

```sh
cd modx-patch-builder
node serve.js        # or: npm start
```

Open <http://localhost:8080> (pass a port as an argument to change it:
`node serve.js 9000`). The server only listens on `127.0.0.1`.

If you open `index.html` as a file anyway, the page shows a banner explaining this.

## Use it

1. **Connect MIDI** and allow SysEx. The MODX port is selected automatically if its name
   contains "MODX".
2. Edit the patch: choose each Part's bank and program, switch on the controls you want,
   and use **Hold to play** to check a Part.
3. **Send patch to MODX** loads every sound, waits the *settle delay*, then applies the
   controls. **Send part** does the same for one Part.
4. Happy with it? Press **[STORE]** on the MODX. Nothing here writes to MODX memory.
5. **Save** keeps the patch in this browser. Use **Export** to back patches up.

## Layout

```
index.html        page layout
css/styles.css
js/modx-map.js    addresses and constants, with Data List references
js/sysex.js       pure SysEx builders / parser / checksum (also used by tests)
js/midi.js        channel messages + Web MIDI wrapper
js/patch.js       patch model, validation, and the send plan
js/library.js     saved patches (localStorage) + JSON import / export
js/ui.js          DOM wiring
js/main.js        entry point
serve.js          tiny local static server
docs/midi-notes.md  verified facts and open questions
test/             node --test unit tests
```

## Tests

```sh
npm test      # or: node --test
```

Covers the SysEx builders (including the Bulk Dump checksum), the address map, the send
plan, the library and the MIDI wrapper (against a fake MIDIAccess). The UI itself is not
covered by automated tests.

## Next steps

1. **Part table offsets.** Add the Performance Part and Zone Setting table values (Data List
   pp.199+) to `PART_PARAMS` in `js/modx-map.js`.
2. **Split point.** Note Limit Low/High per Part, with a keyboard-style split picker.
3. **Transpose.** Per-Part Note Shift (and octave buttons).
4. **Keyboard Control.** Per-Part switch so layers and splits respond to the keyboard.
5. **Read values back.** Parameter Request to load the current Performance into the editor.
6. **Verify Bulk Dump rules** against a captured dump (see the notes doc), then consider
   whole-Performance dumps.
7. Sound names for the Preset/Library banks, once there is a verified source for them.

## License

[MIT](LICENSE)
