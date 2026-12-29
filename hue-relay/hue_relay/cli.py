"""hue-relay command line."""

from __future__ import annotations

import argparse
import json
import logging
import os
import signal
import sys
import threading
import time
from pathlib import Path

from . import config as cfgmod
from . import dashboard
from .dmx import DmxStore, start_artnet, start_sacn
from .hue_rest import HueBridge, HueError, discover_bridges
from .stream import MAX_CHANNELS, HueStreamer

log = logging.getLogger("hue_relay")


def _stop_event() -> threading.Event:
    stop = threading.Event()
    for sig in (signal.SIGINT, signal.SIGTERM):
        signal.signal(sig, lambda *_: stop.set())
    return stop


def _bridges(cfg: cfgmod.Config) -> list[tuple[cfgmod.BridgeConfig, HueBridge]]:
    cfg.set_aside_pending()
    if not cfg.bridges:
        sys.exit("Config is missing bridge details - run `hue-relay init` first.")
    return [(b, HueBridge(b.ip, b.app_key, b.client_key)) for b in cfg.bridges]


def _stream_all(cfg: cfgmod.Config, bridges: list[HueBridge], frame_fns: list, stop: threading.Event,
                relocate=None) -> list[HueStreamer]:
    """Start one streamer thread per bridge; returns the streamers (already running)."""
    streamers = []
    for i, (bcfg, bridge, frame) in enumerate(zip(cfg.bridges, bridges, frame_fns)):
        streamer = HueStreamer(bridge, bcfg.area_id, frame, cfg.fps,
                               relocate=(lambda i=i: relocate(i)) if relocate else None)
        threading.Thread(target=streamer.run, args=(stop,), daemon=False, name=f"stream-{bcfg.ip}").start()
        streamers.append(streamer)
    return streamers


def _wait_streamers(stop: threading.Event) -> None:
    while not stop.wait(0.5):
        pass
    for t in threading.enumerate():
        if t.name.startswith("stream-"):
            t.join(timeout=5)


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
    saved = cfgmod.load(args.config) if args.config.exists() else cfgmod.Config()
    ip = args.ip or next((b.ip for b in saved.bridges if not b.ready), None)
    if not ip:
        print("Looking for a bridge via discovery.meethue.com ...")
        found = [f for f in discover_bridges() if not saved.bridge(f)]
        if not found:
            sys.exit("No new bridge found - pass --ip <bridge address>.")
        ip = found[0]
    entry = saved.bridge(ip)
    if entry and entry.app_key and entry.client_key:
        bridge = HueBridge(ip, entry.app_key, entry.client_key)
        print(f"Already paired with {ip}; picking an Entertainment area.")
    else:
        bridge = HueBridge(ip)
        input(f"Bridge at {ip}. Press the round link button on top of the bridge, then press Enter here... ")
        bridge.pair()
        if entry is None:
            entry = cfgmod.BridgeConfig(ip=ip)
            saved.bridges.append(entry)
        entry.app_key, entry.client_key = bridge.app_key, bridge.client_key
        cfgmod.save(saved, args.config)  # keep the keys even if no area exists yet
        print("Paired.")

    areas = bridge.entertainment_areas()
    if not areas:
        sys.exit("No Entertainment areas on this bridge. Create one in the Hue app "
                 "(Settings > Entertainment areas) containing your bulbs, then re-run init "
                 "(no button press needed).")
    for i, area in enumerate(areas):
        print(f"  [{i}] {area.name}  ({len(area.channels)} lights)")
    pick = 0 if len(areas) == 1 else int(input("Which area? "))
    area = areas[pick]
    if len(area.channels) > MAX_CHANNELS:
        print(f"Warning: area has {len(area.channels)} lights; only {MAX_CHANNELS} can be streamed.")

    entry.area_id = area.id
    entry.channels = [c for c, _ in area.channels][:MAX_CHANNELS]
    cfgmod.save(saved, args.config)
    n = saved.bridges.index(entry)
    first = sum(len(b.channels) for b in saved.bridges[:n]) + 1
    print(f"Saved {args.config}. Bridge {n + 1} of {len(saved.bridges)} drives lights "
          f"{first}-{first + len(entry.channels) - 1} in the Lightkey patch.")


def cmd_forget(args) -> None:
    cfg = cfgmod.load(args.config)
    if not cfg.bridge(args.ip):
        sys.exit(f"No bridge {args.ip} in {args.config}.")
    cfg.bridges = [b for b in cfg.bridges if b.ip != args.ip]
    cfgmod.save(cfg, args.config)
    print(f"Removed {args.ip}. {len(cfg.bridges)} bridge(s) left.")


def cmd_areas(args) -> None:
    cfg = cfgmod.load(args.config)
    first = 1
    for bcfg, bridge in _bridges(cfg):
        print(f"Bridge {bcfg.ip}  (lights {first}-{first + len(bcfg.channels) - 1} in the patch)")
        first += len(bcfg.channels)
        for area in bridge.entertainment_areas():
            marker = "*" if area.id == bcfg.area_id else " "
            print(f"  {marker} {area.name}  [{area.status}]  {area.id}")
            for channel, name in area.channels:
                print(f"        channel {channel:2d}  {name}")


