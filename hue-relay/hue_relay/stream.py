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
    """Streams `get_frame()` to the bridge at `fps`, reconnecting whenever the session drops.

    Sending over UDP succeeds even when nobody is listening, so while streaming the bridge is also asked every
    few seconds whether it is really playing the area (`healthy`). If it stopped, the session is started again.
    `relocate()` is called when the bridge can't be reached for a while; it may point `bridge.ip` somewhere new.
    """

    CHECK_S = 5.0        # how often to ask the bridge
    STEADY_S = 10.0      # a session this long was fine: the next drop retries quickly again
    RELOCATE_S = 60.0    # how often to look for the bridge at another address

    def __init__(self, bridge: HueBridge, area_id: str, get_frame: Callable[[], Frame],
                 fps: int = 50, port: int = ENTERTAINMENT_PORT, relocate: Callable[[], object] | None = None) -> None:
        self.bridge, self.area_id, self.get_frame, self.fps = bridge, area_id, get_frame, fps
        self.port, self.relocate = port, relocate
        self.frames_sent = 0
        self.healthy: bool | None = None  # the bridge's own word: True playing, False not, None not known yet
        self._connected_at: float | None = None

    def run(self, stop: threading.Event) -> None:
        backoff, failures, last_look, logged = 1.0, 0, 0.0, ("", 0.0)
        try:
            while not stop.is_set():
                self._connected_at = None
                try:
                    self._session(stop)
                except Exception as exc:  # noqa: BLE001 - whatever went wrong, this bridge must be tried again
                    self.healthy = None
                    now, since = time.monotonic(), self._connected_at
                    failures = 0 if since is not None else failures + 1
                    if since is not None and now - since >= self.STEADY_S:
                        backoff = 1.0
                    text = str(exc) if isinstance(exc, (DtlsError, HueError, OSError)) else f"{type(exc).__name__}: {exc}"
                    if text != logged[0] or now - logged[1] > 300:  # don't fill the log while a bridge is away
                        log.warning("stream interrupted: %s (retrying in %.0fs)", text, backoff)
                        logged = (text, now)
                    if self.relocate and failures >= 3 and now - last_look >= self.RELOCATE_S:
                        last_look = now
                        try:
                            if self.relocate():
                                backoff = 1.0
                                continue
                        except Exception as exc2:  # noqa: BLE001 - looking is optional
                            log.debug("looking for the bridge failed: %s", exc2)
                    stop.wait(backoff)
                    backoff = min(backoff * 2, 10.0)
        finally:
            self.healthy = None
            try:
                self.bridge.set_streaming(self.area_id, False, timeout=2)  # quick: we're shutting down
            except Exception:  # noqa: BLE001
                pass

    def _session(self, stop: threading.Event) -> None:
        self.bridge.set_streaming(self.area_id, True)
        client = DtlsPskClient(self.bridge.ip, self.port,
                               self.bridge.app_key.encode(), bytes.fromhex(self.bridge.client_key))
        client.connect()
        log.info("streaming to bridge %s at %d fps", self.bridge.ip, self.fps)
        self._connected_at = time.monotonic()
        done, lost = threading.Event(), threading.Event()
        threading.Thread(target=self._watch, args=(done, lost), daemon=True, name="watch").start()
        try:
            period, due, sequence = 1.0 / self.fps, time.monotonic(), 0
            while not stop.is_set():
                client.send(build_frame(self.area_id, self.get_frame(), sequence))
                self.frames_sent += 1
                sequence = (sequence + 1) & 0xFF
                client.poll()
                if client.closed:
                    raise DtlsError("bridge closed the stream")
                if lost.is_set():
                    raise DtlsError("bridge stopped playing the Entertainment area")
                due += period
                if (delay := due - time.monotonic()) > 0:
                    stop.wait(delay)
                else:
                    due = time.monotonic()  # fell behind; don't try to catch up with a burst
        finally:
            done.set()
            client.close()

    def _watch(self, done: threading.Event, lost: threading.Event) -> None:
        """Ask the bridge whether it's playing the area. Runs beside the stream, so a slow reply never delays it."""
        played, inactive, silent = False, 0, 0
        while not done.wait(self.CHECK_S):
            try:
                active = self.bridge.area_active(self.area_id)
            except Exception:  # noqa: BLE001 - no answer: the stream may still be fine, so leave it running
                silent += 1
                if silent >= 3 and not done.is_set():
                    self.healthy = False
                continue
            if done.is_set():
                return
            silent = 0
            inactive = 0 if active else inactive + 1
            played = played or active
            if active:
                self.healthy = True
            elif inactive >= 2:
                self.healthy = False
                if played:  # it was playing and stopped (restarted, or another app took over): start again
                    lost.set()
                    return
