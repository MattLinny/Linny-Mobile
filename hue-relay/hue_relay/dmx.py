"""Art-Net and sACN (E1.31) receivers feeding a shared per-universe DMX store."""

from __future__ import annotations

import socket
import struct
import threading
import time

ARTNET_PORT = 6454
SACN_PORT = 5568


def parse_artnet(packet: bytes) -> tuple[int, bytes] | None:
    """Return (universe, dmx data) for an ArtDmx packet, else None."""
    if len(packet) < 18 or packet[:8] != b"Art-Net\x00":
        return None
    if int.from_bytes(packet[8:10], "little") != 0x5000:
        return None
    universe = packet[14] | (packet[15] << 8)  # SubUni + Net
    length = int.from_bytes(packet[16:18], "big")
    return universe, packet[18:18 + length]


def sacn_source(packet: bytes) -> tuple[str, int]:
    """Source name and priority of an E1.31 data packet (call after parse_sacn accepted it)."""
    return packet[44:108].split(b"\0")[0].decode("utf-8", "replace"), packet[108]


def parse_sacn(packet: bytes) -> tuple[int, bytes] | None:
    """Return (universe, dmx data) for an E1.31 data packet, else None."""
    if len(packet) < 126 or packet[4:16] != b"ASC-E1.17\x00\x00\x00":
        return None
    if int.from_bytes(packet[18:22], "big") != 4 or int.from_bytes(packet[40:44], "big") != 2:
        return None
    if packet[125] != 0:  # DMX start code; ignore RDM/alternate start codes
        return None
    universe = int.from_bytes(packet[113:115], "big")
    count = int.from_bytes(packet[123:125], "big")  # includes the start code
    return universe, packet[126:125 + count]


def build_artnet(universe: int, data: bytes, sequence: int = 0) -> bytes:
    """Build an ArtDmx packet (used by tests and the self-test command)."""
    return (b"Art-Net\x00" + (0x5000).to_bytes(2, "little") + b"\x00\x0e"
            + bytes([sequence & 0xFF, 0, universe & 0xFF, (universe >> 8) & 0x7F])
            + len(data).to_bytes(2, "big") + data)


SOURCE_TIMEOUT_S = 2.5  # a sender silent this long is gone; another one may take over its universe


class DmxStore:
    """Latest DMX frame per universe, written by receiver threads and read by the streamer.

    When two machines send the same universe (say two Lightkeys open), mixing their packets makes the bulbs
    flicker between two shows. So each universe follows one sender: the highest sACN priority, else whoever was
    first, until it goes quiet. The others are only recorded, for the dashboard's warning.
    """

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._universes: dict[int, bytes] = {}
        self.last_rx: float | None = None  # monotonic time of the last packet
        self.packets: dict[int, int] = {}  # packets used per universe, for the dashboard's rate
        self._sources: dict[int, dict[str, dict]] = {}  # universe -> source -> {name, priority, seen}
        self._owner: dict[int, str] = {}

    def update(self, universe: int, data: bytes, source: str | None = None, name: str = "",
               priority: int = 100) -> None:
        now = time.monotonic()
        with self._lock:
            if source is not None:
                srcs = self._sources.setdefault(universe, {})
                srcs[source] = {"name": name, "priority": priority, "seen": now}
                owner = self._owner.get(universe)
                cur = srcs.get(owner) if owner else None
                if cur is None or now - cur["seen"] > SOURCE_TIMEOUT_S or priority > cur["priority"]:
                    self._owner[universe] = owner = source
                if source != owner:
                    return
            self._universes[universe] = bytes(data).ljust(512, b"\x00")
            self.packets[universe] = self.packets.get(universe, 0) + 1
            self.last_rx = now

    def senders(self, universe: int) -> list[dict]:
        """Machines sending this universe lately, the one being followed first."""
        now = time.monotonic()
        with self._lock:
            owner = self._owner.get(universe)
            out = [{"source": k, "name": v["name"], "following": k == owner}
                   for k, v in self._sources.get(universe, {}).items() if now - v["seen"] <= SOURCE_TIMEOUT_S]
        return sorted(out, key=lambda x: not x["following"])

    def get(self, universe: int) -> bytes | None:
        with self._lock:
            return self._universes.get(universe)

    def universes_seen(self) -> list[int]:
        with self._lock:
            return sorted(self._universes)


def _udp_socket(bind: str, port: int) -> socket.socket:
    sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    if hasattr(socket, "SO_REUSEPORT"):  # lets us coexist with Lightkey if it also binds this port
        sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEPORT, 1)
    sock.bind((bind, port))
    return sock


class _Receiver(threading.Thread):
    def __init__(self, store: DmxStore, sock: socket.socket, parse, source=None) -> None:
        super().__init__(daemon=True)
        self._store, self._sock, self._parse = store, sock, parse
        self._source = source  # packet -> (name, priority), to tell senders apart
        self._halt = threading.Event()

    def run(self) -> None:
        self._sock.settimeout(0.25)
        while not self._halt.is_set():
            try:
                packet, addr = self._sock.recvfrom(1500)
            except socket.timeout:
                continue
            except OSError:
                return
            if (parsed := self._parse(packet)) is not None:
                name, priority = self._source(packet) if self._source else ("", 100)
                self._store.update(*parsed, source=addr[0], name=name, priority=priority)

    def stop(self) -> None:
        self._halt.set()
        self.join(timeout=1)
        self._sock.close()


def start_artnet(store: DmxStore, bind: str = "0.0.0.0", port: int = ARTNET_PORT) -> _Receiver:
    rx = _Receiver(store, _udp_socket(bind, port), parse_artnet)
    rx.start()
    return rx


def start_sacn(store: DmxStore, universes: list[int], bind: str = "0.0.0.0",
               port: int = SACN_PORT) -> _Receiver:
    sock = _udp_socket(bind, port)
    for universe in universes:  # multicast group 239.255.<hi>.<lo>
        group = socket.inet_aton(f"239.255.{universe >> 8}.{universe & 0xFF}")
        try:
            sock.setsockopt(socket.IPPROTO_IP, socket.IP_ADD_MEMBERSHIP, group + struct.pack("!I", 0))
        except OSError:
            pass  # unicast sACN still works if multicast isn't available
    rx = _Receiver(store, sock, parse_sacn, sacn_source)
    rx.start()
    return rx