def cmd_monitor(args) -> None:
    """Show what Lightkey is sending, mapped onto the lights, without touching the bridge."""
    cfg = cfgmod.load(args.config)
    cfg.set_aside_pending()
    store, mappings = DmxStore(), cfg.mappings()
    receivers, stop = _start_inputs(cfg, store), _stop_event()
    print("Listening. Ctrl-C to quit. Each block is one light, in patch order; | separates bridges.")
    last_seen: list[int] = []
    while not stop.wait(0.1):
        seen = store.universes_seen()
        if seen != last_seen:
            print(f"\nreceiving universe(s): {seen}   (mapping uses universe {cfg.universe})")
            last_seen = seen
        groups = []
        for m in mappings:
            frame = m.frame(store)
            groups.append("".join(f"\x1b[48;2;{r >> 8};{g >> 8};{b >> 8}m   \x1b[0m"
                                  for r, g, b in (frame[c] for c in m.channels)))
        print("\r" + "|".join(groups), end="", flush=True)
    for rx in receivers:
        rx.stop()


RESTART_EXIT = 75  # the menu bar app restarts the relay straight away on this code


def _exit_with_app(stop: threading.Event) -> None:
    """Started by the Mac app: stop when the app is gone (even if it crashed), so no relay is left behind."""
    if os.environ.get("HUE_RELAY_APP") != "1":
        return
    parent = os.getppid()

    def watch() -> None:
        while not stop.wait(1.0):
            if os.getppid() != parent:
                log.warning("the Hue Relay app is gone; stopping")
                stop.set()
    threading.Thread(target=watch, daemon=True).start()


def _serve_or_exit(live, port: int, stop: threading.Event):
    """Serve the dashboard. Two relays would fight over the bulbs, so give up if another one holds the port."""
    deadline = time.monotonic() + 6  # one that is just shutting down gets a moment
    while True:
        server = dashboard.serve(live, port, stop)
        if server or not dashboard.relay_at(port):
            return server
        if time.monotonic() > deadline or stop.is_set():
            sys.exit(f"error: Hue Relay is already running (port {port})")
        stop.wait(1)


def cmd_run(args) -> None:
    if not args.config.exists() and args.dashboard_port:
        # First run (e.g. a fresh install of the app): start empty; bridges are added from the dashboard.
        args.config.parent.mkdir(parents=True, exist_ok=True)
        cfgmod.save(cfgmod.Config(artnet=False, sacn=True, sacn_universes=[1], universe=1), args.config)
    cfg = cfgmod.load(args.config)
    cfg.set_aside_pending()
    if not cfg.bridges and not args.dashboard_port:
        sys.exit("Config is missing bridge details - run `hue-relay init` first.")
    if cfg.required_addresses() > 512:  # those bulbs stay dark; the dashboard marks them so it can be fixed there
        log.warning("some lights run past DMX address 512 (last channel %d)", cfg.required_addresses())
    store, stop = DmxStore(), _stop_event()
    _exit_with_app(stop)
    live = dashboard.Live(cfg, args.config, store, stop)
    if args.dashboard_port:
        _serve_or_exit(live, args.dashboard_port, stop)
    receivers = _start_inputs(cfg, store)

    def report() -> None:
        said = None
        while not stop.wait(5):
            seen = store.universes_seen()
            now = "none" if not seen else "ok" if cfg.universe in seen else f"wrong {seen}"
            if now != said:  # only when it changes, not every 5 seconds
                if now == "none":
                    log.info("no DMX received yet - check Lightkey's DMX output settings")
                elif now != "ok":
                    log.warning("receiving universe(s) %s but mapping uses universe %d", seen, cfg.universe)
            said = now
    threading.Thread(target=report, daemon=True).start()

    log.info("relaying DMX universe %d (%d lights) to %d bridge(s)", cfg.universe, cfg.light_count, len(cfg.bridges))
    streamers = _stream_all(cfg, live.bridges, [(lambda i=i: live.frame(i)) for i in range(len(cfg.bridges))], stop,
                            relocate=live.relocate)
    live.streamers = streamers
    if args.dashboard_port:
        threading.Thread(target=live.poll_bridges, args=(stop,), daemon=True).start()
        threading.Thread(target=live.poll_lightkey, args=(stop,), daemon=True).start()
    if args.status:
        threading.Thread(target=_status_lines, args=(store, streamers, cfg, stop), daemon=True).start()
    _wait_streamers(stop)
    for rx in receivers:
        rx.stop()
    if live.exit_code:
        sys.exit(live.exit_code)
    if live.restart_requested:
        sys.exit(RESTART_EXIT)


