"""Hue Entertainment (HueStream v2) frame building and the streaming loop."""

from __future__ import annotations

import logging
import struct
import threading
import time
from typing import Callable, Mapping

from .dtls_psk import DtlsError, DtlsPskClient
from .hue_rest import HueBridge, HueError

log = logging.getLogger("hue_relay")

ENTERTAINMENT_PORT = 2100
MAX_CHANNELS = 20

Frame = Mapping[int, tuple[int, int, int]]


def build_frame(area_id: str, colors: Frame, sequence: int = 0) -> bytes:
    """One HueStream v2 datagram carrying every channel, so all bulbs get the same update at once."""
    if len(colors) > MAX_CHANNELS:
        raise ValueError(f"HueStream v2 carries at most {MAX_CHANNELS} channels, got {len(colors)}")
    # "HueStream", v2.0, sequence, 2 reserved, color space 0 = RGB, 1 reserved, then the area UUID
    header = b"HueStream" + bytes([2, 0, sequence & 0xFF, 0, 0, 0, 0]) + area_id.encode("ascii")
    body = b"".join(struct.pack(">BHHH", ch, *rgb) for ch, rgb in sorted(colors.items()))
    return header + body


class HueStreamer:
    """Streams `get_frame()` to the bridge at `fps`, reconnecting if the session drops."""

    def __init__(self, bridge: HueBridge, area_id: str, get_frame: Callable[[], Frame],
                 fps: int = 50, port: int = ENTERTAINMENT_PORT) -> None:
        self.bridge, self.area_id, self.get_frame, self.fps = bridge, area_id, get_frame, fps
        self.port = port
        self.frames_sent = 0

    def run(self, stop: threading.Event) -> None:
        backoff = 1.0
        try:
            while not stop.is_set():
                try:
                    self._session(stop)
                    backoff = 1.0
                except (DtlsError, HueError, OSError) as exc:
                    log.warning("stream interrupted: %s (retrying in %.0fs)", exc, backoff)
                    stop.wait(backoff)
                    backoff = min(backoff * 2, 10.0)
        finally:
            try:
                self.bridge.set_streaming(self.area_id, False, timeout=2)  # quick: we're shutting down
            except (HueError, OSError):
                pass

    def _session(self, stop: threading.Event) -> None:
        self.bridge.set_streaming(self.area_id, True)
        client = DtlsPskClient(self.bridge.ip, self.port,
                               self.bridge.app_key.encode(), bytes.fromhex(self.bridge.client_key))
        client.connect()
        log.info("streaming to bridge %s at %d fps", self.bridge.ip, self.fps)
        try:
            period, due, sequence = 1.0 / self.fps, time.monotonic(), 0
            while not stop.is_set():
                client.send(build_frame(self.area_id, self.get_frame(), sequence))
                self.frames_sent += 1
                sequence = (sequence + 1) & 0xFF
                client.poll()
                if client.closed:
                    raise DtlsError("bridge closed the stream")
                due += period
                if (delay := due - time.monotonic()) > 0:
                    stop.wait(delay)
                else:
                    due = time.monotonic()  # fell behind; don't try to catch up with a burst
        finally:
            client.close()
