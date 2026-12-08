"""hue-relay.toml loading and saving."""

from __future__ import annotations

import json
import os
from dataclasses import dataclass, field
from pathlib import Path

try:
    import tomllib
except ModuleNotFoundError:  # Python 3.10
    import tomli as tomllib

from .mapping import LAYOUTS, Mapping

DEFAULT_PATH = Path("hue-relay.toml")


@dataclass
class BridgeConfig:
    """One bridge and the Entertainment area it streams. Its lights follow the previous bridge's in the patch."""
    ip: str = ""
    app_key: str = ""
    client_key: str = ""
    area_id: str = ""
    channels: list[int] = field(default_factory=lambda: list(range(10)))
    addresses: dict[int, int] = field(default_factory=dict)  # Hue channel -> its own DMX address; others follow on


    @property
    def ready(self) -> bool:
        return bool(self.ip and self.app_key and self.client_key and self.area_id)


@dataclass
class AmaranConfig:
    """An amaran light (added in the amaran app), patched in Lightkey as dimmer + colour temperature."""
    name: str = ""
    node: int = 0            # its mesh address in the amaran app
    address: int = 1         # first DMX address, on the relay's universe
    kelvin_min: int = 2700   # colour temperature at channel 2 = 0
    kelvin_max: int = 6500   # ... and at 255


@dataclass
class Config:
    bridges: list[BridgeConfig] = field(default_factory=list)
    amaran: list[AmaranConfig] = field(default_factory=list)
    artnet: bool = True
    artnet_bind: str = "0.0.0.0"
    sacn: bool = False
    sacn_universes: list[int] = field(default_factory=lambda: [1])
    fps: int = 50
    universe: int = 0
    first_address: int = 1
    layout: str = "rgb"  # how each bulb is patched in Lightkey: rgb, rgb16 or dim_rgb_ct (see mapping.LAYOUTS)
    gamma: float = 1.0
    signal_timeout_s: float = 5.0
    on_signal_loss: str = "hold"
    lightkey_project: str = ""  # path of the Lightkey project whose patch the dashboard compares against

    @property
    def footprint(self) -> int:
        return LAYOUTS[self.layout]

    @property
    def light_count(self) -> int:
        return sum(len(b.channels) for b in self.bridges)

    def bridge(self, ip: str) -> BridgeConfig | None:
        return next((b for b in self.bridges if b.ip == ip), None)

    def light_addresses(self) -> list[list[int]]:
        """Each bridge's light addresses, in patch order. A light with its own address keeps it; every other
        light follows straight on from the light before it (the first from first_address)."""
        out, address = [], self.first_address
        for b in self.bridges:
            row = []
            for ch in b.channels:
                address = b.addresses.get(ch, address)
                row.append(address)
                address += self.footprint
            out.append(row)
        return out

    def mappings(self) -> list[Mapping]:
        """One Mapping per bridge."""
        return [Mapping(self.universe, row[0] if row else self.first_address, tuple(b.channels), self.gamma,
                        self.signal_timeout_s, self.on_signal_loss, self.layout, tuple(row))
                for b, row in zip(self.bridges, self.light_addresses())]

    def required_addresses(self) -> int:
        """The last DMX channel the Hue lights use."""
        ends = [a + self.footprint - 1 for row in self.light_addresses() for a in row]
        return max(ends, default=self.first_address - 1)

    def address_issues(self) -> dict[tuple[int, int], str]:
        """(bridge, channel) -> what's wrong with that light's address: past 512, or sharing channels."""
        fp, issues = self.footprint, {}
        spans = [(a, a + fp - 1, (i, ch), None) for i, (b, row) in enumerate(zip(self.bridges, self.light_addresses()))
                 for ch, a in zip(b.channels, row)]
        spans += [(a.address, a.address + 1, None, a.name) for a in self.amaran]
        for start, end, key, _ in spans:
            if key is None:
                continue
            if end > 512:
                issues[key] = "Past address 512"
                continue
            for s2, e2, k2, name in spans:
                if k2 != key and start <= e2 and s2 <= end:
                    issues[key] = f"Overlaps {name}" if name else "Overlaps another bulb"
                    break
        return issues

    def next_free_address(self) -> int:
        """First address after the Hue lights and any amaran lights."""
        return max([self.required_addresses() + 1] + [a.address + 2 for a in self.amaran])


