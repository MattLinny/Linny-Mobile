"""Local dashboard: live state of the relay, the bridges and every bulb, served on 127.0.0.1."""

from __future__ import annotations

import json
import logging
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from . import config as cfgmod
from .dmx import DmxStore
from .hue_rest import HueBridge, HueError, discover_bridges
from .mapping import Mapping

log = logging.getLogger("hue_relay")

DEFAULT_PORT = 4480
WEB = Path(__file__).parent / "web"
IDENTIFY_S = 3.0


class Live:
    """Shared state between the streamers, the bridge poller and the dashboard."""

    def __init__(self, cfg: cfgmod.Config, cfg_path: Path, store: DmxStore,
                 stop: threading.Event | None = None) -> None:
        self.cfg, self.cfg_path, self.store = cfg, cfg_path, store
        self.stop = stop or threading.Event()
        self.restart_requested = False
        self.pairing: dict = {}  # the bridge being added from the dashboard
        self._pair_keys: dict[str, tuple[str, str]] = {}
        self.mappings: list[Mapping] = cfg.mappings()
        self.bridges = [HueBridge(b.ip, b.app_key, b.client_key) for b in cfg.bridges]
        self.streamers: list = []
        self.cache_path = cfg_path.with_name(cfg_path.stem + ".cache.json")  # last known bridge details
        try:
            cached = json.loads(self.cache_path.read_text())
        except (OSError, ValueError):
            cached = {}
        self.info: list[dict] = [dict(cached.get(b.ip, {})) for b in cfg.bridges]  # filled by the poller
        self._identify: dict[tuple[int, int], float] = {}  # (bridge index, channel) -> until
        self._lock = threading.Lock()
        self._rates: tuple[float, dict[int, int], dict[int, float]] = (time.monotonic(), {}, {})
        self._fps: tuple[float, list[int], list[int]] = (time.monotonic(), [], [])

    # --- streaming ---

    def frame(self, i: int) -> dict:
        out = self.mappings[i].frame(self.store)
        now = time.monotonic()
        with self._lock:
            flashing = [ch for (b, ch), until in self._identify.items() if b == i and until > now]
        if flashing:
            on = int(now * 4) % 2 == 0
            for ch in flashing:
                out[ch] = (65535, 65535, 65535) if on else (0, 0, 0)
        return out

    def identify(self, i: int, channel: int) -> None:
        with self._lock:
            self._identify[(i, channel)] = time.monotonic() + IDENTIFY_S

    def set_order(self, i: int, channels: list[int]) -> None:
        bcfg = self.cfg.bridges[i]
        bcfg.channels = [int(c) for c in channels]
        cfgmod.save(self.cfg, self.cfg_path)
        self.mappings = self.cfg.mappings()

    # --- adding and removing bridges ---

    def restart(self) -> None:
        """Save and restart the relay so streaming picks up a changed list of bridges or inputs."""
        cfgmod.save(self.cfg, self.cfg_path)
        self.restart_requested = True
        threading.Timer(0.3, self.stop.set).start()  # let the HTTP reply go out first

    def discover(self) -> list[dict]:
        ips = []
        try:
            ips = discover_bridges()
        except (OSError, ValueError, KeyError):
            pass
        found = []
        for ip in dict.fromkeys(ips):
            found.append({**_bridge_identity(ip), "paired": any(b.ip == ip for b in self.cfg.bridges)})
        return found

    def start_pairing(self, ip: str) -> None:
        ip = ip.strip()
        if not ip or any(c not in "0123456789.:abcdefABCDEF" for c in ip):
            raise ValueError("enter the bridge's IP address")
        if self.pairing.get("status") == "waiting":
            raise ValueError("already pairing")
        if any(b.ip == ip for b in self.cfg.bridges):
            raise ValueError("that bridge is already added")
        self.pairing = {"ip": ip, "status": "waiting", **_bridge_identity(ip), "started": time.time()}

        def work() -> None:
            bridge, mine = HueBridge(ip), self.pairing
            try:
                bridge.pair(wait_s=45, cancelled=lambda: self.pairing is not mine)
                self._pair_keys[ip] = (bridge.app_key, bridge.client_key)
                areas = bridge.entertainment_areas()
                result = {"status": "paired",
                          "areas": [{"id": a.id, "name": a.name, "lights": len(a.channels)} for a in areas]}
            except (HueError, OSError) as exc:
                result = {"status": "error", "error": str(exc)}
            if self.pairing is mine:  # not cancelled meanwhile
                self.pairing = {**mine, **result}
        threading.Thread(target=work, daemon=True).start()

    def refresh_areas(self) -> None:
        ip = self.pairing.get("ip")
        if ip not in self._pair_keys:
            raise ValueError("not paired yet")
        bridge = HueBridge(ip, *self._pair_keys[ip])
        self.pairing = {**self.pairing, "status": "paired", "areas": [
            {"id": a.id, "name": a.name, "lights": len(a.channels)} for a in bridge.entertainment_areas()]}

    def add_bridge(self, area_id: str) -> None:
        ip = self.pairing.get("ip")
        if ip not in self._pair_keys:
            raise ValueError("not paired yet")
        bridge = HueBridge(ip, *self._pair_keys[ip])
        area = next((a for a in bridge.entertainment_areas() if a.id == area_id), None)
        if area is None:
            raise ValueError("no such Entertainment area")
        app_key, client_key = self._pair_keys[ip]
        self.cfg.bridges.append(cfgmod.BridgeConfig(ip=ip, app_key=app_key, client_key=client_key, area_id=area.id,
                                                    channels=[c for c, _ in area.channels][:20]))
        self.pairing = {}
        self.restart()

    def remove_bridge(self, i: int) -> None:
        del self.cfg.bridges[i]
        self.restart()

    def set_input(self, universe: int, first_address: int) -> None:
        if not 0 <= universe <= 63999 or not 1 <= first_address <= 512:
            raise ValueError("universe 0-63999, first address 1-512")
        self.cfg.universe, self.cfg.first_address = universe, first_address
        self.cfg.sacn_universes = [universe]
        self.restart()

    # --- edits on the bridge ---

    def refresh(self, i: int) -> None:
        self.info[i] = _bridge_details(self.bridges[i], self.cfg.bridges[i].area_id)
        self._save_cache()

    def rename(self, i: int, device_id: str, name: str) -> None:
        name = name.strip()
        if not 1 <= len(name) <= 32:
            raise ValueError("name must be 1-32 characters")
        bridge = self.bridges[i]
        meta = bridge._request("GET", f"/clip/v2/resource/device/{device_id}")["data"][0].get("metadata", {})
        bridge._request("PUT", f"/clip/v2/resource/device/{device_id}",
                        {"metadata": {"name": name, "archetype": meta.get("archetype", "classic_bulb")}})
        self.refresh(i)

    def move_to_room(self, i: int, device_id: str, room_id: str) -> None:
        bridge = self.bridges[i]
        rooms = bridge._request("GET", "/clip/v2/resource/room")["data"]
        target = next((r for r in rooms if r["id"] == room_id), None)
        if target is None:
            raise ValueError("no such room")
        for room in rooms:  # a device can only be in one room: take it out of its current one first
            kids = room.get("children", [])
            if room is not target and any(c["rid"] == device_id for c in kids):
                bridge._request("PUT", f"/clip/v2/resource/room/{room['id']}",
                                {"children": [c for c in kids if c["rid"] != device_id]})
        kids = target.get("children", [])
        if not any(c["rid"] == device_id for c in kids):
            bridge._request("PUT", f"/clip/v2/resource/room/{room_id}",
                            {"children": kids + [{"rid": device_id, "rtype": "device"}]})
        self.refresh(i)

    def set_powerup(self, i: int, light_ids: list[str], preset: str) -> None:
        if preset not in ("safety", "powerfail", "last_on_state"):
            raise ValueError("unknown power-on setting")
        for light_id in light_ids:
            self.bridges[i]._request("PUT", f"/clip/v2/resource/light/{light_id}", {"powerup": {"preset": preset}})
        self.refresh(i)

    # --- bridge details (slow, polled) ---

    def poll_bridges(self, stop: threading.Event) -> None:
        while True:
            for i, (bcfg, bridge) in enumerate(zip(self.cfg.bridges, self.bridges)):
                try:
                    self.info[i] = _bridge_details(bridge, bcfg.area_id)
                    self._save_cache()
                except HueError as exc:
                    self.info[i] = {**self.info[i], "error": "Can't reach bridge" if "cannot reach" in str(exc) else str(exc)}
                except (OSError, KeyError, IndexError, ValueError) as exc:
                    self.info[i] = {**self.info[i], "error": str(exc)}
            if stop.wait(3.0):
                return

    def _save_cache(self) -> None:
        keep = {b.ip: {k: v for k, v in info.items() if k != "error"}
                for b, info in zip(self.cfg.bridges, self.info) if info and "error" not in info}
        try:
            self.cache_path.write_text(json.dumps(keep))
        except OSError:
            pass

    # --- snapshot for the page ---

    def _universe_rates(self) -> dict[int, float]:
        now = time.monotonic()
        t0, last, rates = self._rates
        if now - t0 >= 1.0:
            counts = dict(self.store.packets)
            rates = {u: round((n - last.get(u, 0)) / (now - t0)) for u, n in counts.items()}
            self._rates = (now, counts, rates)
        return rates

    def _bridge_fps(self) -> list[int]:
        now = time.monotonic()
        t0, last, rates = self._fps
        if now - t0 >= 1.0 or len(rates) != len(self.streamers):
            counts = [s.frames_sent for s in self.streamers]
            if len(last) == len(counts):
                rates = [round((n - p) / (now - t0)) for n, p in zip(counts, last)]
            else:
                rates = [0] * len(counts)
            self._fps = (now, counts, rates)
        return rates

    def snapshot(self) -> dict:
        cfg, store = self.cfg, self.store
        age = None if store.last_rx is None else round(time.monotonic() - store.last_rx, 1)
        fps = self._bridge_fps()
        now = time.monotonic()
        data = store.get(cfg.universe)
        bridges, fixture = [], 1
        for i, bcfg in enumerate(cfg.bridges):
            info = self.info[i] if i < len(self.info) else {}
            members = info.get("channels", {})
            mapping = self.mappings[i]
            lights = []
            for n, ch in enumerate(bcfg.channels):
                address = mapping.first_address + 3 * n
                rgb = [0, 0, 0]
                if data is not None and address + 1 < len(data):
                    rgb = list(data[address - 1:address + 2])
                with self._lock:
                    flashing = self._identify.get((i, ch), 0) > now
                m = members.get(str(ch), {})
                lights.append({"fixture": fixture, "address": address, "channel": ch,
                               "names": m.get("names", []), "bulbs": m.get("bulbs", []),
                               "reachable": None if info.get("error") else m.get("reachable"),
                               "rgb": rgb, "identifying": flashing})
                fixture += 1
            area_channels = info.get("area_channels")
            bridges.append({
                "index": i, "ip": bcfg.ip, "fps": fps[i] if i < len(fps) else 0,
                "name": info.get("name"), "model": info.get("model"), "zigbee_channel": info.get("zigbee_channel"),
                "area": info.get("area"), "error": info.get("error"), "lights": lights,
                "others": info.get("others", []), "firmware": info.get("firmware"),
                "powerup_mixed": info.get("powerup_mixed", False), "rooms": info.get("rooms", []),
                "area_channels": area_channels,
                "order_matches": area_channels is None or sorted(area_channels) == sorted(bcfg.channels),
            })
        return {
            "input": {"sacn": cfg.sacn, "artnet": cfg.artnet, "universe": cfg.universe,
                      "first_address": cfg.first_address, "dmx_age": age,
                      "universes": {str(u): r for u, r in sorted(self._universe_rates().items())}},
            "lights": cfg.light_count, "channels_needed": cfg.required_addresses(),
            "pairing": {k: v for k, v in self.pairing.items() if k != "started"},
            "bridges": bridges,
        }


