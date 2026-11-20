"""amaran lights over Bluetooth Mesh: a 2-channel Lightkey fixture (dimmer, colour temperature) per light.

The amaran Desktop app provisions the lights; this module reads the mesh keys from its database when it
connects (they are never copied into hue-relay.toml or logged), connects to one light's GATT Mesh Proxy and
sends the Telink 0x26 commands the amaran apps use. Protocol reference: github.com/wesbos/amaran-BLE-control.

Only one app can hold a light's proxy connection, so the amaran Desktop app must be quit while this runs.
Bluetooth is only touched when an amaran light is configured: macOS ends a process that uses Bluetooth
without permission, and the Hue streaming must never depend on it.
"""

from __future__ import annotations

import asyncio
import glob
import json
import logging
import os
import random
import subprocess
import threading
import time
from dataclasses import asdict, dataclass
from pathlib import Path

from cryptography.hazmat.primitives import cmac
from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes
from cryptography.hazmat.primitives.ciphers.aead import AESCCM

log = logging.getLogger("hue_relay")

PROXY_SERVICE = "00001828-0000-1000-8000-00805f9b34fb"
DATA_IN = "00002add-0000-1000-8000-00805f9b34fb"
DATA_OUT = "00002ade-0000-1000-8000-00805f9b34fb"
PROVISIONER = 0x0001     # the amaran apps' address; status replies go here
SRC = 0x7FF0             # the first Mac's sender address; every other Mac picks its own (see _Seq)
GROUP_ALL = 0xC000
TTL = 10
TELINK_OP = 0x26
DB_GLOB = "~/Library/Application Support/amaran Desktop/*/amaran.db"
STATE_DIR = Path("~/Library/Application Support/Hue Relay").expanduser()
SEQ_PATH = STATE_DIR / "amaran-seq.json"    # this Mac's sender address and sequence number
KEYS_PATH = STATE_DIR / "amaran-mesh.json"  # private copy of the mesh keys, for Macs without the amaran app
SEND_INTERVAL_S = 0.066  # at most ~15 updates a second; the newest value always wins
SETTLE_S = 0.4           # resend the final value once a fade stops (commands aren't acknowledged)
STATUS_EVERY_S = 5.0
IDENTIFY_S = 3.0


# ── crypto (Bluetooth Mesh spec 3.8) ─────────────────────────────────────────

def _cmac(key: bytes, msg: bytes) -> bytes:
    c = cmac.CMAC(algorithms.AES(key))
    c.update(msg)
    return c.finalize()


def _ecb(key: bytes, block: bytes) -> bytes:
    e = Cipher(algorithms.AES(key), modes.ECB()).encryptor()
    return e.update(block) + e.finalize()


def s1(m: bytes) -> bytes:
    return _cmac(bytes(16), m)


def k2(net_key: bytes) -> tuple[int, bytes, bytes]:
    t = _cmac(s1(b"smk2"), net_key)
    t1 = _cmac(t, b"\x00\x01")
    t2 = _cmac(t, t1 + b"\x00\x02")
    t3 = _cmac(t, t2 + b"\x00\x03")
    return t1[15] & 0x7F, t2, t3


def k3(net_key: bytes) -> bytes:
    return _cmac(_cmac(s1(b"smk3"), net_key), b"id64\x01")[8:]


def k4(app_key: bytes) -> int:
    return _cmac(_cmac(s1(b"smk4"), app_key), b"id6\x01")[15] & 0x3F


def _be(v: int, n: int) -> bytes:
    return v.to_bytes(n, "big")


# ── Telink 0x26 payloads (10 bytes: p[0] checksum, p[9] command type) ────────

def _fin(p: bytearray) -> bytes:
    p[0] = sum(p[1:10]) & 0xFF
    return bytes(p)


def t_status() -> bytes:
    p = bytearray(10)
    p[9] = 0x0E
    return _fin(p)


def t_onoff(on: bool) -> bytes:
    p = bytearray(10)
    p[8], p[9] = (1 if on else 0), 0x8C
    return _fin(p)


