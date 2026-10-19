# MODX MIDI notes

Target: Yamaha **MODX** (original — not MODX+ or MODX M); developed against a MODX8.
Source: the MODX Data List, page numbers as printed.

**Transcribed so far:** pp. 186–198 (text of 186–194 also supplied and cross-checked), plus the
**Performance Part** table (p.207) and the **Zone Setting** table (p.210).
**Supplied but not transcribed:** the rest of pp. 207–216 — Insertion A/B per Part (p.209), LFO and
Arpeggio Part (p.210), Arpeggio / Motion Seq lanes (pp.208, 211–213), Scene Part, knob names and
Controller sets (pp.213–216).
**Still needed:** the Effect Parameter List (effect types and their parameters).

Status key: **Verified** = read from the Data List. **Unverified** = needed by the code but not
confirmed against the Data List or a real MODX; isolated in code and marked `TODO` / `UNVERIFIED`.
Screenshots were read by eye, so a mistyped digit is possible — each verified value has a test.

## SysEx message formats — Verified (p.188)

`n` is the MIDI Device Number (low nibble). `07` is the Model ID.

| Message | Bytes |
| --- | --- |
| Parameter Change | `F0 43 1n 7F 1C 07 [addrH] [addrM] [addrL] [data…] F7` |
| Parameter Request | `F0 43 3n 7F 1C 07 [addrH] [addrM] [addrL] F7` |
| Dump Request | `F0 43 2n 7F 1C 07 [addrH] [addrM] [addrL] F7` |
| Bulk Dump | `F0 43 0n 7F 1C [byte count MSB] [byte count LSB] 07 [addrH] [addrM] [addrL] [data…] [checksum] F7` |

All address and data bytes are 7-bit. For parameters of 2+ bytes the Parameter Change carries
that many data bytes (p.188).

## Parameter Base Address table — Verified (p.191)

| Block | Top address | Notes |
| --- | --- | --- |
| System | `00 00 00` | |
| Sequencer Setup | `00 05 00` | |
| Micro Tuning User Table / Table Name | `00 3n 00` / `00 5n 00` | n = table 0–7 |
| Curve User Table | `01 nn 00` | |
| Live Set Bank Name | `02 00 00` | |
| Live Set Page Name | `03 0p 00` | p = page 0–15 |
| Live Set Page 1–8 / 9–16 Slot Table | `04 ps 00` / `05 ps 00` | p = page 0–7, s = slot 0–15 |
| Bulk Header / Footer | `0E 00 00` / `0F 00 00` | |
| Performance Common | `30 40 00` | |
| Reverb, Variation | `30 41 00`, `30 42 00` | |
| Insertion A / B for A/D | `30 43 00`, `30 44 00` | |
| Master EQ, Master Effect | `30 45 00`, `30 46 00` | |
| Arpeggio Common | `30 47 00` | |
| Motion Seq Common / AD Part Lane | `30 48 00`, `30 49 00` | |
| Motion Seq AD Part Lane Sequence | `30 lm 00` | l = lane 0–3, m = sequence 0–7 |
| Super Knob Lane / Sequence / Settings | `30 4A 00`, `30 6m 00`, `30 4B 00` | m = sequence 0–7 |
| Scene Common, Audition | `30 4C 00`, `30 4D 00` | |
| Audio In Part 1 (A/D) / Part 2 (USB) | `30 4E 00`, `30 4F 00` | |
| Assignable Knob Name | `30 50 00` | |
| Common/AD Controller 1–13 / 14–16 | `30 51 00`, `30 52 00` | |
| Performance Part | `31 0p 00` | p = Part 0–15 |
| Motion Seq Part/Lane Settings | `31 1p 00` | |
| Insertion A / B (per Part) | `31 2p 00`, `31 3p 00` | |
| LFO | `31 4p 00` | |
| Zone Setting | `31 5p 00` | |
| Arpeggio Part | `31 6p 00` | |
| Motion Seq Lane 1–4 Sequence | `32`–`35 sp 00` | s = sequence 0–7, p = Part |
| Scene Part | `36 cp 00` | c = scene 0–7 |
| Assignable Knob Name (per Part) | `37 0p 00` | |
| Controller 1–13 / 14–16 (per Part) | `38 0p 00`, `38 1p 00` | |
| Normal Part Element Group 1 (Oscillator + Amplitude + Pitch) | `41 ep 00` | e = element, p = Part |
| Normal Part Element Group 2 (Filter + EQ + LFO) | `42 ep 00` | |
| Drum Part Key Group 1 | `5p kk 00` | kk = key 0–72, p = Part 0–15 (Part is in the *high* byte) |
| FM Part Common | `48 0p 00` | |
| FM Part Operator | `49 op 00` | o = operator 0–7, p = Part |

