# hue-relay

Lightkey stays your cue list. `hue-relay` sits between Lightkey and the Hue bridges and streams each
bridge's bulbs in **one** Hue Entertainment packet (50 updates/second), instead of a separate command per bulb.

```
Lightkey ──sACN──▶ hue-relay ─┬─DTLS/UDP, 1 packet per frame──▶ Hue bridge 1 ──Zigbee──▶ lights 1-10
                              └─DTLS/UDP, 1 packet per frame──▶ Hue bridge 2 ──Zigbee──▶ lights 11-20
```

**Why two bridges for 20 bulbs:** the Hue app allows up to 10 lights in an Entertainment area, and a bridge
streams only one area at a time (checked on a real bridge: a second area's start is accepted but it stays
inactive). Both bridges are fed from the same DMX frame, so the two halves change in step.

## Setup (macOS, same Mac as Lightkey)

1. **Hue app, on each bridge:** Settings → Entertainment areas → create one area with that bridge's bulbs (up to 10).
2. **Install** (Python 3.10+):
   ```sh
   cd hue-relay
   python3 -m venv .venv && source .venv/bin/activate
   pip install -e .
   ```
3. **Pair each bridge, in patch order:** `hue-relay init --ip <bridge 1 IP>`, then `hue-relay init --ip <bridge 2 IP>`.
   Press that bridge's link button when asked. Make the Entertainment area first; if you don't, the keys are
   still saved and re-running `init` won't need the button. Each `init` adds the bridge to `hue-relay.toml`
   (contains your bridge keys; it is git-ignored) and says which lights in the patch it drives.
   `hue-relay forget --ip <IP>` removes a bridge (for example the office test bridge).
4. **Match bulbs to channels:** `hue-relay areas` lists each bridge's Hue channels and the bulb on each. Edit
   that bridge's `channels` in `hue-relay.toml` so the list is in the order you patch the lights in Lightkey.
5. **Lightkey:**
   - Patch generic **RGB (3-channel)** fixtures back to back: light 1 at address 1, light 2 at 4 ... light 20 at 58.
     For smoother low-level fades use **16-bit RGB (6-channel)** fixtures instead (red, red fine, green, green fine,
     blue, blue fine): light 1 at 1, light 2 at 7 ... light 20 at 115, and set **Channels per bulb** to 6 in the
     Lightkey inspector (`layout = "rgb16"` under `[mapping]`).
     Or **Dimmer, RGB, CT (6-channel)**: dimmer, dimmer fine, red, green, blue, colour temperature. The relay
     multiplies the colour by the 16-bit dimmer. Colour temperature (0–255 = 2000–6500 K, a "Color filter" channel
     in Lightkey) applies to the white part of the colour: saturated colours are unchanged, white (R=G=B) becomes a
     white at that temperature (`layout = "dim_rgb_ct"`).
     Bridge 1's lights come first, then bridge 2's.
   - DMX output: **sACN (E1.31)** on Universe 1, multicast (default). Not Art-Net: Lightkey's own OLA helper holds
     the Art-Net port and swallows packets sent to this Mac. Config: `sacn = true`, `universe = 1`.
   - Turn off Lightkey's own Hue output, or the two will fight over the bulbs.
6. **Check the wiring without touching the lights:** `hue-relay monitor` shows one colored block per
   light (`|` between bridges) and which universe numbers Lightkey is sending.
7. **Run:** the menu bar app below, or `hue-relay run` in Terminal.

## The app (for any Mac)

`macos/package.sh` builds a self-contained **Hue Relay.app** into `dist/` (Python and the relay are bundled), plus
`dist/Hue-Relay-1.0.zip` to copy to other Macs. `--install` also copies it to `~/Applications`.

- Opens the dashboard window on launch, sits in the Dock and in the menu bar (Live, Waiting for Lightkey,
  No bridges, …). Closing the window keeps the relay running; click the Dock icon to reopen it.
- Settings live in `~/Library/Application Support/Hue Relay/` on each Mac; a fresh install starts with no bridges
  and sACN universe 1. Add bridges from the dashboard (**Add Bridge** finds bridges on the network and waits for the
  link button).
- Start at Login is in the menu bar menu; at login it starts without opening the window.
- First launch on a Mac: allow Local Network access. The app is ad-hoc signed, so on another Mac right-click the
  app and choose **Open** the first time (or allow it in System Settings → Privacy & Security). Apple silicon only.

