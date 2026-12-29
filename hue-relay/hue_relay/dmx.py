"""Art-Net and sACN (E1.31) receivers feeding a shared per-universe DMX store."""

from __future__ import annotations

import errno
import logging
import socket
import struct
import sys
import threading
import time

log = logging.getLogger("hue_relay")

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
        self._last: dict[int, float] = {}  # universe -> monotonic time of the last packet used
        self.packets: dict[int, int] = {}  # packets used per universe, for the dashboard's rate
        self._sources: dict[int, dict[str, dict]] = {}  # universe -> source -> {ip, name, priority, seen}
        self._owner: dict[int, str] = {}
        self.problem: str | None = None  # why nothing can be received, for the dashboard

    def update(self, universe: int, data: bytes, source: str | None = None, name: str = "",
               priority: int = 100, ip: str | None = None) -> None:
        now = time.monotonic()
        with self._lock:
            if source is not None:
                srcs = self._sources.setdefault(universe, {})
                srcs[source] = {"ip": ip or source, "name": name, "priority": priority, "seen": now}
                owner = self._owner.get(universe)
                cur = srcs.get(owner) if owner else None
                if cur is None or now - cur["seen"] > SOURCE_TIMEOUT_S or priority > cur["priority"]:
                    self._owner[universe] = owner = source
                if source != owner:
                    return
            self._universes[universe] = bytes(data).ljust(512, b"\x00")
            self.packets[universe] = self.packets.get(universe, 0) + 1
            self._last[universe] = now

    def leave(self, universe: int, source: str) -> None:
        """A sender said it is finished: another one may take over straight away."""
        with self._lock:
            self._sources.get(universe, {}).pop(source, None)

    @property
    def last_rx(self) -> float | None:
        """Monotonic time of the last packet on any universe."""
        with self._lock:
            return max(self._last.values(), default=None)

    def age(self, universe: int) -> float | None:
        """Seconds since this universe last arrived; None if it never has."""
        with self._lock:
            last = self._last.get(universe)
        return None if last is None else time.monotonic() - last

    def senders(self, universe: int) -> list[dict]:
        """Machines sending this universe lately, the one being followed first."""
        now = time.monotonic()
        with self._lock:
            owner = self._owner.get(universe)
            out = [{"source": v["ip"], "name": v["name"], "following": k == owner}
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
    """Feeds one socket's packets to the store. Given a function instead of a socket, it opens the socket itself
    and keeps trying if the port isn't available yet."""

    def __init__(self, store: DmxStore, sock, parse, source=None) -> None:
        super().__init__(daemon=True)
        self._store, self._parse = store, parse
        self._open = sock if callable(sock) else None
        self._sock: socket.socket | None = None if callable(sock) else sock
        self._source = source  # packet -> (name, priority), to tell senders apart
        self._halt = threading.Event()
        self._last_seq: dict[tuple[int, str], int] = {}
        self._warned = ""
        if self._open:
            self._try_open()

    def _warn(self, text: str) -> None:
        if text != self._warned:
            log.warning(text)
        self._warned = text

    def _try_open(self) -> None:
        try:
            self._sock = self._open()
            self._warned = ""
        except OSError as exc:
            self._warn(f"DMX input unavailable: {exc}")

    def _tick(self) -> None:
        """Called several times a second."""

    def run(self) -> None:
        while not self._halt.is_set():
            if self._sock is None:
                self._try_open()
                if self._sock is None:
                    self._halt.wait(3)
                    continue
            self._sock.settimeout(0.25)
            try:
                self._tick()
                packet, addr = self._sock.recvfrom(1500)
            except socket.timeout:
                continue
            except OSError:
                if self._open is None or self._halt.is_set():
                    return
                self._sock.close()
                self._sock = None
                continue
            try:
                self._handle(packet, addr[0])
            except Exception as exc:  # noqa: BLE001 - one odd packet must not end the input
                self._warn(f"ignored a DMX packet: {type(exc).__name__}: {exc}")

    def _handle(self, packet: bytes, ip: str) -> None:
        if (parsed := self._parse(packet)) is None:
            return
        universe, data = parsed
        if self._source is None:
            self._store.update(universe, data, source=f"artnet:{ip}", ip=ip)
            return
        # sACN: the sender's own id too, so two programs on one Mac (or its Art-Net) are told apart
        key, seq, options = f"sacn:{ip}:{packet[22:38].hex()}", packet[111], packet[112]
        if options & 0x80:  # preview data, not meant for the lights
            return
        if options & 0x40:  # the sender is stopping
            self._store.leave(universe, key)
            self._last_seq.pop((universe, key), None)
            return
        last = self._last_seq.get((universe, key))
        if last is not None:  # late or duplicated on the way (e.g. arriving over both Wi-Fi and Ethernet)
            behind = (last - seq) & 0xFF
            if 0 < behind < 20:
                return
        self._last_seq[(universe, key)] = seq
        name, priority = self._source(packet)
        self._store.update(universe, data, source=key, name=name, priority=priority, ip=ip)

    def stop(self) -> None:
        self._halt.set()
        if self.is_alive():
            self.join(timeout=1)
        if self._sock is not None:
            self._sock.close()


# macOS's protocol-independent multicast options: unlike IP_ADD_MEMBERSHIP they take an interface, so the
# signal is found whether it arrives over Ethernet, Wi-Fi or from this Mac.
_MCAST_JOIN_GROUP, _MCAST_LEAVE_GROUP = 80, 81
_SKIP_INTERFACES = ("utun", "awdl", "llw", "gif", "stf", "anpi", "ap", "nan")


def _join(sock: socket.socket, universe: int, rejoin: bool = False) -> bool:
    """Join this universe's sACN group on every network interface. True if at least one network took it."""
    group = socket.inet_aton(f"239.255.{universe >> 8}.{universe & 0xFF}")
    joined = False
    if sys.platform == "darwin":
        for index, name in socket.if_nameindex():
            if name.startswith(_SKIP_INTERFACES):
                continue
            req = struct.pack("=I", index) + struct.pack("=BBH4s", 16, 2, 0, group).ljust(128, b"\0")
            if rejoin:
                try:
                    sock.setsockopt(socket.IPPROTO_IP, _MCAST_LEAVE_GROUP, req)
                except OSError:
                    pass
            try:
                sock.setsockopt(socket.IPPROTO_IP, _MCAST_JOIN_GROUP, req)
            except OSError as exc:
                if exc.errno != errno.EADDRINUSE:  # in use = already a member
                    continue
            joined = joined or not name.startswith("lo")
        return joined
    try:
        sock.setsockopt(socket.IPPROTO_IP, socket.IP_ADD_MEMBERSHIP, group + struct.pack("!I", 0))
        return True
    except OSError as exc:
        return exc.errno == errno.EADDRINUSE


class _SacnReceiver(_Receiver):
    """Keeps its multicast membership up: networks can appear after we start, or change under us."""

    JOIN_S, QUIET_S = 5.0, 15.0

    def __init__(self, store: DmxStore, sock, universes: list[int]) -> None:
        self._universes, self._next_join, self._member_of = universes, 0.0, None
        self._renewed = 0.0
        super().__init__(store, sock, parse_sacn, sacn_source)

    def _tick(self) -> None:
        now = time.monotonic()
        if now < self._next_join:
            return
        self._next_join = now + self.JOIN_S
        ages = [self._store.age(u) for u in self._universes]
        quiet = all(a is None or a > self.QUIET_S for a in ages)
        # Nothing arriving: leave and join again, which makes the network send us the signal anew.
        rejoin = quiet and now - self._renewed >= self.QUIET_S and self._member_of is self._sock
        if rejoin:
            self._renewed = now
        ok = all([_join(self._sock, u, rejoin) for u in self._universes])
        self._member_of = self._sock
        self._store.problem = None if ok else "No network"
        if ok:
            self._warned = ""
        else:
            self._warn("sACN input: no network to listen on yet, still trying")


def start_artnet(store: DmxStore, bind: str = "0.0.0.0", port: int = ARTNET_PORT) -> _Receiver:
    rx = _Receiver(store, lambda: _udp_socket(bind, port), parse_artnet)
    rx.start()
    return rx


def start_sacn(store: DmxStore, universes: list[int], bind: str = "0.0.0.0",
               port: int = SACN_PORT) -> _Receiver:
    rx = _SacnReceiver(store, lambda: _udp_socket(bind, port), universes)
    rx.start()
    return rx