Notation: `0p`, `ep`, `op`, `sp`, `cp` are two nibbles of one byte (first letter = high nibble).
The element range (0–7) is assumed: the printed note is cut off in the screenshot.

`js/modx-map.js` has a builder for each Part-indexed form, with tests.

## System parameters — Verified (p.194), block `00 00 xx`

| Offset | Parameter | Range (hex) | Default | Meaning |
| --- | --- | --- | --- | --- |
| `00` | Tone Generator Volume | `00`–`7F` | `7F` | |
| `01` | Tone Generator Note Shift | `28`–`58` | `40` | −24…+24 semitones |
| `07` | Keyboard Transpose | `35`–`4B` | `40` | −11…+11 semitones |
| `08` | Keyboard Octave Shift | `3D`–`43` | `40` | −3…+3 octaves |
| `09` | Local Control | `00`–`01` | `01` | Off, On |
| `30` | **MIDI I/O Mode** | `00`–`01` | `00` | `00` = **Multi**, `01` = Single |
| `31` | MIDI I/O Channel | `00`–`0F` | `00` | Ch 1 … Ch 16 |

Keyboard Transpose and Octave Shift are *global* keyboard settings, not per Part. They are
**not** a substitute for per-Part Note Shift, which lives in the (not yet supplied) Performance
Part table. System parameters are stored settings; the app does not write them.

## Performance Common (p.197), block `30 40 xx` — partial

| Offset | Parameter | Range (hex) | Default |
| --- | --- | --- | --- |
| `00`–`13` | Performance Name 1–20 | `00`, `20`–`7E` (ASCII) | — |
| `1F` | Performance Pan | `01`–`7F` (L63…C…R63) | `40` |
| `38` | Performance Volume | `00`–`7F` | `7F` |

Other rows on p.197 (tempo, EG/FEG offsets, controller assignments, …) and the Insertion-A table
on p.198 are not transcribed yet.

## Reverb and Variation levels — Verified (p.198)

| Block | Offset | Parameter | Range (hex) |
| --- | --- | --- | --- |
| Reverb `30 41 xx` | `44` | Reverb Return | `00`–`7F` |
| | `45` | Reverb Pan | `01`–`7F` (L63…C…R63) |
| | `46` | Reverb Switch | `00`–`01` (Off, On) |
| Variation `30 42 xx` | `44` | Variation Return | `00`–`7F` |
| | `45` | Variation Pan | `01`–`7F` |
| | `46` | Send Variation To Reverb | `00`–`7F` |
| | `47` | Variation Switch | `00`–`01` |

The effect **Type** (2 bytes at offset `00`, "refer to Effect Parameter List") and its parameters
(`03` onward) are not transcribed: the Effect Parameter List has not been supplied. The app sends
the rows above as Parameter Changes (`F0 43 1n 7F 1C 07 30 41 44 vv F7`, and so on).

## Performance Part parameters — Verified (p.207), block `31 0p xx`

p = Part 0–15 (Part 1 = `0`). Offsets, ranges and defaults in hex. Subset transcribed:

