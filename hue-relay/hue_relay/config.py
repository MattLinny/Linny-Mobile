"""hue-relay.toml loading and saving."""

from __future__ import annotations

import os
from dataclasses import dataclass, field
from pathlib import Path

try:
    import tomllib
except ModuleNotFoundError:  # Python 3.10
    import tomli as tomllib

from .mapping import Mapping

DEFAULT_PATH = Path("hue-relay.toml")


@dataclass
class Config:
    bridge_ip: str = ""
    app_key: str = ""
    client_key: str = ""
    area_id: str = ""
    artnet: bool = True
    artnet_bind: str = "0.0.0.0"
    sacn: bool = False
    sacn_universes: list[int] = field(default_factory=lambda: [1])
    fps: int = 50
    universe: int = 0
    first_address: int = 1
    channels: list[int] = field(default_factory=lambda: list(range(20)))
    gamma: float = 1.0
    signal_timeout_s: float = 5.0
    on_signal_loss: str = "hold"

    def mapping(self) -> Mapping:
        return Mapping(self.universe, self.first_address, tuple(self.channels), self.gamma,
                       self.signal_timeout_s, self.on_signal_loss)


def load(path: Path) -> Config:
    with open(path, "rb") as f:
        raw = tomllib.load(f)
    bridge, inp, out, mapping = (raw.get(k, {}) for k in ("bridge", "input", "output", "mapping"))
    cfg = Config(
        bridge_ip=bridge.get("ip", ""), app_key=bridge.get("app_key", ""),
        client_key=bridge.get("client_key", ""), area_id=bridge.get("area_id", ""),
        artnet=inp.get("artnet", True), artnet_bind=inp.get("artnet_bind", "0.0.0.0"),
        sacn=inp.get("sacn", False), sacn_universes=inp.get("sacn_universes", [1]),
        fps=out.get("fps", 50), gamma=out.get("gamma", 1.0),
        signal_timeout_s=out.get("signal_timeout_s", 5.0), on_signal_loss=out.get("on_signal_loss", "hold"),
        universe=mapping.get("universe", 0), first_address=mapping.get("first_address", 1),
        channels=mapping.get("channels", list(range(20))),
    )
    if cfg.on_signal_loss not in ("hold", "blackout"):
        raise ValueError("output.on_signal_loss must be 'hold' or 'blackout'")
    if not 1 <= cfg.fps <= 60:
        raise ValueError("output.fps must be between 1 and 60")
    return cfg


def save(cfg: Config, path: Path) -> None:
    lines = [
        "[bridge]",
        f'ip = "{cfg.bridge_ip}"',
        f'app_key = "{cfg.app_key}"',
        f'client_key = "{cfg.client_key}"',
        f'area_id = "{cfg.area_id}"',
        "",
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
        "# Hue channel for each light, in the order the lights are patched in Lightkey",
        f"channels = {cfg.channels}",
        "",
    ]
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)  # holds the bridge keys
    with os.fdopen(fd, "w") as f:
        f.write("\n".join(lines))
