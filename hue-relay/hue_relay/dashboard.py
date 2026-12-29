"""Local dashboard: live state of the relay, the bridges and every bulb, served on 127.0.0.1."""

from __future__ import annotations

import json
import logging
import os
import threading
import time
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from . import config as cfgmod
from . import lightkey
from .dmx import DmxStore
from .hue_rest import HueBridge, HueError, bridge_identity, discover_bridges, find_bridge
from .mapping import LAYOUTS, Mapping, display_rgb

log = logging.getLogger("hue_relay")

DEFAULT_PORT = 4480


def xy_to_rgb(x: float, y: float) -> list[int]:
    """CIE xy (Hue's colour) to display sRGB at full brightness."""
    if y <= 0:
        return [255, 255, 255]
    X, Y, Z = x / y, 1.0, (1 - x - y) / y
    rgb = [X * 3.2406 - Y * 1.5372 - Z * 0.4986, -X * 0.9689 + Y * 1.8758 + Z * 0.0415,
           X * 0.0557 - Y * 0.2040 + Z * 1.0570]
    rgb = [max(0.0, c) for c in rgb]
    peak = max(rgb) or 1.0
    rgb = [c / peak for c in rgb]
    rgb = [12.92 * c if c <= 0.0031308 else 1.055 * c ** (1 / 2.4) - 0.055 for c in rgb]
    return [round(255 * min(1.0, c)) for c in rgb]


def mirek_to_rgb(mirek: float) -> list[int]:
    """Colour temperature to an approximate display colour."""
    k = 1_000_000 / max(mirek, 1) / 100
    r = 255 if k <= 66 else 329.7 * (k - 60) ** -0.1332
    g = 99.47 * __import__("math").log(k) - 161.12 if k <= 66 else 288.12 * (k - 60) ** -0.0755
    b = 255 if k >= 66 else (0 if k <= 19 else 138.52 * __import__("math").log(k - 10) - 305.04)
    return [round(max(0, min(255, c))) for c in (r, g, b)]
WEB = Path(__file__).parent / "web"
IDENTIFY_S = 3.0