| Offset | Parameter | Range | Default | Notes |
| --- | --- | --- | --- | --- |
| `00`–`13` | Part Name 1–20 | `00`, `20`–`7E` | — | ASCII |
| `16` | Part Switch | `00`–`01` | `01` | Off, On |
| `17` | **Keyboard Control Switch** | `00`–`01` | `00` | Off, On. **Fixed to Off for Part 9 or later** |
| `18` | Mute Switch | `00`–`01` | `00` | Off, On |
| `1C` / `1D` | Velocity Limit Low / High | `01`–`7F` | `01` / `7F` | |
| `1E` / `1F` | **Note Limit Low / High** | `00`–`7F` | `00` / `7F` | C-2 … G8 |
| `24` | Volume | `00`–`7F` | `64` | |
| `25` | Pan | `01`–`7F` | `40` | L63…C…R63 |
| `29` / `2A` | Reverb Send / Variation Send | `00`–`7F` | `0C` / `00` | |
| `2C` | Dry Level | `00`–`7F` | `7F` | |
| `2D` | **Note Shift** | `28`–`58` | `40` | −24…+24 semitones; not for Drum Parts |

The forum's claim that Keyboard Control is `31 0p 17` is therefore **confirmed**. Note numbers are
plain MIDI notes in Yamaha naming: C-2 = 0, **C3 = 60 (middle C)**, G8 = 127.

Not transcribed from p.207: categories (`14`, `15`), pitch-bend ranges, velocity sensitivity,
Insertion FX Assign/Switch (`19`, `26`), Detune, Envelope Follower, Portamento, Micro Tuning,
Insertion Connection / sends, Part Output Select (`3F`), and the Receive bit fields (`40`–`43`).

**What the app does with this.** Per layer it can send Keyboard Control, Note Limit Low/High (the
split), Note Shift (transpose) and Mute as Parameter Changes, after the sound has loaded.
Only Parts 1–8 can be keyboard layers, so the UI offers at most 8 layers. A "split" is two layers
whose ranges meet, e.g. layer 1 `C-2…B2` (0–59) and layer 2 `C3…G8` (60–127).

## Zone Setting — Verified (p.210), block `31 5p xx`

| Offset | Parameter | Range | Default |
| --- | --- | --- | --- |
| `00` | Zone Switch | `00`–`01` | `00` |
| `01` | MIDI Transmit Channel | `00`–`0F`, `7F` (Off) | `7F` |
| `02` | Zone Octave Shift | `3D`–`43` | `40` |
| `03` | Zone Transpose | `35`–`4B` | `40` |
| `04` / `05` | Note Limit Low / High | `00`–`7F` | `00` / `7F` |
| `06` | Zone Internal Switch | `00`–`01` | `01` |
| `07` | MIDI Volume | `00`–`7F` | `64` |
| `08` | MIDI Pan | `00`–`7F` | `40` |
| `09`–`0B` | MIDI Bank MSB / LSB / Program Number | `00`–`7F` | `00` |

Zones shape what the keyboard *transmits* to external MIDI; the app does not use them. The
transmit-switch bit fields at `0C`–`10` are not transcribed.

## Insertion effects per Part — structure only (p.209)

