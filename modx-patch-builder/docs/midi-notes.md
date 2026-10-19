# MODX MIDI notes

Target: Yamaha **MODX** (original — not MODX+ or MODX M).
Source: MODX Data List, "MIDI Data Format", pp. 186–191, as supplied by the project owner.
Per-item page numbers have not been supplied, so `js/modx-map.js` cites the range, not
individual pages. Narrow them as tables are checked against the PDF.

Status key: **Verified** = taken from the Data List by the owner. **Unverified** = needed by
the code but not confirmed against the Data List or a real MODX. Unverified items are
isolated in code and marked `TODO` / `UNVERIFIED`.

## SysEx message formats — Verified

`n` is the MIDI Device Number (low nibble).

| Message | Bytes |
| --- | --- |
| Parameter Change | `F0 43 1n 7F 1C 07 [addrH] [addrM] [addrL] [data…] F7` |
| Parameter Request | `F0 43 3n 7F 1C 07 [addrH] [addrM] [addrL] F7` |
| Dump Request | `F0 43 2n 7F 1C 07 [addrH] [addrM] [addrL] F7` |
| Bulk Dump | `F0 43 0n 7F 1C [byte count MSB] [byte count LSB] 07 [addrH] [addrM] [addrL] [data…] [checksum] F7` |

All address and data bytes are 7-bit (`00`–`7F`).

## Address blocks — Verified

| Block | Address |
| --- | --- |
| System | `00 00 00` |
| Performance Common | `30 40 00` |
| Reverb | `30 41` |
| Variation | `30 42` |
| Master EQ | `30 45` |
| Arpeggio Common | `30 47` |
| Scene Common | `30 4C` |
| Performance Part | `31 0p 00` (p = Part 0–15) |
| Zone Setting | `31 5p 00` |
| Arpeggio Part | `31 6p 00` |
| AWM2 Element groups | `41 ep 00`, `42 ep 00` |
| Drum Key | `5p kk 00` |
| FM Common | `48 0p 00` |
| FM Operator | `49 op 00` |
| Bulk header / footer | `0E 00 00` / `0F 00 00` |

Reading of the notation: in `31 0p 00` the middle byte is `0p`, i.e. high nibble `0`, low
nibble = Part number. `31 5p 00` → `0x50 | p`; `31 6p 00` → `0x60 | p`. For Reverb,
Variation, etc. only the first two bytes were given; the low byte is taken as `00` (block
start). **How `e`, `o` and `k` pack into the AWM2 / FM / Drum Key patterns has not been
stated**, so `modx-map.js` keeps those as plain strings with no address builder.

## Bank Select / Program Change — Verified

- Single-Part Performances load into **only the addressed Part**: Bank Select **MSB 63**,
  then LSB, then Program Change 0–127 on that Part's channel.
- LSB: `0–31` = Preset 1–32, `32–36` = User 1–5, `40–79` = Library 1–40.
- Multi-Part Performances use MSB **64** instead.

## Control Changes received per channel — Verified

| CC | Function | Note |
| --- | --- | --- |
| 7 | Volume | |
| 10 | Pan | |
| 11 | Expression | |
| 71 | Resonance | offset, centred on 64 |
| 72 | Release | offset, centred on 64 |
| 73 | Attack | offset, centred on 64 |
| 74 | Brightness / Cutoff | offset, centred on 64 |
| 75 | Decay | offset, centred on 64 |
| 91 | Reverb send | |
| 94 | Variation send | |

## Channel routing — Verified

With MIDI I/O Mode = **Multi**, Part *n* receives on channel *n*. The app uses Part
index 0–15 as the zero-based channel nibble (Part 1 = channel 1 = status `B0`/`C0`).

## Unverified — do not rely on these

### Part-level offsets within `31 0p xx` — TODO

Volume, Pan, Note Limit Low/High, Note Shift, Keyboard Control switch and similar offsets are
**not known yet**. The owner will supply screenshots of the "MIDI Parameter Change Table
(Performance Part)" pages.

- `PART_PARAMS` in `js/modx-map.js` has every `offset` set to `null`, and
  `partParamAddress()` throws until one is filled in. A test enforces this.
- A forum post claims Keyboard Control = `31 0p 17`. **Unconfirmed**; recorded only as a
  comment.
- Until these exist, the app cannot split, transpose or toggle Keyboard Control. It only loads
  a sound into each Part and mixes it with CCs.

### Bulk Dump byte count and checksum

The Data List text for these is reported by MODX users to be inaccurate. The code uses:

- **Byte count** = Model ID (`07`) + 3 address bytes + data bytes — i.e. everything between
  the count and the checksum. This is the Yamaha convention (e.g. documented for the Reface);
  **not confirmed for the MODX**.
- **Checksum** = `(−(07 + addrH + addrM + addrL + Σdata)) & 0x7F`. The Byte Count is
  **excluded** and the Model ID is **included**. Source: a MODX/MODX+ forum poster
  (secondary, not Yamaha) who says the Data List's own wording, which includes the Byte
  Count, is wrong:
  <https://yamahamusicians.com/forum/threads/modx-modx-quality-issues-with-data-list-documents.20588/>

Both rules live in `bulkByteCount()` and `bulkDumpChecksum()` in `js/sysex.js`. **Check
them against a real dump before sending Bulk Dumps to hardware**:

1. Connect, open *Request from MODX* in the monitor, send a Dump Request.
2. The monitor decodes any Bulk Dump that comes back and prints `byte count ok|MISMATCH` and
   `checksum ok|MISMATCH`.
3. If either says MISMATCH on a genuine dump, fix the function and update its test.

Which addresses answer a Dump Request is not documented here either; the default address in
the tool (`30 40 00`) is just the first block in the list.

### Other open points

- **Device Number mapping.** The UI exposes the raw `n` nibble (0–15). Whether `n = 0` is
  "Device Number 1" on the MODX's Utility screen is assumed, not confirmed.
- **Parameter Request replies.** The reply is expected to be a Parameter Change message
  (Yamaha convention); not confirmed for the MODX.
- **Settle delay.** After Bank Select/Program Change the app waits (default 200 ms) before
  sending CCs so the sound has loaded. That figure is empirical, not from a manual.
- **Known Data List errata** reported by the same forum thread (also present in the Montage
  list): the "Motion Seq Part/Lane Settings" bulk address is `34 1p 00`, not `31 1p 00`.
  Treat the printed tables as fallible and prefer checking against a captured dump.

## Web MIDI notes

- Chrome (or another Chromium browser) only; Firefox needs an add-on and Safari has no Web MIDI.
- `navigator.requestMIDIAccess({ sysex: true })` shows a permission prompt. Chrome remembers the
  grant per origin, so the app reconnects on load when it was already granted.
- Web MIDI needs a secure context. `http://localhost` qualifies; `file://` is not usable
  because Chrome blocks ES modules from `file://` — hence `serve.js`.
- Only one application can usually hold the MODX's USB MIDI port at a time; close DAWs or
  other editors if the port is missing or busy.
