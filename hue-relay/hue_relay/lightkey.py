"""Read the DMX patch (fixtures, addresses, stage positions) from a Lightkey project. Read-only.

A .lightkeyproj file is an NSKeyedArchiver binary plist. We only read DMX universes, fixtures, profiles and
stage items; Lightkey's own Hue connection (which stores a bridge key) is never read.
"""

from __future__ import annotations

import os
import plistlib
import re
import subprocess
from pathlib import Path
from plistlib import UID

SACN_PLUGIN, ARTNET_PLUGIN = 11, 2


LIGHTKEY_DOMAIN = "de.monospc.Lightkey"


def _bookmark_path(data: bytes) -> str | None:
    """The file a macOS bookmark points at. Bookmarks carry the full path as text; take the one that exists."""
    for m in re.finditer(rb"/[^\x00-\x1f]*?\.lightkeyproj", data):
        raw = m.group(0)
        for i in range(len(raw)):  # a length byte just before the path can itself look like text
            if raw[i:i + 1] != b"/":
                continue
            try:
                path = raw[i:].decode("utf-8")
            except UnicodeDecodeError:
                continue
            if os.path.exists(path):
                return path
    return None


def lightkey_documents() -> tuple[str | None, list[str]]:
    """(the project Lightkey has open, or opened last; its recent projects), from Lightkey's own preferences."""
    try:
        out = subprocess.run(["defaults", "export", LIGHTKEY_DOMAIN, "-"], capture_output=True, timeout=5).stdout
        prefs = plistlib.loads(out) if out else {}
    except (OSError, subprocess.SubprocessError, plistlib.InvalidFileException, ValueError):
        return None, []
    current = prefs.get("OpenDocumentURLBookmark")
    current = _bookmark_path(current) if isinstance(current, bytes) else None
    recent: list[str] = []
    for b in prefs.get("RecentProjects") or []:
        p = _bookmark_path(b) if isinstance(b, bytes) else None
        if p and p not in recent:
            recent.append(p)
    return current, recent


def choose_file() -> str:
    """Ask for a project with the standard Open dialog. Empty if cancelled."""
    script = ['-e', 'activate',
              '-e', 'POSIX path of (choose file with prompt "Choose a Lightkey project" of type {"de.monospc.lightkey.project", "lightkeyproj"})']
    r = subprocess.run(["osascript", *script], capture_output=True, text=True)
    return r.stdout.strip() if r.returncode == 0 else ""


def find_projects(limit: int = 12) -> list[str]:
    """Lightkey projects on this Mac, most recently changed first (Spotlight, then common folders)."""
    paths: set[str] = set(lightkey_documents()[1])
    try:
        out = subprocess.run(["mdfind", 'kMDItemFSName == "*.lightkeyproj"c'], capture_output=True,
                             text=True, timeout=5).stdout
        paths.update(p for p in out.splitlines() if p.endswith(".lightkeyproj"))
    except (OSError, subprocess.SubprocessError):
        pass
    home = Path.home()
    for folder in (home / "Desktop", home / "Documents", home / "Music"):
        try:
            paths.update(str(p) for p in folder.glob("**/*.lightkeyproj") if ".Trash" not in p.parts)
        except OSError:
            pass
    existing = [p for p in paths if os.path.exists(p)]
    existing.sort(key=lambda p: os.path.getmtime(p), reverse=True)
    return existing[:limit]


def _point(text) -> tuple[float, float] | None:
    m = re.match(r"\{\s*([-\d.eE]+),\s*([-\d.eE]+)\s*\}", str(text or ""))
    return (float(m.group(1)), float(m.group(2))) if m else None