def cmd_demo(args) -> None:
    """The dashboard with pretend bridges and bulbs; nothing is sent to real lights."""
    from .demo import DemoLive
    stop = _stop_event()
    live = DemoLive(stop)
    _exit_with_app(stop)
    if not _serve_or_exit(live, args.dashboard_port, stop):
        sys.exit(f"error: port {args.dashboard_port} is busy (is the relay or the app running?)")
    if args.status:
        def status() -> None:
            while not stop.wait(1.0):
                print("@status " + json.dumps(live.status_line()), flush=True)
        threading.Thread(target=status, daemon=True).start()
    else:
        print(f"Demo at http://127.0.0.1:{args.dashboard_port}  (Ctrl-C to quit)")
    stop.wait()
    if live.exit_code:
        sys.exit(live.exit_code)


def _status_lines(store: DmxStore, streamers: list[HueStreamer], cfg: cfgmod.Config,
                  stop: threading.Event) -> None:
    """One JSON line per second on stdout, read by the menu bar app."""
    last = [s.frames_sent for s in streamers]
    while not stop.wait(1.0):
        now = [s.frames_sent for s in streamers]
        # frames that the bridge says it isn't playing don't count
        rates, last = [0 if s.healthy is False else n - p for s, n, p in zip(streamers, now, last)], now
        age = store.age(cfg.universe)
        age = None if age is None else round(age, 1)
        print("@status " + json.dumps({
            "fps": min(rates, default=0), "dmx_age": age, "universes": store.universes_seen(),
            "universe": cfg.universe, "lights": cfg.light_count,
            "bridge": ", ".join(b.ip for b in cfg.bridges),
            "bridges": [{"ip": b.ip, "fps": r} for b, r in zip(cfg.bridges, rates)],
        }), flush=True)


def cmd_test(args) -> None:
    """Drive the lights straight from the relay with a built-in pattern (no Lightkey needed)."""
    cfg = cfgmod.load(args.config)
    _bridges(cfg)
    total, t0 = cfg.light_count, time.monotonic()

    def color(i: int) -> tuple[int, int, int]:  # i = light number in patch order, across all bridges
        t = time.monotonic() - t0
        if args.pattern == "flash":
            return (65535,) * 3 if int(t * args.hz * 2) % 2 == 0 else (0, 0, 0)
        if args.pattern == "chase":
            return (65535,) * 3 if i == int(t * args.hz) % total else (0, 0, 0)
        return [(65535, 0, 0), (0, 65535, 0), (0, 0, 65535)][int(t * args.hz) % 3]

    frames, offset = [], 0
    for b in cfg.bridges:
        frames.append(lambda b=b, o=offset: {c: color(o + i) for i, c in enumerate(b.channels)})
        offset += len(b.channels)
    print(f"Pattern '{args.pattern}' at {args.hz} Hz on {total} light(s), {len(cfg.bridges)} bridge(s). Ctrl-C to stop.")
    stop = _stop_event()
    _stream_all(cfg, [HueBridge(b.ip, b.app_key, b.client_key) for b in cfg.bridges], frames, stop)
    _wait_streamers(stop)


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(prog="hue-relay", description=__doc__)
    parser.add_argument("-c", "--config", type=Path, default=cfgmod.DEFAULT_PATH)
    parser.add_argument("-v", "--verbose", action="store_true")
    sub = parser.add_subparsers(dest="command", required=True)

    p = sub.add_parser("init", help="pair with a bridge (new or existing) and pick its Entertainment area")
    p.add_argument("--ip", help="bridge address (default: look it up via discovery.meethue.com)")
    p.set_defaults(func=cmd_init)
    p = sub.add_parser("forget", help="remove a bridge from the config")
    p.add_argument("--ip", required=True)
    p.set_defaults(func=cmd_forget)
    sub.add_parser("areas", help="list Entertainment areas and which bulb is on which channel").set_defaults(func=cmd_areas)
    sub.add_parser("monitor", help="show incoming DMX mapped to lights, without touching the bridge").set_defaults(func=cmd_monitor)
    p = sub.add_parser("run", help="relay DMX from Lightkey to the bridge")
    p.add_argument("--status", action="store_true", help="print a JSON status line every second")
    p.add_argument("--dashboard-port", type=int, default=dashboard.DEFAULT_PORT,
                   help="serve the dashboard on 127.0.0.1 at this port (0 = off)")
    p.set_defaults(func=cmd_run)
    p = sub.add_parser("demo", help="the dashboard with pretend bridges and bulbs (no real lights)")
    p.add_argument("--status", action="store_true", help="print a JSON status line every second")
    p.add_argument("--dashboard-port", type=int, default=dashboard.DEFAULT_PORT)
    p.set_defaults(func=cmd_demo)
    p = sub.add_parser("test", help="stream a test pattern to the lights")
    p.add_argument("pattern", choices=["flash", "chase", "colors"])
    p.add_argument("--hz", type=float, default=2.0)
    p.set_defaults(func=cmd_test)

    args = parser.parse_args(argv)
    logging.basicConfig(level=logging.DEBUG if args.verbose else logging.INFO,
                        format="%(asctime)s %(levelname)s %(message)s", datefmt="%H:%M:%S")
    try:
        args.func(args)
    except (HueError, ValueError, OSError) as exc:
        sys.exit(f"error: {exc}")


if __name__ == "__main__":
    main()
