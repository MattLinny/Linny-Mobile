import json
import threading
import urllib.request

from hue_relay import amaran, dashboard
from hue_relay import config as cfgmod
from hue_relay.demo import DemoLive
from hue_relay.dmx import DmxStore

h = bytes.fromhex


def test_mesh_key_derivation_matches_the_spec_samples():
    assert amaran.s1(b"test").hex() == "b73cefbd641ef2ea598c2b6efb62f79c"
    nid, enc, priv = amaran.k2(h("7dd7364cd842ad18c17c2b820c84c3d6"))
    assert (nid, enc.hex(), priv.hex()) == (0x68, "0953fa93e7caac9638f58820220a398e", "8b84eedec100067d670971dd2aa700cf")
    assert amaran.k3(h("f7a2a44f8e8a8029064f173ddc1e2b00")).hex() == "ff046958233db014"
    assert amaran.k4(h("3216d1509884b533248541792b877f98")) == 0x38


def test_telink_payloads():
    assert amaran.t_onoff(True).hex() == "8d00000000000000018c"   # the amaran apps' own wake / sleep bytes
    assert amaran.t_onoff(False).hex() == "8c00000000000000008c"
    for kelvin, v in ((2700, 0), (3200, 400), (5600, 1000), (6500, 999)):
        st = amaran.t_decode(amaran.t_cct(kelvin, v))
        assert (st["mode"], st["kelvin"], st["intensity"]) == ("cct", kelvin, v)


def test_dmx_look():
    assert amaran.dmx_look(0, 128, 2700, 6500).on is False
    look = amaran.dmx_look(255, 255, 2700, 6500)
    assert (look.on, look.intensity, look.kelvin) == (True, 1000, 6500)
    assert amaran.dmx_look(128, 0, 2700, 6500).kelvin == 2700


def test_mesh_packet_round_trip(tmp_path):
    mesh = amaran.Mesh(h("7dd7364cd842ad18c17c2b820c84c3d6"), h("3216d1509884b533248541792b877f98"),
                       amaran._Seq(tmp_path / "seq.json"))
    got = []
    mesh.on_status = lambda src, st: got.append((src, st))
    mesh.notify(mesh.access_pdu(2, amaran.t_cct(4300, 650)))
    assert got == [(mesh.src, {"on": False, "mode": "cct", "intensity": 650, "kelvin": 4300, "gm": 0})]
    saved = json.loads((tmp_path / "seq.json").read_text())
    again = amaran._Seq(tmp_path / "seq.json")
    assert again.take() >= saved["seq"]  # never reuses a number after a restart
    assert again.src == mesh.src == saved["src"] and 0x7000 <= mesh.src < 0x7FF0  # this Mac's own sender address


def test_keys_copy_for_macs_without_the_amaran_app(tmp_path, monkeypatch):
    mesh = {"net_key": "00" * 16, "app_key": "11" * 16, "fixtures": [{"name": "Key", "node": 2}]}
    monkeypatch.setattr(amaran, "KEYS_PATH", tmp_path / "amaran-mesh.json")
    monkeypatch.setattr(amaran, "_read_db", lambda: mesh)
    monkeypatch.setattr(amaran, "_db_path", lambda: "amaran.db")
    assert amaran._mesh_keys() == (bytes(16), b"\x11" * 16)
    assert (tmp_path / "amaran-mesh.json").stat().st_mode & 0o777 == 0o600
    monkeypatch.setattr(amaran, "_read_db", lambda: None)  # another Mac: only the copied file
    monkeypatch.setattr(amaran, "_db_path", lambda: None)
    assert amaran._mesh_keys() == (bytes(16), b"\x11" * 16)
    assert amaran.amaran_fixtures() == [{"name": "Key", "node": 2}] and amaran.mesh_source() == "saved copy"


def test_config_round_trip(tmp_path):
    path = tmp_path / "hue-relay.toml"
    cfg = cfgmod.Config(universe=1, amaran=[cfgmod.AmaranConfig(name="Key Light", node=2, address=61)])
    cfgmod.save(cfg, path)
    back = cfgmod.load(path)
    assert back.amaran == cfg.amaran
    assert back.next_free_address() == 63


def test_live_follows_dmx_and_claims_its_lightkey_fixture(tmp_path):
    cfg = cfgmod.Config(universe=1, amaran=[cfgmod.AmaranConfig(name="Key", node=2, address=10)])
    store = DmxStore()
    live = dashboard.Live(cfg, tmp_path / "hue-relay.toml", store)
    assert live._amaran_look(0) is None  # nothing received yet: hold
    data = bytearray(512)
    data[9], data[10] = 255, 0
    store.update(1, bytes(data))
    look = live._amaran_look(0)
    assert (look.on, look.intensity, look.kelvin) == (True, 1000, 2700)
    fixtures = [{"name": "Key", "address": 10, "x": 0, "y": 0}, {"name": "B1", "address": 1}]
    snap = [{"address": 10, "lightkey": None}]
    assert dashboard.claim_amaran(snap, fixtures) == [{"name": "B1", "address": 1}]
    assert snap[0]["lightkey"]["name"] == "Key"


def test_demo_has_an_amaran_key_light():
    live = DemoLive()
    s = live.snapshot()
    assert [a["name"] for a in s["amaran"]] == ["Key Light"]
    assert s["amaran"][0]["lightkey"]["name"] == "Key"
    assert [f["name"] for f in s["lightkey"]["unmatched"]] == ["B21", "B22", "B23", "B24"]
    live.amaran_add(4)
    assert [a["name"] for a in live.snapshot()["amaran"]] == ["Key Light", "Back Light"]


def test_amaran_endpoints(tmp_path):
    stop = threading.Event()
    path = tmp_path / "hue-relay.toml"
    cfg = cfgmod.Config(universe=1, amaran=[cfgmod.AmaranConfig(name="Key", node=2, address=10)])
    live = dashboard.Live(cfg, path, DmxStore(), stop)
    server = dashboard.serve(live, 0, stop)
    port = server.server_address[1]
    try:
        req = urllib.request.Request(f"http://127.0.0.1:{port}/api/amaran-patch", data=b'{"index": 0, "address": 20}',
                                     headers={"X-Hue-Relay": "1", "Content-Type": "application/json"})
        urllib.request.urlopen(req)
        assert cfgmod.load(path).amaran[0].address == 20
        state = json.load(urllib.request.urlopen(f"http://127.0.0.1:{port}/api/state"))
        assert state["amaran"][0]["address"] == 20 and state["amaran"][0]["state"] == "starting"
    finally:
        stop.set()