POWERUP = {"safety": "Warm white", "powerfail": "Recover after power loss", "last_on_state": "Last state",
           "custom": "Custom"}


def _bridge_identity(ip: str) -> dict:
    """Name and model a bridge reports without pairing."""
    try:
        conf = HueBridge(ip)._request("GET", "/api/0/config", timeout=3)
        return {"ip": ip, "name": conf.get("name"), "model": conf.get("modelid")}
    except (HueError, OSError, ValueError):
        return {"ip": ip, "name": None, "model": None}


def _bridge_details(bridge: HueBridge, area_id: str) -> dict:
    get = lambda path: bridge._request("GET", path)  # noqa: E731
    conf = get(f"/api/{bridge.app_key}/config")
    devices = {d["id"]: d for d in get("/clip/v2/resource/device")["data"]}
    reach = {z["owner"]["rid"]: z["status"] == "connected"
             for z in get("/clip/v2/resource/zigbee_connectivity")["data"]}
    ent_owner = {s["id"]: s["owner"]["rid"] for s in get("/clip/v2/resource/entertainment")["data"]}
    lights = {l["owner"]["rid"]: l for l in get("/clip/v2/resource/light")["data"]}
    rooms, room_list = {}, []
    for room in get("/clip/v2/resource/room")["data"]:
        room_list.append({"id": room["id"], "name": room.get("metadata", {}).get("name", "?")})
        for child in room.get("children", []):
            rooms[child["rid"]] = room["id"]
    room_names = {r["id"]: r["name"] for r in room_list}
    area = get(f"/clip/v2/resource/entertainment_configuration/{area_id}")["data"][0]

    def about(owner: str | None) -> dict:
        dev, light = devices.get(owner, {}), lights.get(owner, {})
        product = dev.get("product_data", {})
        preset = light.get("powerup", {}).get("preset")
        return {
            "name": dev.get("metadata", {}).get("name", "?"),
            "product": product.get("product_name"), "model": product.get("model_id"),
            "firmware": product.get("software_version"),
            "gamut": light.get("color", {}).get("gamut_type"),
            "min_dim": light.get("dimming", {}).get("min_dim_level"),
            "powerup": POWERUP.get(preset, preset), "powerup_preset": preset,
            "room": room_names.get(rooms.get(owner)), "room_id": rooms.get(owner),
            "device_id": owner, "light_id": light.get("id"),
            "reachable": reach.get(owner, False), "on": light.get("on", {}).get("on", False),
        }

    in_area, channels = set(), {}
    for ch in area.get("channels", []):
        owners = [ent_owner.get(m["service"]["rid"]) for m in ch.get("members", [])]
        in_area.update(owners)
        bulbs = [about(o) for o in owners]
        channels[str(ch["channel_id"])] = {
            "names": [b["name"] for b in bulbs],
            "reachable": all(b["reachable"] for b in bulbs),
            "bulbs": bulbs,
        }
    others = sorted((about(o) for o in lights if o not in in_area),
                    key=lambda o: (not o["reachable"], o["name"]))
    presets = {b["powerup"] for c in channels.values() for b in c["bulbs"]}
    return {
        "name": conf.get("name"), "model": conf.get("modelid"), "zigbee_channel": conf.get("zigbeechannel"),
        "firmware": conf.get("swversion"),
        "area": {"name": area.get("metadata", {}).get("name"), "status": area.get("status")},
        "channels": channels, "area_channels": sorted(int(c) for c in channels), "others": others,
        "powerup_mixed": len(presets) > 1,
        "rooms": sorted(room_list, key=lambda r: r["name"].lower()),
    }