Insertion A is `31 2p xx` and Insertion B is `31 3p xx`: Type (2 bytes at `00`, "refer to Effect
Parameter List"), Preset Number (`02`), Parameters 1–24 (2 bytes each from `03`), Side Chain Part
(`43`). Without the Effect Parameter List, types and their parameters cannot be named, so the app
does not set insertion effects. (`30 43 xx` / `30 44 xx` are the A/D-input insertions, a different
thing.)

## Bulk Dump blocks and Bulk Headers — Verified (pp.192–193)

p.192 explains that a bulk dump is made of blocks, each with a **Top Address** and a **Byte Count**
("the data size contained in each block"). A Performance dump runs Bulk Header → blocks → Bulk
Footer; the blocks may be received in any order, even if only some are sent, but a block that does
not belong to that performance cannot be received. **To request one, designate its Bulk Header
address** (a Dump Request to a plain block address like `30 40 00` is not what the table describes).

| Bulk Header (Dump Request address) | Meaning |
| --- | --- |
| `0E 00 nn` … `0E 1F nn` | Performance Preset 1–32, program `nn` = 0–127 |
| `0E 20 nn` … `0E 24 nn` | Performance User 1–5 |
| `0E 25 00` | **Performance Edit Buffer** (whole) |
| `0E 26 nn` / `0E 27 00` | GM Voice / GM Drum |
| `0E 28 nn` … `0E 4F nn` | Performance Library 1–40 |
| `0E 50 00` / `0E 51 00` | Curve / Live Set Edit Buffer |
| `0E 52 nn` | Performance Edit Buffer **Part** `nn` (0–15) |
| `0E 53 00` | Performance Edit Buffer **Common** |

For a stored performance the middle byte is the same number as its Bank Select LSB. Footers are
`0F` + the same two bytes. Block sizes (bytes of data; same as each table's TOTAL SIZE):

| Block | Top address | Size |
| --- | --- | --- |
| Performance Common | `30 40 00` | 94 (`5E`) |
| Reverb / Variation | `30 41 00` / `30 42 00` | 71 / 72 |
| Insertion A / B for A/D | `30 43 00` / `30 44 00` | 68 / 68 |
| Master EQ / Master Effect | `30 45 00` / `30 46 00` | 21 / 72 |
| Arpeggio Common | `30 47 00` | 13 |
| Motion Seq Common / AD Part Lane | `30 48 00` / `30 49 00` | 6 / 64 |
| Super Knob Lane / Settings | `30 4A 00` / `30 4B 00` | 15 / 28 |
| Scene Common | `30 4C 00` | 128 (`80`) |
| Audition, Audio In 1 / 2 | `30 4D`, `30 4E`, `30 4F` | 4, 28, 23 |
| Assignable Knob Name | `30 50 00` | 128 |
| Controller 1–13 / 14–16 (common) | `30 51 00` / `30 52 00` | 117 / 27 |
| Performance Part | `31 0p 00` | 121 (`79`) |
| Motion Seq Part/Lane Settings | `31 1p 00` | 64 |
| Insertion A / B (per Part) | `31 2p 00` / `31 3p 00` | 68 / 68 |
| LFO | `31 4p 00` | 39 |
| Zone Setting | `31 5p 00` | 17 |
| Arpeggio Part | `31 6p 00` | 92 |
| Motion Seq Lane 1–4 Sequence | `32`–`35 sp 00` | 50 |
| Scene Part | `36 cp 00` | 26 |
| Assignable Knob Name / Controller (per Part) | `37 0p`, `38 0p`, `38 1p` | 128, 117, 27 |
| Normal Part Element 1 / 2 | `41 ep 00` / `42 ep 00` | 103 / 70 |
| Drum Part Key | `5p kk 00` | 47 |
| FM Part Common / Operator | `48 0p 00` / `49 op 00` | 86 / 47 |

(System 60, Sequencer 22, Micro Tuning table 24, table name 20, Curve 37, Live Set names 20 and slot
tables 26 are on p.192 too and not repeated here.) One internal inconsistency on p.192: the left
table prints Motion Seq Part/Lane Settings at `34 1p 00` and the right table at `31 1p 00`; the
parameter table (p.208) and p.191 say `31 1p 00`, which is what the code uses.

## Bank Select / Program Change — Verified (pp.187, 190–191)

| MSB | Meaning |
| --- | --- |
| `63` (`3F`) | Performance (Single Part): loads into **only the addressed Part** |
| `64` (`40`) | Performance (Multi Part): changes **all Parts** |
| `62` (`3E`) | Live Set pages, LSB `00`–`0F` = page 1–16, Program `0`–`15` = slot (receive only) |
| `0` / `127` | GM Voice / GM Drum (LSB 0) |

LSB for both Performance MSBs: `0–31` = Preset 1–32, `32–36` = User 1–5, `37–39` reserved,
`40–79` = Library 1–40. Program Change `0`–`127` follows on the Part's channel.

## Control Changes received per channel — Verified (p.187)

| CC | Data List name | Notes |
| --- | --- | --- |
| 7 | Channel Volume | |
| 10 | Pan | |
| 11 | Expression | |
| 71 | Harmonic Content (resonance) | offset: `0` = −64, `64` = 0, `127` = +63 |
| 72 | EG Release Time | offset |
| 73 | EG Attack Time | offset |
| 74 | Brightness (cutoff) | offset |
| 75 | EG Decay Time | offset |
| 91 | Effects 1 Depth (reverb send) | |
| 94 | Effects 4 Depth (variation send) | |

## Channel routing — Verified (p.187, note [SW1])

With MIDI I/O Mode = Multi, Part *n* receives on channel *n* — and the receive flow "complies
with **Part Receive Switch**". The Performance Part table (p.207) has no parameter by exactly that
name; the closest are **Part Switch** (`31 0p 16`) and the Receive bit fields (`40`–`43`). I could
not tell which one p.187 means, so treat "Hold to play" being silent as a possible Part Switch /
Mute / Volume issue and check those on the MODX.

## Switches that gate incoming messages — Verified (pp.186–189)

The receive / transmit flow charts route messages through these System settings:

| Message | Gated by |
| --- | --- |
| Note, Control Change (except Bank Select), Pitch Bend, aftertouch | MIDI I/O Mode / channel; in Multi mode the Part number, honouring the Part Receive Switch (SW1) |
| **Bank Select** MSB/LSB | System **Bank Select Switch** (SW6; System `14`) |
| **Program Change** | System **Program Change Switch** (SW7; System `15`) |
| **SysEx**: Parameter Change / Request, Bulk Dump, Dump Request | System **MIDI Device Number** (SW4): must not be Off. When set to *All* the MODX transmits as device 1 |
| **Bulk Dump / Dump Request** additionally | System **Bulk Receive Switch** (SW5) |
| MIDI Master Volume | Device Number not Off |

Parameter Change and Parameter Request have no further switch. Separately, **System `18`
(MIDI IN/OUT)** selects whether DIN MIDI or USB feeds the tone generator (p.189 draws one
diagram for each). USB offers Port 1 (tone generator) and Port 3 (DIN pass-through).

**Transmit** (p.186): note / CC / Bank Select / Program Change leave on the Part's channel in Multi
mode (SW1), which is why *Learn from MODX* accepts any channel. Bank Select and Program Change are
only transmitted when their switches are On.

Other receive-flow facts used by the app:
- *Bank Select is actually executed when the Program Change arrives* (p.188) — hence CC 0, CC 32,
  then Program Change, always in that order.
- CC 71–75 and Pan are **relative to each Part's preset**, and "the effective range may be narrower
  than the range you can designate" (p.188). CC 91 is Reverb Send, CC 94 Variation Send.
- Reset All Controllers (CC 121) does not reset Bank Select, Program Change, Volume, Pan, Harmonic
  Content, Release/Attack/Decay, Brightness or the effect depths.
- **All Notes Off** (CC 123) leaves notes held by sustain / sostenuto sounding; **All Sound Off**
  (CC 120) silences everything on the channel, keyboard-played notes included (pp.188–189). The
  app's Panic sends both on all 16 channels.
- The MODX sends Active Sensing (`FE`) every 200 ms; a receiver that has seen one and then hears
  nothing for ~350 ms drops its buffer and silences everything. The app never sends `FE`.

## Identity — Verified (pp.186, 188)

Request `F0 7E 0n 06 01 F7` (any `n`: "receives under omni"). Reply
`F0 7E 7F 06 02 43 00 41 dd dd mm 00 00 7F F7`, with family code `dd dd` = **MODX6 `56 06`, MODX7
`57 06`, MODX8 `58 06`**, and `mm` = (firmware version − 1.0) × 10 (e.g. 1.5 → 5). The app sends the
request when an input and output are both selected and shows the model and version in the badge.

## Unverified — do not rely on these

### Bulk Dump byte count and checksum

The message format is verified (p.188) and the block sizes are now known (above). What is still
not settled is how the two header fields relate to those sizes:

- **Byte count field.** The p.192 "Byte Count" column is each block's *data size* (94 for
  Performance Common). The count *inside the message* could be that number, that plus the three
  address bytes, or that plus address and Model ID. Candidates: `dataOnly`, `addressAndData`,
  `modelAddressData` (`BYTE_COUNT_RULES` in `js/sysex.js`; builds use `modelAddressData`, the
  Yamaha convention of counting everything from the Model ID up to the checksum — a guess).
- **Checksum.** p.188 defines it as "the value that results in a value of 0 for the lower 7 bits
  when the Byte Count, Start Address, Data and Check sum itself are added" (rule `documented`).
  A MODX forum poster reports the instrument does not do that: the Byte Count is *excluded* and the
  Model ID *included* (rule `forum`; [thread](https://yamahamusicians.com/forum/threads/modx-modx-quality-issues-with-data-list-documents.20588/)).
  Builds use `forum`. The poster is a secondary source and gave no formula.

**To settle both with real hardware:** open *MIDI monitor → Request from MODX*, leave the address on
`0E 53 00` (Performance Edit Buffer Common) and press **Dump Request**. Each block that comes back
is printed like

`bulkDump @ 30 40 00, 94 data bytes, block PERFORMANCE_COMMON size ok (94), byte count 98 ok (modelAddressData), checksum ok (forum)`

showing the block-size check, which byte-count rule(s) the count satisfies, and which checksum
rule(s) the checksum satisfies (`MISMATCH` if none). Then set `BUILD_BYTE_COUNT_RULE` /
`BUILD_CHECKSUM_RULE` to match. Note the reply is a *sequence* of messages (header, blocks, footer).

### Other open points

- **Device Number mapping.** The UI exposes the raw `n` nibble (0–15). p.186 says that with the
  MODX's Device Number set to *All* it transmits "via 1", so n = 0 ↔ Device Number 1 is very likely,
  but the page never states the mapping for numbers 2–16.
- **Parameter Request replies.** Expected to be a Parameter Change message (Yamaha convention);
  not stated on the pages supplied.
- **Settle delay.** After Bank Select/Program Change the app waits (default 200 ms) before
  sending CCs. Empirical, not from a manual.
- **Data List errata** (verify before trusting a printed address):
  - p.192 prints the Curve and Live Set bulk headers as `0E 40 00` / `0E 41 00`, but p.193 assigns
    `0E 40 nn` / `0E 41 nn` to Performance Library 25 / 26 and the edit buffers to `0E 50 00` /
    `0E 51 00`. The code uses p.193.
  - p.192's first table prints Motion Seq Part/Lane Settings at `34 1p 00`; its second table, p.191
    and the parameter table (p.208) say `31 1p 00`. The code uses `31 1p 00`.
  - p.187's receive flow draws the Dump Request with data bytes; p.188 defines it without.
  - A MODX forum thread also reports the p.188 checksum wording as wrong (see above).
  Treat printed tables as fallible and prefer checking against a captured dump.

## Web MIDI notes

- Chrome (or another Chromium browser) only; Firefox needs an add-on and Safari has no Web MIDI.
- `navigator.requestMIDIAccess({ sysex: true })` shows a permission prompt. Chrome remembers the
  grant per origin, so the app reconnects on load when it was already granted.
- Web MIDI needs a secure context. `http://localhost` qualifies; `file://` is not usable
  because Chrome blocks ES modules from `file://` — hence `serve.js`.
- Only one application can usually hold the MODX's USB MIDI port at a time; close DAWs or
  other editors if the port is missing or busy.