def load(path: Path) -> Config:
    with open(path, "rb") as f:
        raw = tomllib.load(f)
    inp, out, mapping = (raw.get(k, {}) for k in ("input", "output", "mapping"))
    if "bridges" in raw:
        bridges = [BridgeConfig(ip=b.get("ip", ""), app_key=b.get("app_key", ""),
                                client_key=b.get("client_key", ""), area_id=b.get("area_id", ""),
                                channels=b.get("channels", list(range(10))),
                                addresses={int(k): int(v) for k, v in b.get("addresses", {}).items()})
                   for b in raw["bridges"]]
    elif "bridge" in raw:  # single-bridge format from before [[bridges]]
        old = raw["bridge"]
        bridges = [BridgeConfig(ip=old.get("ip", ""), app_key=old.get("app_key", ""),
                                client_key=old.get("client_key", ""), area_id=old.get("area_id", ""),
                                channels=mapping.get("channels", list(range(20))))]
    else:
        bridges = []
    cfg = Config(
        bridges=bridges,
        artnet=inp.get("artnet", True), artnet_bind=inp.get("artnet_bind", "0.0.0.0"),
        sacn=inp.get("sacn", False), sacn_universes=inp.get("sacn_universes", [1]),
        fps=out.get("fps", 50), gamma=out.get("gamma", 1.0),
        signal_timeout_s=out.get("signal_timeout_s", 5.0), on_signal_loss=out.get("on_signal_loss", "hold"),
        universe=mapping.get("universe", 0), first_address=mapping.get("first_address", 1),
        layout=mapping.get("layout") or {3: "rgb", 6: "rgb16"}.get(mapping.get("channels_per_light", 3), "?"),
        lightkey_project=raw.get("lightkey", {}).get("project", ""),
        amaran=[AmaranConfig(name=a.get("name", ""), node=int(a.get("node", 0)), address=int(a.get("address", 1)),
                             kelvin_min=int(a.get("kelvin_min", 2700)), kelvin_max=int(a.get("kelvin_max", 6500)))
                for a in raw.get("amaran", [])],
    )
    if cfg.on_signal_loss not in ("hold", "blackout"):
        raise ValueError("output.on_signal_loss must be 'hold' or 'blackout'")
    if cfg.layout not in LAYOUTS:
        raise ValueError(f"mapping.layout must be one of {', '.join(LAYOUTS)}")
    if not 1 <= cfg.fps <= 60:
        raise ValueError("output.fps must be between 1 and 60")
    return cfg


def save(cfg: Config, path: Path) -> None:
    lines = [
        "[input]",
        f"artnet = {str(cfg.artnet).lower()}",
        f'artnet_bind = "{cfg.artnet_bind}"',
        f"sacn = {str(cfg.sacn).lower()}",
        f"sacn_universes = {cfg.sacn_universes}",
        "",
        "[output]",
        f"fps = {cfg.fps}",
        f"gamma = {cfg.gamma}",
        f"signal_timeout_s = {cfg.signal_timeout_s}",
        f'on_signal_loss = "{cfg.on_signal_loss}"  # or "blackout"',
        "",
        "[mapping]",
        f"universe = {cfg.universe}",
        f"first_address = {cfg.first_address}",
        f'layout = "{cfg.layout}"  # rgb (R G B), rgb16 (R Rf G Gf B Bf), dim_rgb_ct (Dim Dimf R G B CT)',
        "",
        "[lightkey]",
        f"project = {json.dumps(cfg.lightkey_project)}",
        "",
        "# Bridges in patch order: the first bridge's lights come first in Lightkey, then the next bridge's.",
        "# channels = the Hue channel for each of that bridge's lights, in the order they are patched.",
    ]
    for b in cfg.bridges:
        lines += [
            "",
            "[[bridges]]",
            f'ip = "{b.ip}"',
            f'app_key = "{b.app_key}"',
            f'client_key = "{b.client_key}"',
            f'area_id = "{b.area_id}"',
            f"channels = {b.channels}",
        ]
        if b.addresses:  # lights with their own address; the rest follow on from the light before
            lines.append("addresses = { " + ", ".join(f'"{c}" = {a}' for c, a in sorted(b.addresses.items())) + " }")
    for a in cfg.amaran:
        lines += [
            "",
            "[[amaran]]  # dimmer at address, colour temperature at address + 1",
            f"name = {json.dumps(a.name)}",
            f"node = {a.node}",
            f"address = {a.address}",
            f"kelvin_min = {a.kelvin_min}",
            f"kelvin_max = {a.kelvin_max}",
        ]
    lines.append("")
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)  # holds the bridge keys
    with os.fdopen(fd, "w") as f:
        f.write("\n".join(lines))
