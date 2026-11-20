"""DMX -> Hue Entertainment channel colors."""

from __future__ import annotations

import time
from dataclasses import dataclass

from .dmx import DmxStore

Color16 = tuple[int, int, int]


@dataclass
class Mapping:
    """Light i (patched as RGB at first_address + footprint*i) drives Hue channel channels[i].

    footprint 3: R, G, B (8-bit). footprint 6: R, R fine, G, G fine, B, B fine (16-bit).
    """

    universe: int = 0
    first_address: int = 1
    channels: tuple[int, ...] = tuple(range(20))
    gamma: float = 1.0
    signal_timeout_s: float = 5.0
    on_signal_loss: str = "hold"  # "hold" the last look, or "blackout"
    footprint: int = 3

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
            base = self.first_address - 1 + self.footprint * i
            if base + self.footprint > len(data):
                out[channel] = (0, 0, 0)
                continue
            if self.footprint == 6:
                out[channel] = tuple(self._fine((data[base + k] << 8) | data[base + k + 1]) for k in (0, 2, 4))
            else:
                out[channel] = (self._lut[data[base]], self._lut[data[base + 1]], self._lut[data[base + 2]])
        self._last = out
        return dict(out)

    def _fine(self, v: int) -> int:
        return v if self.gamma == 1.0 else round(65535 * (v / 65535) ** self.gamma)

    def required_addresses(self) -> int:
        return self.first_address - 1 + self.footprint * len(self.channels)