def read_project(path: str | Path) -> dict:
    with open(path, "rb") as f:
        archive = plistlib.load(f)
    objs = archive["$objects"]

    def R(v):
        return objs[v.data] if isinstance(v, UID) else v

    def cls(v) -> str | None:
        v = R(v)
        return objs[v["$class"].data]["$classname"] if isinstance(v, dict) and "$class" in v else None

    def arr(v) -> list:
        v = R(v)
        return [R(x) for x in v.get("NS.objects", [])] if isinstance(v, dict) else []

    def text(v) -> str:
        v = R(v)
        return v if isinstance(v, str) and v != "$null" else ""

    def uuid(v) -> str:
        v = R(v)
        return v.get("NS.uuidbytes", b"").hex() if isinstance(v, dict) else ""

    top = archive["$top"]
    profiles = {}
    for p in arr(top.get("fixtureProfiles")):
        personalities = arr(p.get("personalities"))
        profiles[uuid(p.get("UUID"))] = {
            "name": text(p.get("name")), "manufacturer": text(p.get("manufacturer")),
            "footprints": [R(x.get("footprint")) for x in personalities],
            "modes": [text(x.get("customName")) for x in personalities],
        }

    positions: dict[str, tuple[float, float]] = {}
    for stage in arr(top.get("stages")):
        for item in arr(stage.get("items")):
            if cls(item) == "LXFixtureStageItem" and (pt := _point(R(item.get("center")))):
                fixture = R(item.get("fixture"))
                if isinstance(fixture, dict):
                    positions.setdefault(uuid(fixture.get("UUID")), pt)

    universes = []
    for u in arr(top.get("universes")):
        if cls(u) != "LXDMXUniverse":
            continue  # skips Lightkey's own Hue universe and its stored bridge key
        plugin, port = R(u.get("plugInID")), R(u.get("portID")) or 0
        protocol = {SACN_PLUGIN: "sACN", ARTNET_PLUGIN: "Art-Net"}.get(plugin, text(u.get("lastKnownDeviceName")) or "DMX")
        number = port + 1 if plugin == SACN_PLUGIN else port  # sACN universes start at 1, Art-Net at 0
        fixtures = []
        for fx in arr(u.get("fixtures")):
            prof = profiles.get(uuid(fx.get("fixtureProfileUUID")), {})
            mode = R(fx.get("personalityIndex")) or 0
            footprints = prof.get("footprints") or []
            footprint = footprints[mode] if mode < len(footprints) else None
            pos = positions.get(uuid(fx.get("UUID")))
            fixtures.append({
                "name": text(fx.get("shortName")), "profile": prof.get("name", ""),
                "manufacturer": prof.get("manufacturer", ""),
                "address": (R(fx.get("address")) or 0) + 1, "footprint": footprint,
                "x": pos[0] if pos else None, "y": pos[1] if pos else None,
            })
        fixtures.sort(key=lambda f: f["address"])
        universes.append({"label": text(u.get("label")), "index": R(u.get("index")), "protocol": protocol,
                          "number": number, "device": text(u.get("lastKnownDeviceName")), "fixtures": fixtures})
    return {"path": str(path), "name": Path(path).stem, "universes": universes}


def match(project: dict, universe: int, lights: list[dict], footprint: int = 3) -> dict:
    """Pair the relay's lights (by DMX address) with the Lightkey fixtures on the relay's universe."""
    candidates = [u for u in project["universes"] if u["protocol"] == "sACN" and u["number"] == universe]
    guessed = False
    if not candidates:
        candidates = [u for u in project["universes"] if u["protocol"] == "sACN"]
        guessed = bool(candidates)
    if not candidates:
        return {"universe": None, "lights": {}, "unmatched": [], "issues": ["No sACN universe in this project"]}
    uni = candidates[0]
    by_address = {f["address"]: f for f in uni["fixtures"]}
    used, out, issues = set(), {}, []
    for light in lights:
        f = by_address.get(light["address"])
        if f:
            used.add(f["address"])
            note = None if f["footprint"] in (None, footprint) else f"{f['footprint']} channels"
            out[light["fixture"]] = {**f, "note": note}
    unmatched = [f for f in uni["fixtures"] if f["address"] not in used]
    # overlapping fixtures in Lightkey
    last_end, last = 0, None
    for f in uni["fixtures"]:
        if f["address"] <= last_end and last:
            issues.append(f"{last['name']} and {f['name']} overlap")
        last_end, last = f["address"] + (f["footprint"] or 1) - 1, f
    if guessed:
        issues.append(f"Lightkey's sACN universe is {uni['number']}, the relay listens on {universe}")
    return {"universe": {k: uni[k] for k in ("label", "protocol", "number", "index", "device")},
            "lights": out, "unmatched": unmatched, "issues": issues}
