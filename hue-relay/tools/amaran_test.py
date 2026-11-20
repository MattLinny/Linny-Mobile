"""Drive an amaran light over Bluetooth directly, without the relay (for checking a new light or setup).

Run from Terminal (it needs Bluetooth permission), with the amaran Desktop app quit:

    .venv/bin/python tools/amaran_test.py status          # ask the light for its state
    .venv/bin/python tools/amaran_test.py demo            # brightness and colour-temperature steps, then restore
    .venv/bin/python tools/amaran_test.py cct 5600 50     # kelvin, percent
    .venv/bin/python tools/amaran_test.py on|off
"""

from __future__ import annotations

import asyncio
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from bleak import BleakClient, BleakScanner  # noqa: E402

from hue_relay.amaran import (DATA_IN, DATA_OUT, GROUP_ALL, PROVISIONER, PROXY_SERVICE, SRC, Mesh, _be,  # noqa: E402
                              _mesh_keys, _Seq, amaran_fixtures, t_cct, t_onoff, t_status)

SEQ_FILE = Path.home() / "Library/Application Support/Hue Relay/amaran-seq.json"


async def main(argv: list[str]) -> None:
    cmd = argv[0] if argv else "status"
    fixtures = amaran_fixtures()
    if not fixtures:
        sys.exit("No lights in the amaran app.")
    dst = fixtures[0]["node"]
    print(f"Target: {fixtures[0]['name']} (node {dst})")
    mesh = Mesh(*_mesh_keys(), _Seq(SEQ_FILE))
    replies: asyncio.Queue = asyncio.Queue()
    loop = asyncio.get_running_loop()
    mesh.on_status = lambda src, st: loop.call_soon_threadsafe(replies.put_nowait, (src, st, time.monotonic()))

    found = {}
    def seen(dev, adv):
        sd = adv.service_data.get(PROXY_SERVICE)
        if sd and sd[0] == 0 and sd[1:9] == mesh.netid:
            found.setdefault("dev", dev)
    async with BleakScanner(seen, service_uuids=[PROXY_SERVICE]):
        for _ in range(75):
            if found:
                break
            await asyncio.sleep(0.2)
    if not found:
        sys.exit("Light not found. Is it on, in range, and the amaran app quit?")
    t0 = time.monotonic()
    async with BleakClient(found["dev"]) as client:
        print(f"Connected in {time.monotonic() - t0:.1f}s")
        await client.start_notify(DATA_OUT, lambda _c, d: mesh.notify(bytes(d)))
        write = lambda pdu: client.write_gatt_char(DATA_IN, pdu, response=False)  # noqa: E731
        await asyncio.sleep(1)
        await write(mesh.config_pdu(0x00, b"\x00"))
        await asyncio.sleep(0.5)
        await write(mesh.config_pdu(0x01, b"".join(_be(a, 2) for a in (SRC, PROVISIONER, 0xFFFF, GROUP_ALL))))
        await asyncio.sleep(0.3)

        async def send(payload: bytes) -> None:
            await write(mesh.access_pdu(dst, payload))
            await asyncio.sleep(0.04)

        async def status():
            while not replies.empty():
                replies.get_nowait()
            t = time.monotonic()
            await send(t_status())
            try:
                while True:
                    src, st, at = await asyncio.wait_for(replies.get(), 2)
                    if src == dst and st:
                        return st, round((at - t) * 1000)
            except asyncio.TimeoutError:
                return None, None

        before, ms = await status()
        print(f"Status: {before} ({ms} ms)" if before else "Status: no reply")
        if cmd in ("on", "off"):
            await send(t_onoff(cmd == "on"))
        elif cmd == "cct":
            await send(t_cct(int(argv[1]), float(argv[2]) * 10))
        elif cmd == "demo":
            await send(t_onoff(True))
            for k, pct in ((3200, 10), (3200, 40), (3200, 70), (4300, 70), (5600, 70), (5600, 25)):
                print(f"  {k} K at {pct}%")
                await send(t_cct(k, pct * 10))
                await asyncio.sleep(1.5)
            if before and before.get("mode") == "cct":
                await send(t_cct(before["kelvin"], before["intensity"], before["gm"]))
                if not before["on"]:
                    await send(t_onoff(False))
        if cmd != "status":
            await asyncio.sleep(0.5)
            after, _ = await status()
            print(f"Status now: {after}")


if __name__ == "__main__":
    asyncio.run(main(sys.argv[1:]))