class Live:
    """Shared state between the streamers, the bridge poller and the dashboard."""

    def __init__(self, cfg: cfgmod.Config, cfg_path: Path, store: DmxStore,
                 stop: threading.Event | None = None) -> None:
        self.cfg, self.cfg_path, self.store = cfg, cfg_path, store
        self.stop = stop or threading.Event()
        self.restart_requested = False
        self.exit_code: int | None = None  # set when the Mac app should restart the relay in another mode
        self.can_switch = os.environ.get("HUE_RELAY_APP") == "1"
        self.pairing: dict = {}  # the bridge being added from the dashboard
        self.lk_candidates: list[str] = []
        self.lk_open: str | None = None  # the project Lightkey has open (or opened last)
        self.lk_project: dict | None = None
        self.lk_error: str | None = None
        self._lk_loaded: tuple[str, float] | None = None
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
        self._cloud_look = float("-inf")  # when Philips' online lookup was last asked for a missing bridge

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
        bcfg.addresses = {c: a for c, a in bcfg.addresses.items() if c in bcfg.channels}
        cfgmod.save(self.cfg, self.cfg_path)
        self.mappings = self.cfg.mappings()

    def set_address(self, i: int, channel: int, address: int | None) -> None:
        """Give one bulb its own DMX address, or (None) let it follow on from the bulb before."""
        bcfg = self.cfg.bridges[i]
        if channel not in bcfg.channels:
            raise ValueError("no such bulb")
        if address is None:
            bcfg.addresses.pop(channel, None)
        else:
            if not 1 <= address <= 513 - self.cfg.footprint:
                raise ValueError(f"address 1-{513 - self.cfg.footprint}")
            bcfg.addresses[channel] = address
        cfgmod.save(self.cfg, self.cfg_path)
        self.mappings = self.cfg.mappings()

    def relocate(self, i: int) -> bool:
        """Bridge i can't be reached: look for it at another address (the router may have moved it)."""
        bcfg = self.cfg.bridges[i]
        if not bcfg.bridge_id:
            return False
        cloud = time.monotonic() - self._cloud_look > 600  # the local lookup usually does it
        if cloud:
            self._cloud_look = time.monotonic()
        ip = find_bridge(bcfg.bridge_id, cloud=cloud)
        if not ip or ip == bcfg.ip:
            return False
        log.info("bridge %s has moved to %s", bcfg.ip, ip)
        bcfg.ip = self.bridges[i].ip = ip
        cfgmod.save(self.cfg, self.cfg_path)
        return True

    # --- adding and removing bridges ---

    def restart(self) -> None:
        """Save and restart the relay so streaming picks up a changed list of bridges or inputs."""
        cfgmod.save(self.cfg, self.cfg_path)
        self.restart_requested = True
        threading.Timer(0.3, self.stop.set).start()  # let the HTTP reply go out first

    def switch_mode(self, demo: bool) -> None:
        """Ask the Mac app to restart the relay as the demo (only the app can do that)."""
        if not demo:
            return
        if not self.can_switch:
            raise ValueError("run `hue-relay demo` in Terminal for the demo")
        from .demo import DEMO_EXIT
        self.exit_code = DEMO_EXIT
        threading.Timer(0.3, self.stop.set).start()

    def discover(self) -> list[dict]:
        ips = []
        try:
            ips = discover_bridges()
        except (OSError, ValueError, KeyError):
            pass
        found = []
        for ip in dict.fromkeys(ips):
            who = bridge_identity(ip)
            found.append({**who, "paired": any(b.ip == ip or (b.bridge_id and b.bridge_id == who["bridge_id"])
                                               for b in self.cfg.bridges)})
        return found

    def start_pairing(self, ip: str) -> None:
        ip = ip.strip()
        if not ip or any(c not in "0123456789.:abcdefABCDEF" for c in ip):
            raise ValueError("enter the bridge's IP address")
        if self.pairing.get("status") == "waiting":
            raise ValueError("already pairing")
        if any(b.ip == ip for b in self.cfg.bridges):
            raise ValueError("that bridge is already added")
        self.pairing = {"ip": ip, "status": "waiting", **bridge_identity(ip), "started": time.time()}

        def work() -> None:
            bridge, mine = HueBridge(ip), self.pairing
            try:
                areas = self._areas_with_saved_keys(ip)  # paired before, no area picked then
                if areas is None:
                    bridge.pair(wait_s=45, cancelled=lambda: self.pairing is not mine)
                    self._pair_keys[ip] = (bridge.app_key, bridge.client_key)
                    self.cfg.pending = [b for b in self.cfg.pending if b.ip != ip] + [cfgmod.BridgeConfig(
                        ip=ip, app_key=bridge.app_key, client_key=bridge.client_key, channels=[],
                        bridge_id=mine.get("bridge_id", ""))]
                    cfgmod.save(self.cfg, self.cfg_path)  # keep the keys even if no area is picked now
                    areas = bridge.entertainment_areas()
                result = {"status": "paired",
                          "areas": [{"id": a.id, "name": a.name, "lights": len(a.channels)} for a in areas]}
            except Exception as exc:  # noqa: BLE001 - shown in the sheet, which would otherwise wait forever
                result = {"status": "error", "error": str(exc)}
            if self.pairing is mine:  # not cancelled meanwhile
                self.pairing = {**mine, **result}
        threading.Thread(target=work, daemon=True).start()

    def _areas_with_saved_keys(self, ip: str) -> list | None:
        saved = next((b for b in self.cfg.pending if b.ip == ip and b.app_key and b.client_key), None)
        if saved is None:
            return None
        try:
            areas = HueBridge(ip, saved.app_key, saved.client_key).entertainment_areas()
        except HueError:
            return None  # the bridge no longer accepts them: pair again
        self._pair_keys[ip] = (saved.app_key, saved.client_key)
        return areas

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
                                                    channels=[c for c, _ in area.channels][:20],
                                                    bridge_id=self.pairing.get("bridge_id", "")))
        self.cfg.pending = [b for b in self.cfg.pending if b.ip != ip]
        self.pairing = {}
        self.restart()

    def remove_bridge(self, i: int) -> None:
        del self.cfg.bridges[i]
        self.restart()

    def set_input(self, universe: int, first_address: int, layout: str | None = None) -> None:
        if not 0 <= universe <= 63999 or not 1 <= first_address <= 512:
            raise ValueError("universe 0-63999, first address 1-512")
        if layout is not None:
            if layout not in LAYOUTS:
                raise ValueError("unknown channel layout")
            self.cfg.layout = layout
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

    # --- Lightkey project ---

    def lightkey_path(self) -> str:
        if self.cfg.lightkey_project:
            return self.cfg.lightkey_project
        if self.lk_open:  # nothing chosen: follow whatever Lightkey has open
            return self.lk_open
        for path in self.lk_candidates:  # nothing chosen yet: the newest project with a universe for us
            try:
                project = lightkey.read_project(path)
            except Exception:  # noqa: BLE001 - a damaged or unusual file shouldn't stop the search
                continue
            if any(u["protocol"] == "sACN" and u["number"] == self.cfg.universe and u["fixtures"]
                   for u in project["universes"]):
                return path
        return ""

    def load_lightkey(self) -> None:
        path = self.lightkey_path()
        if not path:
            self.lk_project, self.lk_error, self._lk_loaded = None, None, None
            return
        try:
            mtime = os.path.getmtime(path)
            if self._lk_loaded == (path, mtime):
                return
            self.lk_project, self.lk_error = lightkey.read_project(path), None
            self._lk_loaded = (path, mtime)
        except Exception as exc:  # noqa: BLE001 - shown on the dashboard instead
            self.lk_project, self.lk_error, self._lk_loaded = None, f"Couldn't read project: {exc}", None

    def choose_lightkey(self, path: str) -> None:
        if path and (not path.endswith(".lightkeyproj") or not os.path.exists(path)):
            raise ValueError("not a Lightkey project")
        self.cfg.lightkey_project = path
        cfgmod.save(self.cfg, self.cfg_path)
        self._lk_loaded = None
        self.load_lightkey()

    def browse_lightkey(self) -> bool:
        path = lightkey.choose_file()
        if path:
            self.choose_lightkey(path)
        return bool(path)

    def poll_lightkey(self, stop: threading.Event) -> None:
        n = 0
        while True:
            try:
                if n % 20 == 0:  # look for new projects every minute
                    self.lk_candidates = lightkey.find_projects()
                self.lk_open = lightkey.lightkey_documents()[0]
                self.load_lightkey()  # re-read when the file is saved in Lightkey
            except Exception as exc:  # noqa: BLE001 - e.g. a project deleted while looking; try again
                log.debug("Lightkey project lookup: %s", exc)
            n += 1
            if stop.wait(3.0):
                return

    def poll_bridges(self, stop: threading.Event) -> None:
        """Bridge details for the dashboard. Asked less often while a bridge streams: it has a show to play."""
        due = [0.0] * len(self.bridges)
        while True:
            for i, bridge in enumerate(self.bridges):
                if time.monotonic() < due[i]:
                    continue
                self._poll_bridge(i, bridge)
                due[i] = time.monotonic() + (15.0 if self._playing(i) and "error" not in self.info[i] else 3.0)
            if stop.wait(1.0):
                return

    def _playing(self, i: int) -> bool:
        return i < len(self.streamers) and self.streamers[i].healthy is True

    def _poll_bridge(self, i: int, bridge: HueBridge) -> None:
        bcfg = self.cfg.bridges[i]
        try:
            self.info[i] = _bridge_details(bridge, bcfg.area_id)
            self._save_cache()
            found = self.info[i].get("bridge_id")
            if found and not bcfg.bridge_id:  # remember who it is, to find it again at another address
                bcfg.bridge_id = found
                cfgmod.save(self.cfg, self.cfg_path)
        except HueError as exc:
            self.info[i] = {**self.info[i], "error": "Can't reach bridge" if "cannot reach" in str(exc) else str(exc)}
        except Exception as exc:  # noqa: BLE001 - an odd reply must not end the polling
            self.info[i] = {**self.info[i], "error": f"Unexpected reply from bridge ({type(exc).__name__})"}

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
                # frames the bridge says it isn't playing don't count
                rates = [0 if s.healthy is False else round((n - p) / (now - t0))
                         for s, n, p in zip(self.streamers, counts, last)]
            else:
                rates = [0] * len(counts)
            self._fps = (now, counts, rates)
        return rates

    def snapshot(self) -> dict:
        cfg, store = self.cfg, self.store
        age = store.age(cfg.universe)
        age = None if age is None else round(age, 1)
        fps = self._bridge_fps()
        now = time.monotonic()
        data = store.get(cfg.universe)
        bridges, fixture = [], 1
        addresses, addr_issues = cfg.light_addresses(), cfg.address_issues()
        for i, bcfg in enumerate(cfg.bridges):
            info = self.info[i] if i < len(self.info) else {}
            members = info.get("channels", {})
            mapping = self.mappings[i]
            lights = []
            for n, ch in enumerate(bcfg.channels):
                address = addresses[i][n]
                rgb = display_rgb(data, address, cfg.layout)
                with self._lock:
                    flashing = self._identify.get((i, ch), 0) > now
                m = members.get(str(ch), {})
                bulbs = m.get("bulbs", [])
                streaming = bool(fps) and i < len(fps) and fps[i] > 0 and \
                    any(b.get("mode") == "streaming" for b in bulbs)
                if streaming or not bulbs:
                    level = max(rgb)
                    full = [round(c * 255 / level) for c in rgb] if level else [0, 0, 0]
                    status = {"on": level > 0, "brightness": round(level / 2.55), "color": full,
                              "source": "dmx" if streaming else "none"}
                else:
                    b0 = bulbs[0]
                    status = {"on": bool(b0.get("on")), "brightness": round(b0.get("brightness") or 0),
                              "color": b0.get("color") or [255, 214, 170], "source": "bridge"}
                lights.append({"fixture": fixture, "address": address, "channel": ch, "status": status,
                               "own_address": ch in bcfg.addresses, "address_issue": addr_issues.get((i, ch)),
                               "names": m.get("names", []), "bulbs": m.get("bulbs", []),
                               "reachable": None if info.get("error") else m.get("reachable"),
                               "rgb": rgb, "identifying": flashing})
                fixture += 1
            area_channels = info.get("area_channels")
            bridges.append({
                "index": i, "ip": bcfg.ip, "fps": fps[i] if i < len(fps) else 0,
                "stalled": i < len(self.streamers) and self.streamers[i].healthy is False,
                "name": info.get("name"), "model": info.get("model"), "zigbee_channel": info.get("zigbee_channel"),
                "area": info.get("area"), "error": info.get("error"), "lights": lights,
                "others": info.get("others", []), "firmware": info.get("firmware"),
                "powerup_mixed": info.get("powerup_mixed", False), "rooms": info.get("rooms", []),
                "area_channels": area_channels,
                "order_matches": area_channels is None or sorted(area_channels) == sorted(bcfg.channels),
            })
        lk = None
        if self.lk_project:
            flat = [l for b in bridges for l in b["lights"]]
            matched = lightkey.match(self.lk_project, cfg.universe, flat, cfg.footprint)
            for l in flat:
                l["lightkey"] = matched["lights"].get(l["fixture"])
            # What Lightkey sends to fixtures without a bulb too, so the stage plan previews the whole show.
            uni = matched["universe"]
            lk_data = store.get(uni["number"]) if uni and uni["protocol"] == "sACN" else None
            lk_data = lk_data if lk_data is not None else data
            unmatched = [{**f, "rgb": display_rgb(lk_data, f["address"], cfg.layout if f.get("footprint") == cfg.footprint
                                                  else "rgb16" if f.get("footprint") == 6 else "rgb")}
                         for f in matched["unmatched"]]
            lk = {"name": self.lk_project["name"], "path": self.lk_project["path"],
                  "universe": uni, "unmatched": unmatched, "issues": matched["issues"]}
        return {
            "demo": False, "can_switch": self.can_switch,
            "lightkey": lk, "lightkey_error": self.lk_error,
            "lightkey_choice": cfg.lightkey_project,
            "lightkey_open": self.lk_open and os.path.basename(self.lk_open)[:-len(".lightkeyproj")],
            "lightkey_candidates": [{"path": p, "name": os.path.basename(p)[:-len(".lightkeyproj")],
                                     "folder": os.path.basename(os.path.dirname(p))}
                                    for p in dict.fromkeys([*([cfg.lightkey_project] if cfg.lightkey_project else []),
                                                            *self.lk_candidates])],
            "input": {"sacn": cfg.sacn, "artnet": cfg.artnet, "universe": cfg.universe,
                      "first_address": cfg.first_address, "footprint": cfg.footprint, "layout": cfg.layout, "dmx_age": age,
                      "problem": store.problem, "senders": store.senders(cfg.universe),
                      "universes": {str(u): r for u, r in sorted(self._universe_rates().items())}},
            "lights": cfg.light_count, "channels_needed": cfg.required_addresses(),
            "pairing": {k: v for k, v in self.pairing.items() if k != "started"},
            "bridges": bridges,
        }


