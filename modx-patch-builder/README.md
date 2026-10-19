# MODX Patch Builder

A browser-based patch editor for the **Yamaha MODX** (original — not MODX+ or MODX M). Build
piano + pad style patches in a simple UI instead of the MODX's touchscreen menus, save them
as named patches, send them to the MODX over USB, then press **[STORE]** on the keyboard.

No build step, no runtime dependencies. It talks to the synth with Web MIDI (SysEx
permission), so it needs **Chrome**.

## How it works

The layout follows MainStage / worship-keys templates such as Sunday Sounds' Sunday Keys, mapped
onto what a MODX can actually do:

| MainStage idea | Here |
| --- | --- |
| Concert → **Set** → **Patch** | A library of patches, grouped by a *Set* name (e.g. "Sunday 9am") |
| **Channel strip** per layer | One strip per **Part** (up to 16), each on its own MIDI channel |
| Instrument browser | **Sound picker**: your named sounds, a by-number grid, and *Learn from MODX* |
| Screen controls | A fader per layer plus pan / reverb / variation sliders; tone controls in the inspector |
| FX slots | **Reverb** and **Variation**: on/off, return, pan (variation also → reverb) |
| **Perform** mode | Big patch list, tap to load: selecting a patch sends it to the MODX |

Everything starts on **auto**: a control that you have not touched is not sent, so the MODX keeps
the sound as loaded. Touch a control to set it; double-click a fader, press Delete, or use ↺ to put
it back to auto.

## Status

Working now:

- Layer sounds: Preset / User / Library bank + program, sent as Bank Select (MSB 63) + Program
  Change on the Part's channel, so each sound loads into only that Part.
- A sound-name library ("My Sounds") with categories and search. The MODX's own sound names are not
  available over MIDI, so you name sounds as you find them; *Learn from MODX* follows the sound you
  pick on the keyboard (needs a MIDI input and Bank Select / Program Change transmit enabled — not
  yet tried on hardware).
- Per-layer mix and tone, patch-wide Reverb / Variation levels, live editing while you play.
- Sets, search, Perform mode (Up / Down step through patches), JSON backup of patches and names.
- MIDI monitor and a Dump / Parameter Request tool.

- **Split, transpose and Keyboard Control** per layer: key range (with a *Split at* helper),
  transpose in semitones, Keyboard Control on/off and mute. Only layers 1–8 can be played from the
  keyboard, so a patch has at most 8 layers. (From the Performance Part table, Data List p.207; not
  yet tried on hardware.)

**Not working yet:**

- **Insertion effects per layer and the Reverb / Variation *type*.** Both need the Effect Parameter
  List, which has not been supplied. Choose effect types on the MODX for now.
- **Reading values back** from the MODX into the editor.

Layers start from whatever Keyboard Control the Performance you begin with has; set **Keyboard
control: On** on each layer you want to play from the keys (anything left on *As loaded* is not
touched). "Hold to play" works from the screen regardless.

## MODX setup

The Data List (pp.187, 189) shows several switches that gate what the MODX accepts. If something
"does nothing", check these first; **Settings → Check MODX connection** in the app tests the first
three.

1. **USB cable**, and close any DAW or editor that has the MODX's MIDI port open. On Windows you
   may need the Yamaha Steinberg USB Driver. Use the **Port 1** MIDI port (Port 3 is the DIN
   pass-through, p.189).
2. **MIDI IN/OUT = USB.** The tone generator only listens to the input selected here
   (System `00 00 18`: `00` = MIDI/DIN, `01` = USB; the default is MIDI).
3. **MIDI Device Number** must not be *Off*; set it to *All* (the MODX then transmits as device 1)
   or to the number in this page's *Device n* + 1. Parameter Changes and dumps are ignored
   otherwise (p.186, p.187 SW4).
4. **MIDI I/O Mode = Multi**, so Part *n* listens on channel *n* (System `00 00 30`: `00` = Multi,
   `01` = Single).
5. **Receive Bank Select** and **Receive Program Change** must be On (System `14` / `15`, default On)
   or sounds will not change. *Learn from MODX* also needs them On to transmit.
6. **Bulk Receive Switch** must be On for the MODX to answer a Dump Request (p.187 SW5).
7. Start from a Performance with the Parts you want to use. If a layer stays silent, check that
   Part's Part Switch, Mute and Volume.

After **Connect MIDI** the badge shows e.g. `Connected → MODX-1 · MODX8 v1.0` once the MODX has
answered an Identity Request. If it says *no reply*, one of the switches above is the likely cause.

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

1. **Connect MIDI** and allow SysEx. The MODX port is chosen automatically if its name contains
   "MODX" (other ports and the Device number are under **Settings**).
2. **Edit**: click a strip's sound to open the picker. Pick a bank and program (or a named sound);
   you hear it straight away. Give it a name to find it later. Use the fader and sliders to mix, the
   inspector on the right for tone, and the Reverb / Variation cards for effects.
3. **Send to MODX** loads every layer's sound, waits the *settle delay*, then applies the levels and
   effects. **Send layer** (inspector) does one layer. With **Live** on (Settings) every change is
   also sent as you make it.
4. Happy with it? Press **[STORE]** on the MODX. Nothing here writes to MODX memory.
5. **Save** keeps the patch in this browser. Settings → **Export backup** saves patches and sound
   names to a file; do this before clearing browser data.
6. **Perform**: switch the top toggle. Edit tools disappear, patches become big buttons, and tapping
   one sends it.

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

Covers the SysEx builders (including both Bulk Dump checksum rules), the address map, the send
plan, the libraries and the MIDI wrapper (against a fake MIDIAccess). The UI itself is not covered
by the committed tests; it was exercised in Chromium against a mocked MIDI device during development.

## Desktop app?

Not yet. Today it is a plain web page plus a 40-line Node server, with no dependencies. A desktop
wrapper would add: double-click launch, no terminal, and patches stored as real files instead of
browser storage (the main risk for live use is cleared browser data). **Electron** is the option
that fits, because it bundles Chromium and so runs this code unchanged with Web MIDI. **Tauri**
would not work out of the box: its macOS webview (WebKit) has no Web MIDI. Electron means adding a
dependency, which needs your go-ahead first.

## Next steps

1. **Try it on the MODX** and report what behaves differently (Learn, Send, split, transpose).
2. **Effect types.** Add the Effect Parameter List so Reverb / Variation types and per-layer
   insertion effects (`31 2p`, `31 3p`, structure already known) can be chosen.
3. **Transcribe the rest of pp.207–216** if more per-layer controls are wanted (envelope follower,
   pitch bend range, velocity limits, arpeggiator, Scene Part).
4. **Setlist order.** Sets and patches are alphabetical (natural order); allow manual ordering.
5. **Read values back.** Parameter Request to load the current Performance into the editor.
6. **Verify Bulk Dump rules** (byte count and checksum) with one Dump Request on the real MODX
   — see the notes doc. After that, whole-performance dumps could be read back into the editor,
   and performance names read from `0E [bank] [program]` to fill the sound picker automatically.
7. **Desktop wrapper** (Electron) once you want file-based storage and one-click launch.

## License

[MIT](LICENSE)