def t_cct(kelvin: int, intensity: int, gm: int = 0) -> bytes:
    """Colour temperature (K) and intensity 0-1000 in one command."""
    v = max(0, min(1000, round(intensity)))
    tc = max(80, min(2000, (int(kelvin) + 5) // 10))
    g = max(0, min(20, round(gm) + 10))
    low = (v & 3) << 62
    high = 0x8200 | ((v >> 2) & 0xFF)
    if tc < 1001:
        low |= tc << 52
        high |= (tc >> 12) & 0xFF
    else:
        low |= ((tc + 0x18) & 0x3FF) << 52
        low |= 0x0000040000000000
    low |= (g & 0x7F) << 45
    return _fin(bytearray(low.to_bytes(8, "little") + bytes([high & 0xFF, (high >> 8) & 0xFF])))


def t_decode(p: bytes) -> dict | None:
    if len(p) < 10 or p[0] != (sum(p[1:10]) & 0xFF):
        return None
    cmd = p[9] & 0x7F
    low = int.from_bytes(p[:8], "little")
    high = p[8] | (p[9] << 8)
    on = bool((low >> 8) & 1)
    if cmd == 0x02:
        raw = (low >> 52) & 0x3FF
        tc = raw + 1000 if (low >> 42) & 1 else raw
        return {"on": on, "mode": "cct", "intensity": ((high << 2) | ((low >> 62) & 3)) & 0x3FF,
                "kelvin": tc * 10, "gm": ((low >> 45) & 0x7F) - 10}
    if cmd == 0x01:
        return {"on": on, "mode": "hsi", "intensity": min(1000, (p[8] << 2) | ((p[7] >> 6) & 3)),
                "hue": ((p[7] & 0x3F) << 3) | ((p[6] >> 5) & 7), "sat": ((p[6] & 0x1F) << 2) | ((p[5] >> 6) & 3)}
    return None


# ── the amaran Desktop app's database (read-only) ────────────────────────────

def _db_path() -> str | None:
    found = sorted(glob.glob(str(Path(DB_GLOB).expanduser())))
    return found[0] if found else None


def _read_db() -> dict | None:
    """Keys and lights from the amaran app on this Mac, or None if it isn't set up here."""
    import sqlite3
    path = _db_path()
    if not path:
        return None
    con = sqlite3.connect(f"file:{path}?mode=ro", uri=True)
    try:
        row = con.execute("select net_key, app_key from mesh limit 1").fetchone()
        fixtures = [{"name": n, "node": a} for n, a in con.execute(
            "select name, node_address from fixtures where state is null or state >= 0 order by node_address")]
    finally:
        con.close()
    return {"net_key": row[0], "app_key": row[1], "fixtures": fixtures} if row else None


def _read_copy() -> dict | None:
    try:
        d = json.loads(KEYS_PATH.read_text())
        return d if d.get("net_key") and d.get("app_key") else None
    except (OSError, ValueError, AttributeError):
        return None


def _save_copy(mesh: dict) -> None:
    """Keep the keys in Hue Relay's own settings (owner-only), so this file can be copied to another Mac."""
    if _read_copy() == mesh:
        return
    KEYS_PATH.parent.mkdir(parents=True, exist_ok=True)
    fd = os.open(KEYS_PATH, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w") as f:
        json.dump(mesh, f)
    os.chmod(KEYS_PATH, 0o600)


def mesh_source() -> str | None:
    if _db_path():
        return "amaran app"
    return "saved copy" if _read_copy() else None


def amaran_fixtures() -> list[dict]:
    """Lights from the amaran app (or the saved copy): name and mesh node address only, no keys."""
    mesh = _read_db() or _read_copy()
    return list(mesh.get("fixtures", [])) if mesh else []


def _mesh_keys() -> tuple[bytes, bytes]:
    mesh = _read_db()
    if mesh:
        _save_copy(mesh)
    else:
        mesh = _read_copy()
    if not mesh:
        raise RuntimeError("No amaran keys on this Mac: add the light in the amaran app, or copy amaran-mesh.json here")
    return bytes.fromhex(mesh["net_key"]), bytes.fromhex(mesh["app_key"])


def amaran_app_running() -> bool:
    try:
        return subprocess.run(["pgrep", "-x", "amaran Desktop"], capture_output=True).returncode == 0
    except OSError:
        return False


# ── DMX → light ──────────────────────────────────────────────────────────────

@dataclass(frozen=True)
class Look:
    on: bool
    intensity: int   # 0-1000
    kelvin: int


def dmx_look(dimmer: int, cct: int, kelvin_min: int, kelvin_max: int) -> Look:
    """Channel 1 dimmer (0 = off), channel 2 colour temperature from warmest (0) to coolest (255)."""
    kelvin = kelvin_min + (kelvin_max - kelvin_min) * cct / 255
    return Look(dimmer > 0, round(dimmer * 1000 / 255), int(round(kelvin / 10) * 10))


# ── mesh proxy session ───────────────────────────────────────────────────────

class _Seq:
    """Sequence numbers must only go up (lights drop replays), so blocks are reserved on disk."""

    def __init__(self, path: Path = SEQ_PATH):
        self.path = path
        try:
            saved = json.loads(path.read_text())
            self.next, self.src = int(saved["seq"]), int(saved.get("src", SRC))
        except (OSError, ValueError, KeyError, TypeError):
            # A new Mac: its own sender address, so the light never mistakes its numbers for another Mac's.
            self.next, self.src = 0x100, random.randrange(0x7000, 0x7FF0)
        self.limit = self.next

    def take(self) -> int:
        if self.next >= self.limit:
            self.limit = self.next + 256
            self.path.parent.mkdir(parents=True, exist_ok=True)
            self.path.write_text(json.dumps({"src": self.src, "seq": self.limit}))
        self.next += 1
        return self.next - 1


class Mesh:
    def __init__(self, net_key: bytes, app_key: bytes, seq: _Seq):
        self.nid, self.enc, self.priv = k2(net_key)
        self.netid = k3(net_key)
        self.app, self.aid = app_key, k4(app_key)
        self.iv = 0
        self.seq = seq
        self.src = seq.src
        self.client = None
        self._sar = b""
        self.on_status = None  # callback(src, decoded)

    def _network(self, ctl: int, ttl: int, dst: int, transport: bytes, proxy: bool) -> bytes:
        seq = self.seq.take()
        if proxy:
            nonce = b"\x03\x00" + _be(seq, 3) + _be(self.src, 2) + b"\x00\x00" + _be(self.iv, 4)
        else:
            nonce = b"\x00" + bytes([(ctl << 7) | ttl]) + _be(seq, 3) + _be(self.src, 2) + b"\x00\x00" + _be(self.iv, 4)
        enc = AESCCM(self.enc, tag_length=8 if ctl else 4).encrypt(nonce, _be(dst, 2) + transport, None)
        pecb = _ecb(self.priv, bytes(5) + _be(self.iv, 4) + enc[:7])
        hdr = bytes([(ctl << 7) | ttl]) + _be(seq, 3) + _be(self.src, 2)
        return bytes([((self.iv & 1) << 7) | self.nid]) + bytes(a ^ b for a, b in zip(hdr, pecb)) + enc

    def access_pdu(self, dst: int, params: bytes) -> bytes:
        seq = self.seq.next  # the network layer takes this same number
        nonce = b"\x01\x00" + _be(seq, 3) + _be(self.src, 2) + _be(dst, 2) + _be(self.iv, 4)
        upper = AESCCM(self.app, tag_length=4).encrypt(nonce, bytes([TELINK_OP]) + params, None)
        return b"\x00" + self._network(0, TTL, dst, bytes([0x40 | self.aid]) + upper, proxy=False)

    def config_pdu(self, opcode: int, params: bytes) -> bytes:
        return b"\x02" + self._network(1, 0, 0x0000, bytes([opcode & 0x7F]) + params, proxy=True)

    def notify(self, data: bytes) -> str | None:
        """Handle one proxy notification; returns 'beacon' / 'filter' for the handshake."""
        sar, typ = data[0] >> 6, data[0] & 0x3F
        if sar in (1, 2):
            self._sar = data[1:] if sar == 1 else self._sar + data[1:]
            return None
        body = self._sar + data[1:] if sar == 3 else data[1:]
        self._sar = b""
        if typ == 0x01 and len(body) >= 14 and body[0] == 0x01 and body[2:10] == self.netid:
            self.iv = int.from_bytes(body[10:14], "big")
            return "beacon"
        if typ == 0x02:
            return "filter"
        if typ == 0x00:
            self._network_in(body)
        return None

    def _network_in(self, pdu: bytes) -> None:
        if len(pdu) < 14 or (pdu[0] & 0x7F) != self.nid:
            return
        enc = pdu[7:]
        pecb = _ecb(self.priv, bytes(5) + _be(self.iv, 4) + enc[:7])
        hdr = bytes(a ^ b for a, b in zip(pdu[1:7], pecb))
        ctl = hdr[0] >> 7
        nonce = b"\x00" + hdr + b"\x00\x00" + _be(self.iv, 4)
        try:
            plain = AESCCM(self.enc, tag_length=8 if ctl else 4).decrypt(nonce, enc, None)
        except Exception:  # noqa: BLE001 - another network or a corrupted packet
            return
        dst, transport = plain[:2], plain[2:]
        if ctl or not transport or transport[0] & 0x80 or not transport[0] & 0x40:
            return  # control, segmented, or device-key traffic
        anonce = b"\x01\x00" + hdr[1:6] + dst + _be(self.iv, 4)
        try:
            access = AESCCM(self.app, tag_length=4).decrypt(anonce, transport[1:], None)
        except Exception:  # noqa: BLE001
            return
        if access[:1] == bytes([TELINK_OP]) and len(access) >= 11 and self.on_status:
            self.on_status(int.from_bytes(hdr[4:6], "big"), t_decode(access[1:11]))


# ── one configured light ─────────────────────────────────────────────────────

class AmaranOutput:
    """Follows the light's two DMX channels and keeps a Bluetooth connection to the mesh open.

    `look()` is called from the relay (it returns what Lightkey asks for now, or None to hold).
    """

    def __init__(self, name: str, node: int, look, seq_path: Path = SEQ_PATH, kelvin_range=(2700, 6500)):
        self.name, self.node, self.look = name, node, look
        self.kelvin_range = kelvin_range
        self.seq_path = seq_path
        self.state = "starting"        # starting, amaran_app, searching, connecting, connected, error
        self.error: str | None = None
        self.rssi: int | None = None
        self.sent: Look | None = None  # last look sent
        self.reported: dict | None = None
        self.reply_ms: int | None = None
        self.last_reply: float | None = None
        self.sends = 0
        self._identify_until = 0.0
        self._status_sent: float | None = None

    @property
    def identifying(self) -> bool:
        return time.monotonic() < self._identify_until

    def identify(self) -> None:
        self._identify_until = time.monotonic() + IDENTIFY_S

    def snapshot(self) -> dict:
        reachable = self.state == "connected" and self.last_reply is not None and \
            time.monotonic() - self.last_reply < 3 * STATUS_EVERY_S + 2
        return {"state": self.state, "error": self.error, "rssi": self.rssi, "reply_ms": self.reply_ms,
                "reachable": reachable, "identifying": self.identifying,
                "sent": None if self.sent is None else asdict(self.sent), "reported": self.reported}

    # --- thread ---

    def run(self, stop: threading.Event) -> None:
        asyncio.run(self._main(stop))

    async def _main(self, stop: threading.Event) -> None:
        delay = 2.0
        while not stop.is_set():
            try:
                if amaran_app_running():
                    self.state, self.error = "amaran_app", "Quit the amaran app so Hue Relay can connect"
                else:
                    await self._session(stop)
                    delay = 2.0
            except Exception as exc:  # noqa: BLE001 - keep trying; shown on the dashboard
                self.state, self.error = "error", str(exc) or type(exc).__name__
                log.warning("amaran %s: %s", self.name, self.error)
                delay = min(delay * 2, 30.0)
            end = time.monotonic() + delay
            while time.monotonic() < end and not stop.is_set():
                await asyncio.sleep(0.2)

    async def _session(self, stop: threading.Event) -> None:
        from bleak import BleakClient, BleakScanner

        net_key, app_key = _mesh_keys()
        mesh = Mesh(net_key, app_key, _Seq(self.seq_path))
        events: dict[str, asyncio.Event] = {"beacon": asyncio.Event(), "filter": asyncio.Event()}
        loop = asyncio.get_running_loop()

        def on_status(src: int, st: dict | None) -> None:
            if src == self.node and st:
                now = time.monotonic()
                self.reported, self.last_reply = st, now
                if self._status_sent is not None:
                    self.reply_ms, self._status_sent = round((now - self._status_sent) * 1000), None
        mesh.on_status = on_status

        def on_notify(_char, data: bytearray) -> None:
            kind = mesh.notify(bytes(data))
            if kind:
                loop.call_soon_threadsafe(events[kind].set)

        self.state, self.error = "searching", None
        found: dict = {}

        def seen(dev, adv) -> None:
            sd = adv.service_data.get(PROXY_SERVICE)
            if sd and sd[0] == 0x00 and sd[1:9] == mesh.netid:
                found.setdefault("dev", (dev, adv.rssi))
        async with BleakScanner(seen, service_uuids=[PROXY_SERVICE]):
            t0 = time.monotonic()
            while "dev" not in found and time.monotonic() - t0 < 15 and not stop.is_set():
                await asyncio.sleep(0.2)
        if "dev" not in found:
            raise RuntimeError("Light not found. Is it on and in range?")
        dev, self.rssi = found["dev"]

        self.state = "connecting"
        disconnected = asyncio.Event()
        client = BleakClient(dev, disconnected_callback=lambda _c: loop.call_soon_threadsafe(disconnected.set))
        await client.connect(timeout=20)
        try:
            await client.start_notify(DATA_OUT, on_notify)
            try:
                await asyncio.wait_for(events["beacon"].wait(), 3)
            except asyncio.TimeoutError:
                pass
            await asyncio.sleep(0.5)
            write = lambda pdu: client.write_gatt_char(DATA_IN, pdu, response=False)  # noqa: E731
            await write(mesh.config_pdu(0x00, b"\x00"))  # proxy filter: accept list
            try:
                await asyncio.wait_for(events["filter"].wait(), 2)
            except asyncio.TimeoutError:
                pass
            await write(mesh.config_pdu(0x01, b"".join(_be(a, 2) for a in (mesh.src, PROVISIONER, 0xFFFF, GROUP_ALL))))
            await asyncio.sleep(0.3)
            self.state, self.error = "connected", None
            log.info("amaran %s connected", self.name)
            await self._drive(mesh, write, stop, disconnected)
        finally:
            if client.is_connected:
                await client.disconnect()
        if not stop.is_set():
            raise RuntimeError("Connection lost")

    async def _drive(self, mesh: Mesh, write, stop: threading.Event, disconnected: asyncio.Event) -> None:
        async def send(payload: bytes) -> None:
            await write(mesh.access_pdu(self.node, payload))
            self.sends += 1

        last_send = last_change = 0.0
        settled, next_status = True, time.monotonic()
        self.sent = None
        while not stop.is_set() and not disconnected.is_set():
            now = time.monotonic()
            want = self._target(now)
            if want is not None and want != self.sent and now - last_send >= SEND_INTERVAL_S:
                if self.sent is None or want.on != self.sent.on:
                    await send(t_onoff(want.on))
                if want.on:
                    await send(t_cct(want.kelvin, want.intensity))
                self.sent, last_send, last_change, settled = want, now, now, False
            elif not settled and now - last_change >= SETTLE_S and self.sent is not None:
                await send(t_onoff(self.sent.on))        # repeat the final look: nothing is acknowledged
                if self.sent.on:
                    await send(t_cct(self.sent.kelvin, self.sent.intensity))
                settled = True
            if now >= next_status:
                self._status_sent = now
                await send(t_status())
                next_status = now + STATUS_EVERY_S
            await asyncio.sleep(0.02)

    def _target(self, now: float) -> Look | None:
        if now < self._identify_until:  # flash: full and dim, twice a second, at a neutral colour
            return Look(True, 1000 if int(now * 4) % 2 == 0 else 30, 5600)
        want = self.look()
        if want is not None:
            self._held = want
        return want if want is not None else getattr(self, "_held", None)  # after a flash, back to the held look