**Demo Mode** (Hue Relay menu, the menu bar menu, or **Try Demo** when no bridges are added) restarts the relay
with pretend bridges and bulbs playing a "Demo Show", so the dashboard can be tried anywhere. Nothing is sent
to real lights, and edits only change the pretend bulbs. **Exit** next to the Demo tag (or the menu item again)
goes back to the real lights; the app always starts on the real lights. From Terminal: `hue-relay demo`.

`macos/build.sh` still builds a developer version that runs the relay from this folder's `.venv`.

## Dashboard

`hue-relay run` serves a dashboard at http://127.0.0.1:4480 (menu bar: **Open Dashboard**, ⌘D).

- **Top row:** Lightkey (signal, project, universe), then one card per bridge (stream rate and a live strip of
  its bulbs). Click a card for its details in the inspector on the right.
- **Stage** draws the Lightkey stage plan with what Lightkey is sending to every fixture, so it previews a
  show even with no bridge connected. Fixtures without a bulb are dashed rings; a red dashed edge means that
  bulb isn't getting it (bulb unreachable or its bridge offline).
  **Bulbs** shows each bridge's bulbs as tiles.
- Click a bulb (tile or stage) to inspect it: live level, name, room, power-on, patch, product details.
  **Flash** blinks it for 3 seconds to find it on stage.
- **Reorder** on a bridge lets you drag its bulbs into patch order; saved to `hue-relay.toml` immediately.
- The Lightkey inspector picks the project, sets the input universe and first address, and has the patch as a
  copyable list. The bridge inspector sets power-on for all its bulbs, shows its other lights, and removes it.
- **Use Area** appears when the Entertainment area was changed in the Hue app; it adopts the new bulbs.

It only listens on 127.0.0.1. `--dashboard-port 0` turns it off. Last known bridge details are kept in
`hue-relay.cache.json` so names still show while a bridge is offline.

## amaran lights (Bluetooth)

An amaran light added in the **amaran Desktop** app can be driven from Lightkey as an extra fixture.

1. Add the light in the amaran app, then quit the amaran app: only one app can hold the light's Bluetooth link.
2. Dashboard: **Add**, then the light under "amaran app". It gets the next free address on the relay's universe;
   change it in the light's inspector.
3. Lightkey: patch a 2-channel fixture there: **dimmer** (0 = off), then **colour temperature** (0 = 2700 K,
   255 = 6500 K).

The first time, macOS asks to let Hue Relay use Bluetooth. The mesh keys come from the amaran app's database on
this Mac; when the relay connects it also keeps a private copy in `~/Library/Application Support/Hue Relay/amaran-mesh.json`
(owner-only, never in `hue-relay.toml` or the project). **Another Mac without the amaran app:** copy that file to the
same folder there, then add the light from the dashboard. Each Mac sends as its own mesh address (kept in
`amaran-seq.json` next to it), so both can drive the same light. Changes are sent up to ~15 times a
second (the newest value wins), so it suits a key or fill light, not fast chases. Connecting takes about 15 seconds
after the relay starts. `tools/amaran_test.py` drives the light directly from Terminal for checking a setup.

## Compare against Lightkey's built-in Hue output

`hue-relay test flash --hz 2` snaps all bulbs on/off together; `test chase` and `test colors` also exist.
Film the bulbs in slow-mo on a phone and compare with the same look driven by Lightkey's own Hue output.
This is the real test of whether it fixes the popcorn.

## Behavior

- `output.on_signal_loss`: `hold` (default) keeps the last look if Lightkey stops sending; `blackout` goes dark after `signal_timeout_s`.
- `output.gamma`: raise above 1.0 if low levels look too bright.
- The relay reconnects automatically if the stream drops.
- While streaming, the Hue app and other Entertainment apps can't control those bulbs, and only one
  stream can run per bridge. If one bridge drops, the other keeps streaming while it reconnects. The relay releases the area when you stop it with Ctrl-C.

## What has and hasn't been verified

Tests (`pytest`, 20 tests; needs a real OpenSSL on PATH, e.g. `brew install openssl@3` and
`PATH=/opt/homebrew/opt/openssl@3/bin:$PATH` — macOS's LibreSSL can't act as the fake DTLS bridge):
DMX parsing and mapping, the stream packet, the DTLS-PSK handshake, the whole DMX → stream path, two bridges
each getting their half of the patch, config loading (including the old single-bridge format), and pairing
against a fake bridge.

On real hardware (office bridge, one bulb): pairing, `test flash`, and Lightkey → sACN → relay → bulb, also
through the menu bar app. **Not yet tried: two real bridges at once, or 20 bulbs.**
