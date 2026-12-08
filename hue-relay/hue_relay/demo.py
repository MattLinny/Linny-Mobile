"""Demo mode: the dashboard with pretend bridges, bulbs and a Lightkey show. Nothing is sent to the network.

`DemoLive` answers the same calls as `dashboard.Live`, so the real dashboard (and every edit in it) works
against bulbs that only exist in memory.
"""

from __future__ import annotations

import colorsys
import math
import os
import threading
import time
from types import SimpleNamespace

from . import lightkey
from .mapping import LAYOUTS

DEMO_EXIT, NORMAL_EXIT = 76, 77  # ask the Mac app to restart the relay in demo / normal mode

ROOMS = [{"id": "room-stage", "name": "Stage"}, {"id": "room-sanctuary", "name": "Sanctuary"},
         {"id": "room-foyer", "name": "Foyer"}]
# name, ip, Entertainment area, bulbs, bulb name prefix
BRIDGES = [("Stage Left", "10.0.0.201", "Stage Left", 10, "Left"),
           ("Stage Right", "10.0.0.202", "Stage Right", 10, "Right"),
           ("Balcony", "10.0.0.203", "Balcony", 6, "Balcony")]
PRODUCTS = [("Hue color lamp", "LCA001", "C", 1.0), ("Hue Essential lamp", "LCA017", "C", 2.0)]
SCENE_S, FADE_S = 12.0, 2.5
# The amaran key light per scene: kelvin, level 0-1.
KEY_LOOKS = [(5600, 0.8), (3200, 0.55), (4300, 0.65), (3600, 0.7)]
AMARAN_APP = [{"name": "Key Light", "node": 2}, {"name": "Back Light", "node": 4}]


def _stage_plan(fp: int = 3) -> list[dict]:
    """24 fixtures in three rows of eight: the first 20 get bulbs, the last 4 are 'fixtures without a bulb'."""
    out = []
    for n in range(24):
        row, col = divmod(n, 8)
        out.append({"name": f"B{n + 1}", "profile": "Hue Bulb", "manufacturer": "Demo", "address": 1 + fp * n,
                    "footprint": fp, "x": -210.0 + 60 * col, "y": 100.0 - 100 * row})
    out.append({"name": "Key", "profile": "amaran 200x S", "manufacturer": "Demo", "address": 1 + 24 * fp,
                "footprint": 2, "x": 0.0, "y": -150.0})
    return out


def _hsv(h: float, s: float, v: float) -> list[int]:
    return [round(c * 255) for c in colorsys.hsv_to_rgb(h % 1, max(0, min(1, s)), max(0, min(1, v)))]


def _scene(k: int, t: float, i: int, n: int, x: float, y: float) -> tuple[list[int], float]:
    """Colour (full brightness) and level 0-1 for light i of n at stage position x, y (each 0-1)."""
    k %= 4
    if k == 0:  # rainbow drifting across the stage
        return _hsv(t * 0.06 + x * 0.6, 0.9, 1), 0.85
    if k == 1:  # warm worship wash, slow breathing
        return _hsv(0.075 + 0.02 * math.sin(t * 0.3 + i), 0.7, 1), 0.35 + 0.3 * (0.5 + 0.5 * math.sin(t * 0.9 + x * 4))
    if k == 2:  # blue bed with a white spot chasing through the patch
        d = min(abs((t * 3) % n - i), n - abs((t * 3) % n - i))
        spot = max(0.0, 1 - d / 1.6)
        return _hsv(0.62 - 0.05 * spot, 0.85 * (1 - spot), 1), 0.22 + 0.78 * spot
    # sunrise: deep red at the front to gold at the back
    return _hsv(0.0 + 0.11 * y + 0.01 * math.sin(t), 0.95 - 0.25 * y, 1), 0.4 + 0.5 * y


