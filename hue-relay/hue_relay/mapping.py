"""DMX -> Hue Entertainment channel colors."""

from __future__ import annotations

import math
import time
from dataclasses import dataclass

from .dmx import DmxStore

Color16 = tuple[int, int, int]

# How each bulb is patched in Lightkey: name -> DMX channels per bulb.
#   rgb         R, G, B
#   rgb16       R, R fine, G, G fine, B, B fine
#   dim_rgb_ct  Dimmer, Dimmer fine, R, G, B, Colour temperature (0 = off, 1-255 = 2000-6500 K for the white part of the colour)
LAYOUTS = {"rgb": 3, "rgb16": 6, "dim_rgb_ct": 6}
CT_MIN_K, CT_MAX_K = 2000, 6500


def kelvin_rgb(kelvin: float) -> tuple[float, float, float]:
    """A white at this colour temperature as RGB 0-1 (Tanner Helland's fit), brightest channel at 1."""
    t = kelvin / 100
    r = 255 if t <= 66 else 329.7 * (t - 60) ** -0.1332
    g = 99.47 * math.log(t) - 161.12 if t <= 66 else 288.12 * (t - 60) ** -0.0755
    b = 255 if t >= 66 else (0 if t <= 19 else 138.52 * math.log(t - 10) - 305.04)
    rgb = [max(0.0, min(255.0, c)) for c in (r, g, b)]
    peak = max(rgb) or 1.0
    return rgb[0] / peak, rgb[1] / peak, rgb[2] / peak


def ct_kelvin(value: int) -> float:
    """Channel value 1-255 to kelvin (0 is 'off' and isn't a temperature)."""
    return CT_MIN_K + (CT_MAX_K - CT_MIN_K) * (value - 1) / 254


def decode(data: bytes, base: int, layout: str) -> tuple[float, float, float]:
    """One bulb's colour (0-1 per channel, before gamma) from its DMX channels starting at data[base]."""
    if layout == "rgb16":
        return tuple(((data[base + k] << 8) | data[base + k + 1]) / 65535 for k in (0, 2, 4))
    if layout == "dim_rgb_ct":
        # Lightkey sets the colour and the temperature independently (its colour temperature channel is never
        # mixed into RGB). 0 = off: the colour as sent. 1-255: the white part of the colour, min(R, G, B), takes
        # that temperature and the rest stays as is, so saturated colours are untouched and R=G=B is a tuneable white.
        dim = ((data[base] << 8) | data[base + 1]) / 65535
        rgb = [data[base + 2] / 255, data[base + 3] / 255, data[base + 4] / 255]
        if not data[base + 5]:
            return tuple(c * dim for c in rgb)
        w = min(rgb)
        tint = kelvin_rgb(ct_kelvin(data[base + 5]))
        return tuple((c - w + w * t) * dim for c, t in zip(rgb, tint))
    return data[base] / 255, data[base + 1] / 255, data[base + 2] / 255


def display_rgb(data: bytes | None, address: int, layout: str) -> list[int]:
    """The 8-bit colour a bulb patched at address is being sent, for the dashboard."""
    if data is None or address - 1 + LAYOUTS[layout] > len(data):
        return [0, 0, 0]
    return [round(255 * c) for c in decode(data, address - 1, layout)]


@dataclass
class Mapping:
    """Light i (patched at first_address + footprint*i, in `layout`) drives Hue channel channels[i]."""

    universe: int = 0
    first_address: int = 1
    channels: tuple[int, ...] = tuple(range(20))
    gamma: float = 1.0
    signal_timeout_s: float = 5.0
    on_signal_loss: str = "hold"  # "hold" the last look, or "blackout"
    layout: str = "rgb"
    addresses: tuple[int, ...] = ()  # each light's own address; empty = back to back from first_address

    def __post_init__(self) -> None:
        self._lut = [round(65535 * (v / 255) ** self.gamma) for v in range(256)]
        self._last: dict[int, Color16] = {}

    @property
    def footprint(self) -> int:
        return LAYOUTS[self.layout]

    def frame(self, store: DmxStore) -> dict[int, Color16]:
        """Current color for every mapped Hue channel."""
        data = store.get(self.universe)
        lost = store.last_rx is None or time.monotonic() - store.last_rx > self.signal_timeout_s
        if data is None or (lost and self.on_signal_loss == "blackout"):
            return {ch: (0, 0, 0) for ch in self.channels}
        if lost and self._last:
            return dict(self._last)
        out: dict[int, Color16] = {}
        fp = self.footprint
        for i, channel in enumerate(self.channels):
            base = self.address(i) - 1
            if base + fp > len(data):
                out[channel] = (0, 0, 0)
            elif self.layout == "rgb":
                out[channel] = (self._lut[data[base]], self._lut[data[base + 1]], self._lut[data[base + 2]])
            else:
                out[channel] = tuple(round(65535 * c ** self.gamma) for c in decode(data, base, self.layout))
        self._last = out
        return dict(out)

    def address(self, i: int) -> int:
        return self.addresses[i] if i < len(self.addresses) else self.first_address + self.footprint * i

    def required_addresses(self) -> int:
        return max((self.address(i) + self.footprint - 1 for i in range(len(self.channels))),
                   default=self.first_address - 1)
