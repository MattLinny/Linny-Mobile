"""The slice of the Hue bridge REST API (v2) needed for pairing and starting/stopping streaming."""

from __future__ import annotations

import http.client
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


def bridge_identity(ip: str) -> dict:
    """Name, model and id a bridge reports without pairing."""
    try:
        conf = HueBridge(ip)._request("GET", "/api/0/config", timeout=3)
        return {"ip": ip, "name": conf.get("name"), "model": conf.get("modelid"),
                "bridge_id": str(conf.get("bridgeid") or "").lower()}
    except (HueError, AttributeError):
        return {"ip": ip, "name": None, "model": None, "bridge_id": ""}


def find_bridge(bridge_id: str, cloud: bool = True) -> str | None:
    """Where a known bridge is now (its router may have given it a new address)."""
    for ip in discover_bridges(cloud=cloud):
        if bridge_identity(ip)["bridge_id"] == bridge_id.lower():
            return ip
    return None


def discover_bridges(timeout: float = 2.0, cloud: bool = True) -> list[str]:
    """Bridge IPs on this network: mDNS first (no internet needed), then Philips' discovery service."""
    found = _mdns_bridges(timeout)
    if not cloud:
        return found
    try:
        import certifi
        ctx = ssl.create_default_context(cafile=certifi.where())
        with urllib.request.urlopen("https://discovery.meethue.com", timeout=5, context=ctx) as resp:
            found += [b["internalipaddress"] for b in json.load(resp)]
    except (OSError, ValueError, KeyError, ImportError):
        pass
    return list(dict.fromkeys(found))


def _mdns_bridges(timeout: float) -> list[str]:
    """Ask for _hue._tcp.local over multicast DNS and collect the A records in the answers."""
    import socket
    import struct
    name = b"".join(bytes([len(p)]) + p for p in (b"_hue", b"_tcp", b"local")) + b"\0"
    query = struct.pack(">HHHHHH", 0, 0, 1, 0, 0, 0) + name + struct.pack(">HH", 12, 1)  # PTR, IN
    sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    sock.setsockopt(socket.IPPROTO_IP, socket.IP_MULTICAST_TTL, 255)
    sock.settimeout(0.3)
    ips: list[str] = []
    try:
        sock.sendto(query, ("224.0.0.251", 5353))
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            try:
                data, addr = sock.recvfrom(9000)
            except socket.timeout:
                continue
            if b"_hue" in data and addr[0] not in ips:
                ips.append(addr[0])  # the bridge answers from its own address
    except OSError:
        pass
    finally:
        sock.close()
    return ips


class HueBridge:
    def __init__(self, ip: str, app_key: str = "", client_key: str = "", port: int = 443) -> None:
        self.ip, self.app_key, self.client_key, self.port = ip, app_key, client_key, port
        # The bridge presents a certificate from Signify's private CA; we're talking to a LAN IP.
        self._ssl = ssl.create_default_context()
        self._ssl.check_hostname = False
        self._ssl.verify_mode = ssl.CERT_NONE

    def _request(self, method: str, path: str, body: dict | None = None, timeout: float = 10):
        headers = {"Content-Type": "application/json"}
        if self.app_key:
            headers["hue-application-key"] = self.app_key
        req = urllib.request.Request(
            f"https://{self.ip}:{self.port}{path}", method=method, headers=headers,
            data=None if body is None else json.dumps(body).encode())
        try:
            with urllib.request.urlopen(req, context=self._ssl, timeout=timeout) as resp:
                return json.load(resp)
        except urllib.error.HTTPError as exc:
            shown = path.replace(self.app_key, "…") if self.app_key else path  # errors reach the log and dashboard
            raise HueError(f"{method} {shown}: HTTP {exc.code}") from None
        except OSError as exc:  # includes URLError and timeouts
            raise HueError(f"cannot reach bridge at {self.ip}: {exc}") from None
        except (http.client.HTTPException, ValueError) as exc:  # cut off mid-reply, or not JSON
            raise HueError(f"unexpected reply from bridge at {self.ip} ({type(exc).__name__})") from None

    def pair(self, device_type: str = "hue-relay#lightkey", wait_s: float = 30.0, cancelled=lambda: False) -> None:
        """Register with the bridge; the link button must be pressed first. Stores the keys."""
        deadline = time.monotonic() + wait_s
        while True:
            reply = self._request("POST", "/api", {"devicetype": device_type, "generateclientkey": True})
            item = reply[0] if reply else {}
            if "success" in item:
                self.app_key = item["success"]["username"]
                self.client_key = item["success"]["clientkey"]
                return
            err = item.get("error", {})
            if err.get("type") != 101:  # 101 = link button not pressed
                raise HueError(f"pairing failed: {err.get('description', item)}")
            if time.monotonic() > deadline:
                raise HueError("Link button wasn't pressed in time")
            if cancelled():
                raise HueError("cancelled")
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

    def area_active(self, area_id: str, timeout: float = 4) -> bool:
        """Whether the bridge itself says it is streaming this area."""
        try:
            data = self._request("GET", f"/clip/v2/resource/entertainment_configuration/{area_id}", timeout=timeout)
            return data["data"][0]["status"] == "active"
        except (KeyError, IndexError, TypeError):
            raise HueError(f"unexpected reply from bridge at {self.ip} (area status)") from None

    def set_streaming(self, area_id: str, active: bool, timeout: float = 10) -> None:
        self._request("PUT", f"/clip/v2/resource/entertainment_configuration/{area_id}",
                      {"action": "start" if active else "stop"}, timeout)
