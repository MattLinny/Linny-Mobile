"""The slice of the Hue bridge REST API (v2) needed for pairing and starting/stopping streaming."""

from __future__ import annotations

import json
import ssl
import time
import urllib.error
import urllib.request
from dataclasses import dataclass


class HueError(Exception):
    pass


@dataclass
class Area:
    id: str
    name: str
    status: str
    channels: list[tuple[int, str]]  # (channel_id, description of the bulb)


def discover_bridges() -> list[str]:
    """Bridge IPs known to Philips' discovery service (needs internet)."""
    with urllib.request.urlopen("https://discovery.meethue.com", timeout=10) as resp:
        return [b["internalipaddress"] for b in json.load(resp)]


class HueBridge:
    def __init__(self, ip: str, app_key: str = "", client_key: str = "", port: int = 443) -> None:
        self.ip, self.app_key, self.client_key, self.port = ip, app_key, client_key, port
        # The bridge presents a certificate from Signify's private CA; we're talking to a LAN IP.
        self._ssl = ssl.create_default_context()
        self._ssl.check_hostname = False
        self._ssl.verify_mode = ssl.CERT_NONE

    def _request(self, method: str, path: str, body: dict | None = None):
        headers = {"Content-Type": "application/json"}
        if self.app_key:
            headers["hue-application-key"] = self.app_key
        req = urllib.request.Request(
            f"https://{self.ip}:{self.port}{path}", method=method, headers=headers,
            data=None if body is None else json.dumps(body).encode())
        try:
            with urllib.request.urlopen(req, context=self._ssl, timeout=10) as resp:
                return json.load(resp)
        except urllib.error.HTTPError as exc:
            raise HueError(f"{method} {path}: HTTP {exc.code} {exc.read()[:200]!r}") from None
        except (urllib.error.URLError, TimeoutError) as exc:
            raise HueError(f"cannot reach bridge at {self.ip}: {exc}") from None

    def pair(self, device_type: str = "hue-relay#lightkey", wait_s: float = 30.0) -> None:
        """Register with the bridge; the link button must be pressed first. Stores the keys."""
        deadline = time.monotonic() + wait_s
        while True:
            reply = self._request("POST", "/api", {"devicetype": device_type, "generate_clientkey": True})
            item = reply[0] if reply else {}
            if "success" in item:
                self.app_key = item["success"]["username"]
                self.client_key = item["success"]["clientkey"]
                return
            err = item.get("error", {})
            if err.get("type") != 101:  # 101 = link button not pressed
                raise HueError(f"pairing failed: {err.get('description', item)}")
            if time.monotonic() > deadline:
                raise HueError("link button was not pressed in time")
            time.sleep(1)

    def entertainment_areas(self) -> list[Area]:
        configs = self._request("GET", "/clip/v2/resource/entertainment_configuration")["data"]
        names = self._service_names()
        areas = []
        for cfg in configs:
            channels = []
            for ch in sorted(cfg.get("channels", []), key=lambda c: c["channel_id"]):
                members = [names.get(m["service"]["rid"], "?") for m in ch.get("members", [])]
                channels.append((ch["channel_id"], ", ".join(members)))
            areas.append(Area(cfg["id"], cfg.get("metadata", {}).get("name", "?"),
                              cfg.get("status", "?"), channels))
        return areas

    def _service_names(self) -> dict[str, str]:
        """Map entertainment-service id -> the bulb's name."""
        try:
            devices = {d["id"]: d.get("metadata", {}).get("name", "?")
                       for d in self._request("GET", "/clip/v2/resource/device")["data"]}
            services = self._request("GET", "/clip/v2/resource/entertainment")["data"]
        except (HueError, KeyError):
            return {}
        return {s["id"]: devices.get(s.get("owner", {}).get("rid"), "?") for s in services}

    def set_streaming(self, area_id: str, active: bool) -> None:
        self._request("PUT", f"/clip/v2/resource/entertainment_configuration/{area_id}",
                      {"action": "start" if active else "stop"})
