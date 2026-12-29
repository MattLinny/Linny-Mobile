"""What happens when something goes wrong: bridges, networks, settings, the app itself."""

import http.client
import io
import json
import os
import signal
import socket
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request

import pytest

from hue_relay import config as cfgmod
from hue_relay import dashboard, dmx, hue_rest, stream
from hue_relay.config import BridgeConfig, Config
from hue_relay.mapping import Mapping
from test_units import sacn_packet


class FakeRest:
    """A bridge's REST side. `active` is what it says about the area: True, False, or an error to raise."""
    ip, app_key, client_key = "10.0.0.9", "key", "00"

    def __init__(self, start=None, active=True):
        self.start, self.active, self.starts = start, active, 0

    def set_streaming(self, area_id, on, timeout=10):
        if on:
            self.starts += 1
            if isinstance(self.start, Exception):
                raise self.start

    def area_active(self, area_id):
        if isinstance(self.active, Exception):
            raise self.active
        return self.active


class FakeDtls:
    def __init__(self, *args):
        self.closed = False

    def connect(self): pass
    def send(self, data): pass
    def poll(self): pass
    def close(self): pass


def wait_for(check, seconds=5.0):
    end = time.monotonic() + seconds
    while time.monotonic() < end:
        if check():
            return True
        time.sleep(0.01)
    return False


@pytest.fixture
def run_streamer(monkeypatch):
    monkeypatch.setattr(stream, "DtlsPskClient", FakeDtls)
    started = []

    def start(bridge, **kwargs):
        s = stream.HueStreamer(bridge, "a", lambda: {0: (1, 2, 3)}, **kwargs)
        s.CHECK_S = 0.02
        stop = threading.Event()
        t = threading.Thread(target=s.run, args=(stop,))
        t.start()
        started.append((stop, t))
        return s, t
    yield start
    for stop, t in started:
        stop.set()
        t.join(timeout=5)


class Waits(threading.Event):
    """A stop event that records how long the streamer wants to wait, without waiting."""

    def __init__(self, n):
        super().__init__()
        self.n, self.waits = n, []

    def wait(self, timeout=None):
        self.waits.append(timeout)
        if len(self.waits) >= self.n:
            self.set()
        return self.is_set()


# --- streaming ---

@pytest.mark.parametrize("oddity", [ValueError("not json"), http.client.IncompleteRead(b""), KeyError("data")])
def test_an_odd_reply_never_ends_a_bridge(oddity):
    bridge, stop = FakeRest(start=oddity), Waits(4)
    stream.HueStreamer(bridge, "a", dict).run(stop)
    assert bridge.starts == 4


def test_retries_are_quick_again_after_a_steady_session():
    s, stop = stream.HueStreamer(FakeRest(), "a", dict), Waits(5)
    lengths = iter([0, 0, 0, 3600, 0])  # the fourth session ran for an hour

    def session(_stop):
        s._connected_at = time.monotonic() - next(lengths)
        raise stream.DtlsError("dropped")
    s._session = session
    s.run(stop)
    assert stop.waits == [1, 2, 4, 1, 2]


def test_restarts_when_the_bridge_stops_playing(run_streamer):
    bridge = FakeRest()
    s, _ = run_streamer(bridge)
    assert wait_for(lambda: s.healthy is True) and bridge.starts == 1
    bridge.active = False
    assert wait_for(lambda: bridge.starts >= 2)


def test_never_playing_is_shown_but_does_not_loop(run_streamer):
    bridge = FakeRest(active=False)
    s, _ = run_streamer(bridge)
    assert wait_for(lambda: s.healthy is False)
    time.sleep(0.2)
    assert bridge.starts == 1


def test_a_silent_bridge_is_shown_but_the_stream_goes_on(run_streamer):
    bridge = FakeRest(active=hue_rest.HueError("cannot reach bridge"))
    s, _ = run_streamer(bridge)
    assert wait_for(lambda: s.healthy is False)
    n = s.frames_sent
    assert wait_for(lambda: s.frames_sent > n + 3) and bridge.starts == 1
    bridge.active = True
    assert wait_for(lambda: s.healthy is True)


def test_fps_is_zero_when_the_bridge_is_not_playing(tmp_path):
    cfg = Config(universe=1, bridges=[BridgeConfig("10.0.0.9", "k", "00", "a", [0])])
    live = dashboard.Live(cfg, tmp_path / "c.toml", dmx.DmxStore())
    s = stream.HueStreamer(FakeRest(), "a", dict)
    live.streamers, live._fps = [s], (time.monotonic() - 1, [0], [0])
    s.frames_sent, s.healthy = 50, False
    b = live.snapshot()["bridges"][0]
    assert b["fps"] == 0 and b["stalled"]


# --- a bridge that moved ---