def serve(live: Live, port: int, stop: threading.Event) -> ThreadingHTTPServer | None:
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def _send(self, code: int, body: bytes, ctype: str) -> None:
            self.send_response(code)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(body)

        def _json(self, payload, code: int = 200) -> None:
            self._send(code, json.dumps(payload).encode(), "application/json")

        def do_GET(self):
            if self.path in ("/", "/index.html"):
                self._send(200, (WEB / "index.html").read_bytes(), "text/html; charset=utf-8")
            elif self.path == "/api/state":
                self._json(live.snapshot())
            else:
                self._send(404, b"not found", "text/plain")

        def do_POST(self):
            # A custom header forces a CORS preflight, which we never answer: other web pages can't post here.
            if self.headers.get("X-Hue-Relay") != "1":
                return self._send(403, b"forbidden", "text/plain")
            try:
                body = json.loads(self.rfile.read(int(self.headers.get("Content-Length") or 0)) or b"{}")
                if self.path == "/api/discover":
                    return self._json({"bridges": live.discover()})
                if self.path in ("/api/pair", "/api/pair-areas", "/api/add-bridge", "/api/pair-cancel", "/api/input"):
                    if self.path == "/api/pair":
                        live.start_pairing(str(body["ip"]))
                    elif self.path == "/api/pair-areas":
                        live.refresh_areas()
                    elif self.path == "/api/add-bridge":
                        live.add_bridge(str(body["area"]))
                    elif self.path == "/api/pair-cancel":
                        live.pairing = {}
                    else:
                        live.set_input(int(body["universe"]), int(body["first_address"]))
                    return self._json({"ok": True})
                i = int(body["bridge"])
                if not 0 <= i < len(live.cfg.bridges):
                    raise ValueError("no such bridge")
                if self.path == "/api/identify":
                    live.identify(i, int(body["channel"]))
                elif self.path == "/api/order":
                    channels = [int(c) for c in body["channels"]]
                    if sorted(channels) != sorted(live.cfg.bridges[i].channels):
                        raise ValueError("order must use the same channels")
                    live.set_order(i, channels)
                elif self.path == "/api/rename":
                    live.rename(i, str(body["device"]), str(body["name"]))
                elif self.path == "/api/room":
                    live.move_to_room(i, str(body["device"]), str(body["room"]))
                elif self.path == "/api/powerup":
                    live.set_powerup(i, [str(x) for x in body["lights"]], str(body["preset"]))
                elif self.path == "/api/remove-bridge":
                    live.remove_bridge(i)
                elif self.path == "/api/use-area":
                    channels = (live.info[i].get("area_channels") or [])[:20]
                    if not channels:
                        raise ValueError("bridge details not loaded yet")
                    live.set_order(i, channels)
                else:
                    return self._send(404, b"not found", "text/plain")
            except (KeyError, ValueError, TypeError) as exc:
                return self._json({"error": str(exc)}, 400)
            except (HueError, OSError) as exc:
                return self._json({"error": str(exc)}, 502)
            self._json({"ok": True})

    try:
        server = ThreadingHTTPServer(("127.0.0.1", port), Handler)
    except OSError as exc:
        log.warning("dashboard not started: %s", exc)
        return None
    server.daemon_threads = True
    threading.Thread(target=server.serve_forever, daemon=True, name="dashboard").start()
    threading.Thread(target=lambda: (stop.wait(), server.shutdown()), daemon=True).start()
    log.info("dashboard at http://127.0.0.1:%d", port)
    return server
