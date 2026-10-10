"""DMX -> Hue Entertainment channel colors."""

from __future__ import annotations

import time
from dataclasses import dataclass

from .dmx import DmxStore

Color16 = tuple[int, int, int]


@dataclass
class Mapping:
    """Light i (patched as 3-channel RGB at first_address + 3*i) drives Hue channel channels[i]."""

    universe: int = 0
    first_address: int = 1
    channels: tuple[int, ...] = tuple(range(20))
    gamma: float = 1.0
    signal_timeout_s: float = 5.0
    on_signal_loss: str = "hold"  # "hold" the last look, or "blackout"

    def __post_init__(self) -> None:
        self._lut = [round(65535 * (v / 255) ** self.gamma) for v in range(256)]
        self._last: dict[int, Color16] = {}

    def frame(self, store: DmxStore) -> dict[int, Color16]:
        """Current color for every mapped Hue channel."""
        data = store.get(self.universe)
        lost = store.last_rx is None or time.monotonic() - store.last_rx > self.signal_timeout_s
        if data is None or (lost and self.on_signal_loss == "blackout"):
            return {ch: (0, 0, 0) for ch in self.channels}
        if lost and self._last:
            return dict(self._last)
        out: dict[int, Color16] = {}
        for i, channel in enumerate(self.channels):
            base = self.first_address - 1 + 3 * i
            if base + 3 > len(data):
                out[channel] = (0, 0, 0)
                continue
            out[channel] = (self._lut[data[base]], self._lut[data[base + 1]], self._lut[data[base + 2]])
        self._last = out
        return dict(out)

    def required_addresses(self) -> int:
        return self.first_address - 1 + 3 * len(self.channels)
