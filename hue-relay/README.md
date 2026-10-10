# hue-relay

Lightkey stays your cue list. `hue-relay` sits between Lightkey and the Hue bridge and streams
all 20 bulbs in **one** Hue Entertainment packet (50 updates/second), instead of 20 separate commands.

```
Lightkey cue list ──Art-Net/sACN (localhost)──▶ hue-relay ──DTLS/UDP, 1 packet for all bulbs──▶ Hue bridge ──Zigbee──▶ bulbs
```

## Setup (macOS, same Mac as Lightkey)

1. **Hue app:** Settings → Entertainment areas → create one area containing all 20 bulbs.
   (The Hue v2 stream carries at most 20 channels per area. If the app won't put all 20 in one area, tell me.)
2. **Install** (Python 3.10+):
   ```sh
   cd hue-relay
   python3 -m venv .venv && source .venv/bin/activate
   pip install -e .
   ```
3. **Pair:** `hue-relay init --ip <bridge IP>` (omit `--ip` to look it up online). Press the bridge's link
   button when asked. This writes `hue-relay.toml` (contains your bridge keys; it is git-ignored).
4. **Match bulbs to channels:** `hue-relay areas` lists each Hue channel and the bulb on it. Edit `channels`
   in `hue-relay.toml` so the list is in the order you patch the lights in Lightkey.
5. **Lightkey:**
   - Patch 20 generic **RGB (3-channel)** fixtures back to back: light 1 at address 1, light 2 at 4, light 3 at 7 ... light 20 at 58.
   - DMX output: **Art-Net** to `127.0.0.1` (or sACN).
   - Turn off Lightkey's own Hue output, or the two will fight over the bulbs.
6. **Check the wiring without touching the lights:** `hue-relay monitor` shows one colored block per
   light and which universe numbers Lightkey is sending. If it says a different universe than the
   config, set `universe` in `hue-relay.toml`. (Art-Net universes on the wire start at 0, sACN at 1.)
7. **Run:** `hue-relay run`. Leave it running during the service.

## Compare against Lightkey's built-in Hue output

`hue-relay test flash --hz 2` snaps all bulbs on/off together; `test chase` and `test colors` also exist.
Film the bulbs in slow-mo on a phone and compare with the same look driven by Lightkey's own Hue output.
This is the real test of whether it fixes the popcorn.

## Behavior

- `output.on_signal_loss`: `hold` (default) keeps the last look if Lightkey stops sending; `blackout` goes dark after `signal_timeout_s`.
- `output.gamma`: raise above 1.0 if low levels look too bright.
- The relay reconnects automatically if the stream drops.
- While streaming, the Hue app and other Entertainment apps can't control those bulbs, and only one
  stream can run per bridge. The relay releases the area when you stop it with Ctrl-C.

## What has and hasn't been verified

Tested (`pytest`, 17 tests): Art-Net and sACN parsing, DMX → color mapping, the stream packet layout, the
DTLS-PSK handshake and encrypted data against OpenSSL's DTLS server (with and without cookie exchange),
the whole Art-Net → stream path, and pairing / area listing / start-stop against a fake bridge.
The relay adds a median of ~10 ms and at most 20 ms (one frame) between a DMX change arriving and the packet leaving.

**Not tested: a real Hue bridge, real bulbs, or Lightkey.** The fake bridge reflects my understanding of the
Hue v2 API, and the DTLS client was verified against OpenSSL, not the bridge's own DTLS stack. Lightkey menu
names above are from memory. `hue-relay test flash` is the first thing to run on site; if the handshake
fails, send me the error message.