def test_finds_a_bridge_at_its_new_address(tmp_path, monkeypatch):
    ids = {"10.0.0.7": "other", "10.0.0.8": "abc"}
    monkeypatch.setattr(hue_rest, "discover_bridges", lambda cloud=True: list(ids))
    monkeypatch.setattr(hue_rest, "bridge_identity", lambda ip: {"bridge_id": ids[ip]})
    path = tmp_path / "c.toml"
    cfg = Config(universe=1, bridges=[BridgeConfig("10.0.0.2", "k", "00", "a", [0], bridge_id="abc")])
    live = dashboard.Live(cfg, path, dmx.DmxStore())
    s, stop = stream.HueStreamer(live.bridges[0], "a", dict, relocate=lambda: live.relocate(0)), Waits(3)
    tried = []

    def session(_stop):
        tried.append(live.bridges[0].ip)
        raise hue_rest.HueError("cannot reach bridge")
    s._session = session
    s.run(stop)
    assert tried == ["10.0.0.2"] * 3 + ["10.0.0.8"]
    assert cfgmod.load(path).bridges[0].ip == "10.0.0.8"


# --- DMX input ---

@pytest.fixture
def receiver():
    store = dmx.DmxStore()
    return store, dmx._Receiver(store, None, dmx.parse_sacn, dmx.sacn_source)


def test_artnet_and_sacn_from_one_mac_do_not_mix(receiver):
    store, sacn = receiver
    sacn._handle(sacn_packet(1, b"\x10", seq=1), "10.0.0.5")
    dmx._Receiver(store, None, dmx.parse_artnet)._handle(dmx.build_artnet(1, b"\x99"), "10.0.0.5")
    sacn._handle(sacn_packet(1, b"\x55", seq=1, cid=b"another program!"), "10.0.0.5")
    assert store.get(1)[0] == 0x10
    assert [x["source"] for x in store.senders(1)] == ["10.0.0.5"] * 3


def test_late_and_duplicate_packets_are_dropped(receiver):
    store, rx = receiver
    for seq, value in ((254, 1), (255, 2), (0, 3), (255, 2), (254, 1)):  # the last two came the slow way round
        rx._handle(sacn_packet(1, bytes([value]), seq=seq), "10.0.0.5")
    assert store.get(1)[0] == 3
    rx._handle(sacn_packet(1, b"\x09", seq=100), "10.0.0.5")  # a sender that started over
    assert store.get(1)[0] == 9


def test_a_sender_that_never_counts_still_works(receiver):
    store, rx = receiver
    for value in (1, 2, 3):
        rx._handle(sacn_packet(1, bytes([value]), seq=0), "10.0.0.5")
    assert store.get(1)[0] == 3


def test_a_sender_that_says_goodbye_is_replaced_at_once(receiver):
    store, rx = receiver
    rx._handle(sacn_packet(1, b"\x10", seq=1), "10.0.0.5")
    rx._handle(sacn_packet(1, b"\x00", seq=2, options=0x40), "10.0.0.5")
    assert store.get(1)[0] == 0x10  # its goodbye packet isn't a look
    rx._handle(sacn_packet(1, b"\x20", seq=1), "10.0.0.6")
    assert store.get(1)[0] == 0x20


def test_signal_loss_is_per_universe(monkeypatch):
    clock = [100.0]
    monkeypatch.setattr(dmx.time, "monotonic", lambda: clock[0])
    store = dmx.DmxStore()
    store.update(1, b"\xff\xff\xff")
    clock[0] += 60
    store.update(2, b"\x00")
    assert Mapping(1, 1, (0,), on_signal_loss="blackout").frame(store) == {0: (0, 0, 0)}
    assert store.age(1) == 60 and store.age(2) == 0 and store.age(3) is None


def test_sacn_keeps_trying_until_there_is_a_network(monkeypatch):
    network, calls = [False], []
    monkeypatch.setattr(dmx, "_join", lambda sock, u, rejoin=False: calls.append(u) or network[0])
    monkeypatch.setattr(dmx._SacnReceiver, "JOIN_S", 0.05)
    store = dmx.DmxStore()
    rx = dmx.start_sacn(store, [7], "127.0.0.1", 0)
    try:
        assert wait_for(lambda: len(calls) >= 3) and store.problem == "No network"
        network[0] = True
        assert wait_for(lambda: store.problem is None)
    finally:
        rx.stop()


def test_a_busy_dmx_port_is_tried_again():
    attempts, store = [], dmx.DmxStore()

    def opener():
        attempts.append(1)
        if len(attempts) < 2:
            raise OSError(48, "Address already in use")
        return dmx._udp_socket("127.0.0.1", 0)
    rx = dmx._Receiver(store, opener, dmx.parse_artnet)
    rx.start()
    try:
        assert wait_for(lambda: rx._sock is not None and rx.is_alive())
    finally:
        rx.stop()


