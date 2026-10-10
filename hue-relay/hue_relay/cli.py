"""hue-relay command line."""

from __future__ import annotations

import argparse
import logging
import signal
import sys
import threading
import time
from pathlib import Path

from . import config as cfgmod
from .dmx import DmxStore, start_artnet, start_sacn
from .hue_rest import HueBridge, HueError, discover_bridges
from .stream import MAX_CHANNELS, HueStreamer

log = logging.getLogger("hue_relay")


def _stop_event() -> threading.Event:
    stop = threading.Event()
    for sig in (signal.SIGINT, signal.SIGTERM):
        signal.signal(sig, lambda *_: stop.set())
    return stop


def _bridge(cfg: cfgmod.Config) -> HueBridge:
    if not (cfg.bridge_ip and cfg.app_key and cfg.client_key and cfg.area_id):
        sys.exit("Config is missing bridge details - run `hue-relay init` first.")
    return HueBridge(cfg.bridge_ip, cfg.app_key, cfg.client_key)


def _start_inputs(cfg: cfgmod.Config, store: DmxStore) -> list:
    receivers = []
    if cfg.artnet:
        receivers.append(start_artnet(store, cfg.artnet_bind))
    if cfg.sacn:
        receivers.append(start_sacn(store, cfg.sacn_universes, cfg.artnet_bind))
    if not receivers:
        sys.exit("No input enabled: set input.artnet or input.sacn in the config.")
    return receivers


def cmd_init(args) -> None:
    ip = args.ip
    if not ip:
        print("Looking for a bridge via discovery.meethue.com ...")
        found = discover_bridges()
        if not found:
            sys.exit("No bridge found - pass --ip <bridge address>.")
        ip = found[0]
    bridge = HueBridge(ip)
    input(f"Bridge at {ip}. Press the round link button on top of the bridge, then press Enter here... ")
    bridge.pair()
    print("Paired.")

    areas = bridge.entertainment_areas()
    if not areas:
        sys.exit("No Entertainment areas on this bridge. Create one in the Hue app "
                 "(Settings > Entertainment areas) containing your bulbs, then re-run init.")
    for i, area in enumerate(areas):
        print(f"  [{i}] {area.name}  ({len(area.channels)} lights)")
    pick = 0 if len(areas) == 1 else int(input("Which area? "))
    area = areas[pick]
    if len(area.channels) > MAX_CHANNELS:
        print(f"Warning: area has {len(area.channels)} lights; only {MAX_CHANNELS} can be streamed.")

    cfg = cfgmod.Config(bridge_ip=ip, app_key=bridge.app_key, client_key=bridge.client_key,
                        area_id=area.id, channels=[c for c, _ in area.channels][:MAX_CHANNELS])
    cfgmod.save(cfg, args.config)
    print(f"Saved {args.config}. Run `hue-relay areas` to see which bulb is which channel.")


def cmd_areas(args) -> None:
    cfg = cfgmod.load(args.config)
    for area in _bridge(cfg).entertainment_areas():
        marker = "*" if area.id == cfg.area_id else " "
        print(f"{marker} {area.name}  [{area.status}]  {area.id}")
        for channel, name in area.channels:
            print(f"      channel {channel:2d}  {name}")


def cmd_monitor(args) -> None:
    """Show what Lightkey is sending, mapped onto the lights, without touching the bridge."""
    cfg = cfgmod.load(args.config)
    store, mapping = DmxStore(), cfg.mapping()
    receivers, stop = _start_inputs(cfg, store), _stop_event()
    print("Listening. Ctrl-C to quit. Each block is one light, in patch order.")
    last_seen: list[int] = []
    while not stop.wait(0.1):
        seen = store.universes_seen()
        if seen != last_seen:
            print(f"\nreceiving universe(s): {seen}   (mapping uses universe {cfg.universe})")
            last_seen = seen
        blocks = "".join(f"\x1b[48;2;{r >> 8};{g >> 8};{b >> 8}m   \x1b[0m"
                         for r, g, b in (mapping.frame(store)[c] for c in cfg.channels))
        print("\r" + blocks, end="", flush=True)
    for rx in receivers:
        rx.stop()