POWERUP = {"safety": "Warm white", "powerfail": "Recover after power loss", "last_on_state": "Last state",
           "custom": "Custom"}


def _light_color(light: dict) -> list[int] | None:
    ct = light.get("color_temperature", {})
    if ct.get("mirek_valid") and ct.get("mirek"):
        return mirek_to_rgb(ct["mirek"])
    xy = light.get("color", {}).get("xy")
    return xy_to_rgb(xy["x"], xy["y"]) if xy else None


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
            "brightness": light.get("dimming", {}).get("brightness"), "mode": light.get("mode"),
            "color": _light_color(light),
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
        "firmware": conf.get("swversion"), "bridge_id": str(conf.get("bridgeid") or "").lower(),
        "area": {"name": area.get("metadata", {}).get("name"), "status": area.get("status")},
        "channels": channels, "area_channels": sorted(int(c) for c in channels), "others": others,
        "powerup_mixed": len(presets) > 1,
        "rooms": sorted(room_list, key=lambda r: r["name"].lower()),
    }


def relay_at(port: int) -> bool:
    """Whether another Hue Relay already answers on this port."""
    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{port}/api/state", timeout=2) as resp:
            state = json.load(resp)
        return "bridges" in state and "pairing" in state
    except (OSError, ValueError, TypeError):
        return False


def serve(live, port: int, stop: threading.Event) -> ThreadingHTTPServer | None:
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
                if self.path == "/api/mode":
                    live.switch_mode(bool(body.get("demo")))
                    return self._json({"ok": True})
                if self.path == "/api/lightkey":
                    live.choose_lightkey(str(body.get("path", "")))
                    return self._json({"ok": True})
                if self.path == "/api/lightkey-browse":
                    return self._json({"ok": live.browse_lightkey()})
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
                        live.set_input(int(body["universe"]), int(body["first_address"]), body.get("layout"))
                    return self._json({"ok": True})
                i = int(body["bridge"])
                if not 0 <= i < len(live.cfg.bridges):
                    raise ValueError("no such bridge")
                if self.path == "/api/identify":
                    live.identify(i, int(body["channel"]))
                elif self.path == "/api/address":
                    a = body.get("address")
                    live.set_address(i, int(body["channel"]), None if a in (None, "") else int(a))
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