@pytest.mark.skipif(sys.platform != "darwin", reason="macOS multicast options")
def test_sacn_arrives_over_multicast():
    store = dmx.DmxStore()
    rx = dmx.start_sacn(store, [63123], port=0)
    port, tx = rx._sock.getsockname()[1], socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        def heard():
            try:
                tx.sendto(sacn_packet(63123, b"\x42"), ("239.255.246.147", port))
            except OSError:
                pytest.skip("no network")
            return store.get(63123) is not None
        assert wait_for(heard)
    finally:
        rx.stop()


# --- settings ---

def test_app_key_stays_out_of_error_messages(monkeypatch):
    def busy(*args, **kwargs):
        raise urllib.error.HTTPError("u", 503, "busy", {}, io.BytesIO(b"busy"))
    monkeypatch.setattr(urllib.request, "urlopen", busy)
    with pytest.raises(hue_rest.HueError) as err:
        hue_rest.HueBridge("10.0.0.9", "SECRETKEY")._request("GET", "/api/SECRETKEY/config")
    assert "SECRETKEY" not in str(err.value) and "503" in str(err.value)


def test_half_paired_bridge_survives_a_save(tmp_path):
    path = tmp_path / "c.toml"
    cfgmod.save(Config(bridges=[BridgeConfig("1.1.1.1", "k1", "aa", "", []), BridgeConfig("2.2.2.2", "k2", "bb", "a", [0])]), path)
    cfg = cfgmod.load(path)
    cfg.set_aside_pending()
    assert [b.ip for b in cfg.bridges] == ["2.2.2.2"]
    cfgmod.save(cfg, path)
    assert {(b.ip, b.app_key) for b in cfgmod.load(path).bridges} == {("1.1.1.1", "k1"), ("2.2.2.2", "k2")}


def test_an_interrupted_save_leaves_the_old_settings(tmp_path, monkeypatch):
    path = tmp_path / "c.toml"
    cfgmod.save(Config(universe=5), path)

    def crash(*args):
        raise KeyboardInterrupt
    monkeypatch.setattr(cfgmod.os, "fsync", crash)
    with pytest.raises(KeyboardInterrupt):
        cfgmod.save(Config(universe=9), path)
    assert cfgmod.load(path).universe == 5
    assert path.stat().st_mode & 0o777 == 0o600


def test_settings_with_an_amaran_light_still_load(tmp_path):
    path = tmp_path / "c.toml"
    path.write_text('[mapping]\nuniverse = 1\n[[amaran]]\nname = "Key"\nnode = 2\naddress = 201\n')
    assert cfgmod.load(path).universe == 1


# --- the relay as a program ---

def free_port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def state(port):
    try:
        return json.load(urllib.request.urlopen(f"http://127.0.0.1:{port}/api/state", timeout=2))
    except OSError:
        return None


def relay_args(path, port):
    return [sys.executable, "-m", "hue_relay", "-c", str(path), "run", "--dashboard-port", str(port)]


def quiet_config(**kwargs):
    return Config(universe=63124, sacn=True, artnet=False, sacn_universes=[63124], **kwargs)


def test_starts_with_a_bulb_past_512_and_only_once(tmp_path):
    path, port = tmp_path / "c.toml", free_port()
    cfgmod.save(quiet_config(first_address=510, bridges=[BridgeConfig("127.0.0.1", "k", "00", "a", [0, 1])]), path)
    p = subprocess.Popen(relay_args(path, port), stderr=subprocess.DEVNULL)
    try:
        assert wait_for(lambda: state(port), 10)
        assert [l["address_issue"] for l in state(port)["bridges"][0]["lights"]] == [None, "Past address 512"]
        second = subprocess.run(relay_args(path, port), capture_output=True, text=True, timeout=20)
        assert second.returncode != 0 and "already running" in second.stderr
    finally:
        p.terminate()
        p.wait(timeout=10)


def test_relay_stops_when_the_app_dies(tmp_path):
    path, port = tmp_path / "c.toml", free_port()
    cfgmod.save(quiet_config(), path)
    app = subprocess.Popen([sys.executable, "-c",
                            f"import subprocess,sys,time; p=subprocess.Popen({relay_args(path, port)!r}); print(p.pid,flush=True); time.sleep(60)"],
                           env={**os.environ, "HUE_RELAY_APP": "1"}, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True)
    pid = int(app.stdout.readline())
    try:
        assert wait_for(lambda: state(port), 10)
        app.send_signal(signal.SIGKILL)
        app.wait()
        assert wait_for(lambda: state(port) is None, 10)
    finally:
        try:
            os.kill(pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