class DemoLive:
    def __init__(self, stop: threading.Event | None = None, universe: int = 1) -> None:
        self.stop = stop or threading.Event()
        self.restart_requested = False
        self.exit_code: int | None = None
        self.can_switch = os.environ.get("HUE_RELAY_APP") == "1"
        self.universe, self.first_address = universe, 1
        self.layout = "rgb"
        self.pairing: dict = {}
        self.t0 = time.monotonic()
        self.plan = _stage_plan()
        self._identify: dict[tuple[int, int], float] = {}
        self._lock = threading.Lock()
        self.bridges: list[dict] = []
        self.amaran = [{"name": "Key Light", "node": 2, "address": 73, "kelvin_min": 2700, "kelvin_max": 6500}]
        self._amaran_identify: dict[int, float] = {}
        for tpl in BRIDGES[:2]:
            self._add(tpl)

    # --- the shape the dashboard server expects ---

    @property
    def cfg(self) -> SimpleNamespace:
        return SimpleNamespace(bridges=[SimpleNamespace(channels=list(b["channels"])) for b in self.bridges],
                               amaran=list(self.amaran))

    @property
    def info(self) -> list[dict]:
        return [{"area_channels": list(b["channels"])} for b in self.bridges]

    def _add(self, tpl: tuple) -> None:
        name, ip, area, count, prefix = tpl
        serial = len(self.bridges)
        bulbs = {}
        for ch in range(count):
            product, model, gamut, min_dim = PRODUCTS[ch % 2]
            bulbs[ch] = {"name": f"{prefix} {ch + 1:02d}", "product": product, "model": model, "gamut": gamut,
                         "min_dim": min_dim, "firmware": "1.122.2", "powerup_preset": "safety",
                         "room_id": "room-stage", "device_id": f"{ip}-dev-{ch}", "light_id": f"{ip}-light-{ch}"}
        self.bridges.append({"name": name, "ip": ip, "area": area, "channels": list(range(count)), "bulbs": bulbs,
                             "zigbee": [25, 15, 20][serial % 3],
                             "others": [{"name": "Foyer Lamp", "product": "Hue white lamp", "room": "Foyer",
                                         "reachable": True}] if ip.endswith(".201") else []})

    # --- actions ---

    def identify(self, i: int, channel: int) -> None:
        with self._lock:
            self._identify[(i, channel)] = time.monotonic() + 3

    def set_address(self, i: int, channel: int, address: int | None) -> None:
        raise ValueError("Not in Demo Mode")

    def set_order(self, i: int, channels: list[int]) -> None:
        self.bridges[i]["channels"] = [int(c) for c in channels]

    def rename(self, i: int, device_id: str, name: str) -> None:
        self._bulb(i, device_id)["name"] = name.strip()[:32] or "Bulb"

    def move_to_room(self, i: int, device_id: str, room_id: str) -> None:
        if room_id not in {r["id"] for r in ROOMS}:
            raise ValueError("no such room")
        self._bulb(i, device_id)["room_id"] = room_id

    def set_powerup(self, i: int, light_ids: list[str], preset: str) -> None:
        if preset not in ("safety", "powerfail", "last_on_state"):
            raise ValueError("unknown power-on setting")
        for b in self.bridges[i]["bulbs"].values():
            if b["light_id"] in light_ids:
                b["powerup_preset"] = preset

    def _bulb(self, i: int, device_id: str) -> dict:
        for b in self.bridges[i]["bulbs"].values():
            if b["device_id"] == device_id:
                return b
        raise ValueError("no such bulb")

    def remove_bridge(self, i: int) -> None:
        del self.bridges[i]

    def discover(self) -> list[dict]:
        time.sleep(0.6)
        have = {b["ip"] for b in self.bridges}
        return [{"ip": ip, "name": name, "model": "BSB002", "paired": ip in have} for name, ip, *_ in BRIDGES]

    def start_pairing(self, ip: str) -> None:
        tpl = next((t for t in BRIDGES if t[1] == ip), None)
        if tpl is None:
            self.pairing = {"status": "error", "ip": ip, "error": "No demo bridge at that address"}
            return
        self.pairing = {"status": "waiting", "ip": ip, "name": tpl[0]}

        def pressed() -> None:  # pretend someone pressed the link button
            if self.pairing.get("ip") == ip and self.pairing.get("status") == "waiting":
                self.pairing = {"status": "paired", "ip": ip, "name": tpl[0],
                                "areas": [{"id": ip, "name": tpl[2], "lights": tpl[3]}]}
        threading.Timer(4, pressed).start()

    def refresh_areas(self) -> None:
        pass

    def add_bridge(self, area_id: str) -> None:
        tpl = next((t for t in BRIDGES if t[1] == area_id), None)
        if tpl is None or any(b["ip"] == tpl[1] for b in self.bridges):
            raise ValueError("bridge already added")
        self._add(tpl)
        self.pairing = {}

    @property
    def footprint(self) -> int:
        return LAYOUTS[self.layout]

    def set_input(self, universe: int, first_address: int, layout: str | None = None) -> None:
        if not 0 <= universe <= 63999 or not 1 <= first_address <= 512:
            raise ValueError("universe 0-63999, address 1-512")
        self.universe, self.first_address = universe, first_address
        if layout in LAYOUTS and layout != self.layout:
            self.layout = layout
            footprint = self.footprint
            self.plan = _stage_plan(footprint)
            for a in self.amaran:  # keep the pretend key light on the plan's Key fixture
                if a["node"] == 2:
                    a["address"] = 1 + 24 * footprint

    def choose_lightkey(self, path: str) -> None:
        pass

    def browse_lightkey(self) -> bool:
        return False

    def amaran_add(self, node: int) -> None:
        fx = next((f for f in AMARAN_APP if f["node"] == node), None)
        if fx is None or any(a["node"] == node for a in self.amaran):
            raise ValueError("already added")
        address = max([self.footprint * sum(len(b["channels"]) for b in self.bridges) + 1] + [a["address"] + 2 for a in self.amaran])
        self.amaran.append({**fx, "address": address, "kelvin_min": 2700, "kelvin_max": 6500})

    def amaran_remove(self, i: int) -> None:
        del self.amaran[i]

    def amaran_patch(self, i: int, address: int) -> None:
        if not 1 <= address <= 511:
            raise ValueError("address 1-511")
        self.amaran[i]["address"] = address

    def amaran_identify(self, i: int) -> None:
        self._amaran_identify[i] = time.monotonic() + 3

    def switch_mode(self, demo: bool) -> None:
        if demo:
            return
        if not self.can_switch:
            raise ValueError("demo was started from Terminal: press Ctrl-C to stop it")
        self.exit_code = NORMAL_EXIT
        threading.Timer(0.3, self.stop.set).start()

    # --- state ---

    def snapshot(self) -> dict:
        now = time.monotonic()
        t = now - self.t0
        k, into = int(t // SCENE_S), t % SCENE_S
        mix = min(1.0, into / FADE_S)
        pos = {f["address"]: f for f in self.plan}
        total = sum(len(b["channels"]) for b in self.bridges)
        bridges, fixture = [], 1
        for i, b in enumerate(self.bridges):
            lights = []
            for ch in b["channels"]:
                address = self.first_address + self.footprint * (fixture - 1)
                f = pos.get(address)
                x = (f["x"] + 210) / 420 if f else (fixture - 1) / max(total - 1, 1)
                y = (f["y"] + 100) / 200 if f else 0.5
                (c1, l1), (c0, l0) = _scene(k, t, fixture - 1, total, x, y), _scene(k - 1, t, fixture - 1, total, x, y)
                level = l0 + (l1 - l0) * mix
                full = [round(a + (z - a) * mix) for a, z in zip(c0, c1)]
                with self._lock:
                    flashing = self._identify.get((i, ch), 0) > now
                if flashing:
                    level = 1.0 if int(now * 4) % 2 else 0.05
                    full = [255, 244, 229]
                brightness = round(level * 100)
                bulb = b["bulbs"][ch]
                room = next((r["name"] for r in ROOMS if r["id"] == bulb["room_id"]), None)
                lights.append({
                    "fixture": fixture, "address": address, "channel": ch,
                    "status": {"on": brightness > 0, "brightness": brightness, "color": full, "source": "dmx"},
                    "names": [bulb["name"]],
                    "bulbs": [{**bulb, "room": room, "reachable": True, "on": True, "brightness": brightness,
                               "mode": "streaming", "color": full,
                               "powerup": {"safety": "Warm white", "powerfail": "Recover after power loss",
                                           "last_on_state": "Last state"}[bulb["powerup_preset"]]}],
                    "reachable": True, "rgb": [round(c * level) for c in full], "identifying": flashing,
                })
                fixture += 1
            presets = {x["powerup_preset"] for x in b["bulbs"].values()}
            bridges.append({
                "index": i, "ip": b["ip"], "fps": 50, "name": b["name"], "model": "BSB002",
                "zigbee_channel": b["zigbee"], "area": {"name": b["area"], "status": "active"}, "error": None,
                "lights": lights, "others": b["others"], "firmware": "1978688000",
                "powerup_mixed": len(presets) > 1, "rooms": ROOMS, "area_channels": list(b["channels"]),
                "order_matches": True,
            })
        project = {"path": "demo", "name": "Demo Show", "universes": [{
            "label": "Hue Bulbs", "index": 1, "protocol": "sACN", "number": self.universe,
            "device": "sACN (E1.31)", "fixtures": self.plan}]}
        flat = [l for b in bridges for l in b["lights"]]
        matched = lightkey.match(project, self.universe, flat, self.footprint)
        for l in flat:
            l["lightkey"] = matched["lights"].get(l["fixture"])
        amaran = []
        for i, a in enumerate(self.amaran):
            (k1, v1), (k0, v0) = KEY_LOOKS[k % 4], KEY_LOOKS[(k - 1) % 4]
            kelvin, level = round((k0 + (k1 - k0) * mix) / 10) * 10, v0 + (v1 - v0) * mix
            if self._amaran_identify.get(i, 0) > now:
                kelvin, level = 5600, (1.0 if int(now * 4) % 2 == 0 else 0.03)
            dim = round(level * 255)
            cct = round((kelvin - a["kelvin_min"]) * 255 / (a["kelvin_max"] - a["kelvin_min"]))
            look = {"on": dim > 0, "intensity": round(dim * 1000 / 255), "kelvin": kelvin}
            amaran.append({"index": i, **a, "dmx": [dim, cct], "state": "connected", "error": None, "rssi": -52,
                           "reply_ms": 88, "reachable": True, "identifying": self._amaran_identify.get(i, 0) > now,
                           "sent": look, "reported": {**look, "mode": "cct", "gm": 0}, "lightkey": None})
        from .dashboard import claim_amaran
        unmatched = []
        for f in claim_amaran(amaran, matched["unmatched"]):  # the show plays on fixtures without a bulb too
            x, y = (f["x"] + 210) / 420, (f["y"] + 100) / 200
            n = (f["address"] - 1) // self.footprint
            (c1, l1), (c0, l0) = _scene(k, t, n, total, x, y), _scene(k - 1, t, n, total, x, y)
            level = l0 + (l1 - l0) * mix
            unmatched.append({**f, "rgb": [round((a + (z - a) * mix) * level) for a, z in zip(c0, c1)]})
        return {
            "demo": True, "can_switch": self.can_switch,
            "lightkey": {"name": "Demo Show", "path": "demo", "universe": matched["universe"],
                         "unmatched": unmatched, "issues": matched["issues"]},
            "lightkey_error": None, "lightkey_choice": "",
            "lightkey_candidates": [{"path": "demo", "name": "Demo Show", "folder": "Demo"}],
            "input": {"sacn": True, "artnet": False, "universe": self.universe, "first_address": self.first_address,
                      "footprint": self.footprint, "layout": self.layout, "senders": [{"source": "10.0.0.113", "name": "OLA Server", "following": True}],
                      "dmx_age": 0.0, "universes": {str(self.universe): 44}},
            "lights": total, "channels_needed": self.footprint * total,
            "pairing": dict(self.pairing), "bridges": bridges,
            "amaran": amaran, "amaran_keys": "amaran app",
            "amaran_available": [f for f in AMARAN_APP if not any(a["node"] == f["node"] for a in self.amaran)],
        }

    def status_line(self) -> dict:
        total = sum(len(b["channels"]) for b in self.bridges)
        return {"fps": 50 if self.bridges else 0, "dmx_age": 0.0, "universes": [self.universe],
                "universe": self.universe, "lights": total, "bridge": ", ".join(b["ip"] for b in self.bridges),
                "bridges": [{"ip": b["ip"], "fps": 50} for b in self.bridges], "demo": True}