def cmd_run(args) -> None:
    cfg = cfgmod.load(args.config)
    bridge = _bridge(cfg)
    store, mapping = DmxStore(), cfg.mapping()
    if mapping.required_addresses() > 512:
        sys.exit(f"{len(cfg.channels)} lights from address {cfg.first_address} needs more than 512 channels.")
    receivers, stop = _start_inputs(cfg, store), _stop_event()
    streamer = HueStreamer(bridge, cfg.area_id, lambda: mapping.frame(store), cfg.fps)

    def report() -> None:
        while not stop.wait(5):
            seen = store.universes_seen()
            if not seen:
                log.info("no DMX received yet - check Lightkey's DMX output settings")
            elif cfg.universe not in seen:
                log.warning("receiving universe(s) %s but mapping uses universe %d", seen, cfg.universe)
    threading.Thread(target=report, daemon=True).start()

    log.info("relaying DMX universe %d (%d lights) to Hue area %s", cfg.universe, len(cfg.channels), cfg.area_id)
    streamer.run(stop)
    for rx in receivers:
        rx.stop()


def cmd_test(args) -> None:
    """Drive the lights straight from the relay with a built-in pattern (no Lightkey needed)."""
    cfg = cfgmod.load(args.config)
    channels, t0 = cfg.channels, time.monotonic()

    def frame():
        t = time.monotonic() - t0
        if args.pattern == "flash":
            level = 65535 if int(t * args.hz * 2) % 2 == 0 else 0
            return {c: (level, level, level) for c in channels}
        if args.pattern == "chase":
            hot = int(t * args.hz) % len(channels)
            return {c: ((65535,) * 3 if i == hot else (0, 0, 0)) for i, c in enumerate(channels)}
        phase = int(t * args.hz) % 3  # colors: all lights switch red -> green -> blue together
        color = [(65535, 0, 0), (0, 65535, 0), (0, 0, 65535)][phase]
        return {c: color for c in channels}

    print(f"Pattern '{args.pattern}' at {args.hz} Hz. Ctrl-C to stop.")
    HueStreamer(_bridge(cfg), cfg.area_id, frame, cfg.fps).run(_stop_event())


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(prog="hue-relay", description=__doc__)
    parser.add_argument("-c", "--config", type=Path, default=cfgmod.DEFAULT_PATH)
    parser.add_argument("-v", "--verbose", action="store_true")
    sub = parser.add_subparsers(dest="command", required=True)

    p = sub.add_parser("init", help="pair with the bridge and write a config file")
    p.add_argument("--ip", help="bridge address (default: look it up via discovery.meethue.com)")
    p.set_defaults(func=cmd_init)
    sub.add_parser("areas", help="list Entertainment areas and which bulb is on which channel").set_defaults(func=cmd_areas)
    sub.add_parser("monitor", help="show incoming DMX mapped to lights, without touching the bridge").set_defaults(func=cmd_monitor)
    sub.add_parser("run", help="relay DMX from Lightkey to the bridge").set_defaults(func=cmd_run)
    p = sub.add_parser("test", help="stream a test pattern to the lights")
    p.add_argument("pattern", choices=["flash", "chase", "colors"])
    p.add_argument("--hz", type=float, default=2.0)
    p.set_defaults(func=cmd_test)

    args = parser.parse_args(argv)
    logging.basicConfig(level=logging.DEBUG if args.verbose else logging.INFO,
                        format="%(asctime)s %(levelname)s %(message)s", datefmt="%H:%M:%S")
    try:
        args.func(args)
    except (HueError, ValueError, FileNotFoundError) as exc:
        sys.exit(f"error: {exc}")


if __name__ == "__main__":
    main()
