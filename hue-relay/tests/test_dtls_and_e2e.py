"""DTLS client and full relay path, with `openssl s_server` standing in for the Hue bridge."""

import shutil
import socket
import struct
import subprocess
import threading
import time

import pytest

from hue_relay.dmx import DmxStore, build_artnet, start_artnet
from hue_relay.dtls_psk import DtlsError, DtlsPskClient
from hue_relay.mapping import Mapping
from hue_relay.stream import HueStreamer

pytestmark = pytest.mark.skipif(shutil.which("openssl") is None, reason="needs the openssl CLI")

PSK = bytes(range(16))
IDENTITY = b"test-application-key"
AREA = "12345678-1234-1234-1234-123456789abc"


def free_udp_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


class FakeBridge:
    """An OpenSSL DTLS-PSK server; whatever the client sends ends up in stdout."""

    def __init__(self, extra=(), psk=PSK):
        self.port = free_udp_port()
        self.proc = subprocess.Popen(
            ["openssl", "s_server", "-dtls1_2", "-accept", str(self.port), "-nocert", "-quiet",
             "-psk", psk.hex(), "-psk_identity", IDENTITY.decode(),
             "-cipher", "PSK-AES128-GCM-SHA256", *extra],
            # s_server ends the session when stdin hits EOF, so keep a pipe open
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
        time.sleep(0.5)

    def received(self) -> bytes:
        time.sleep(0.3)
        self.proc.terminate()
        return self.proc.communicate(timeout=5)[0]


@pytest.mark.parametrize("extra", [(), ("-listen",)], ids=["no-cookie", "cookie-exchange"])
def test_handshake_and_data(extra):
    bridge = FakeBridge(extra)
    client = DtlsPskClient("127.0.0.1", bridge.port, IDENTITY, PSK)
    client.connect()
    client.send(b"hello bridge")
    client.close()
    assert bridge.received() == b"hello bridge"


def test_wrong_psk_fails_cleanly():
    bridge = FakeBridge()
    client = DtlsPskClient("127.0.0.1", bridge.port, IDENTITY, bytes(16), handshake_timeout=3)
    with pytest.raises(DtlsError):
        client.connect()
    bridge.received()


class StubBridge:
    ip, app_key, client_key = "127.0.0.1", IDENTITY.decode(), PSK.hex()

    def set_streaming(self, area_id, active, timeout=10):
        pass

    def area_active(self, area_id):
        return True


def test_artnet_to_hue_stream_end_to_end():
    fake = FakeBridge()
    store = DmxStore()
    artnet_port = free_udp_port()
    receiver = start_artnet(store, "127.0.0.1", artnet_port)
    mapping = Mapping(universe=0, first_address=1, channels=(4, 2, 7))
    streamer = HueStreamer(StubBridge(), AREA, lambda: mapping.frame(store), fps=50, port=fake.port)
    stop = threading.Event()
    thread = threading.Thread(target=streamer.run, args=(stop,))
    thread.start()

    lightkey = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)  # plays the part of Lightkey
    dmx = bytes([255, 0, 0,  0, 255, 0,  0, 0, 255])
    deadline = time.monotonic() + 5
    while streamer.frames_sent < 10 and time.monotonic() < deadline:
        lightkey.sendto(build_artnet(0, dmx), ("127.0.0.1", artnet_port))
        time.sleep(0.02)
    stop.set()
    thread.join(timeout=5)
    receiver.stop()

    data = fake.received()
    frames = [data[i:i + 52 + 3 * 7] for i in range(0, len(data) - 72, 52 + 3 * 7)]
    assert frames, "bridge received no frames"
    last = frames[-1]
    assert last[:9] == b"HueStream" and last[16:52] == AREA.encode()
    channels = {last[52 + 7 * i]: struct.unpack(">HHH", last[53 + 7 * i:59 + 7 * i]) for i in range(3)}
    assert channels == {4: (65535, 0, 0), 2: (0, 65535, 0), 7: (0, 0, 65535)}


def _last_frame(data: bytes, n_channels: int) -> dict[int, tuple[int, int, int]]:
    size = 52 + 7 * n_channels
    frames = [data[i:i + size] for i in range(0, len(data) - size + 1, size)]
    assert frames, "bridge received no frames"
    last = frames[-1]
    assert last[:9] == b"HueStream"
    return {last[52 + 7 * i]: struct.unpack(">HHH", last[53 + 7 * i:59 + 7 * i]) for i in range(n_channels)}


def test_two_bridges_each_get_their_half_of_the_patch():
    from hue_relay.config import BridgeConfig, Config

    cfg = Config(universe=0, bridges=[BridgeConfig(ip="a", channels=[0, 1]), BridgeConfig(ip="b", channels=[0, 1])])
    fakes = [FakeBridge(), FakeBridge()]
    store = DmxStore()
    artnet_port = free_udp_port()
    receiver = start_artnet(store, "127.0.0.1", artnet_port)
    stop = threading.Event()
    streamers, threads = [], []
    for fake, mapping in zip(fakes, cfg.mappings()):
        s = HueStreamer(StubBridge(), AREA, lambda m=mapping: m.frame(store), fps=50, port=fake.port)
        t = threading.Thread(target=s.run, args=(stop,))
        t.start()
        streamers.append(s)
        threads.append(t)

    lightkey = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    # lights 1-2 go to bridge a, lights 3-4 to bridge b
    dmx = bytes([255, 0, 0,  0, 255, 0,  0, 0, 255,  255, 255, 255])
    deadline = time.monotonic() + 5
    while min(s.frames_sent for s in streamers) < 10 and time.monotonic() < deadline:
        lightkey.sendto(build_artnet(0, dmx), ("127.0.0.1", artnet_port))
        time.sleep(0.02)
    stop.set()
    for t in threads:
        t.join(timeout=5)
    receiver.stop()

    assert _last_frame(fakes[0].received(), 2) == {0: (65535, 0, 0), 1: (0, 65535, 0)}
    assert _last_frame(fakes[1].received(), 2) == {0: (0, 0, 65535), 1: (65535, 65535, 65535)}
