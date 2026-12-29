import struct
import time

import pytest

from hue_relay.dmx import DmxStore, build_artnet, parse_artnet, parse_sacn
from hue_relay.mapping import Mapping
from hue_relay.stream import build_frame

AREA = "12345678-1234-1234-1234-123456789abc"


def test_artnet_round_trip():
    data = bytes(range(10))
    assert parse_artnet(build_artnet(3, data)) == (3, data)
    assert parse_artnet(build_artnet(0x0102, data)) == (0x0102, data)


def test_artnet_ignores_other_packets():
    assert parse_artnet(b"Art-Net\x00" + (0x2000).to_bytes(2, "little") + bytes(20)) is None  # ArtPoll
    assert parse_artnet(b"garbage") is None


def sacn_packet(universe: int, data: bytes, start_code: int = 0, seq: int = 0, options: int = 0,
                cid: bytes = bytes(16), priority: int = 100) -> bytes:
    pkt = bytearray(126 + len(data))
    pkt[0:2] = (0x0010).to_bytes(2, "big")
    pkt[4:16] = b"ASC-E1.17\x00\x00\x00"
    pkt[18:22] = (4).to_bytes(4, "big")  # root vector
    pkt[40:44] = (2).to_bytes(4, "big")  # framing vector
    pkt[22:38], pkt[108], pkt[111], pkt[112] = cid, priority, seq, options
    pkt[113:115] = universe.to_bytes(2, "big")
    pkt[123:125] = (len(data) + 1).to_bytes(2, "big")
    pkt[125] = start_code
    pkt[126:] = data
    return bytes(pkt)


def test_sacn_parse():
    assert parse_sacn(sacn_packet(7, b"\x01\x02\x03")) == (7, b"\x01\x02\x03")
    assert parse_sacn(sacn_packet(7, b"\x01", start_code=0xCC)) is None
    assert parse_sacn(b"short") is None


def test_frame_layout():
    frame = build_frame(AREA, {1: (0xFFFF, 0, 0x1234), 0: (1, 2, 3)}, sequence=9)
    assert frame[:9] == b"HueStream"
    assert frame[9:16] == bytes([2, 0, 9, 0, 0, 0, 0])
    assert frame[16:52] == AREA.encode()
    assert len(frame) == 52 + 2 * 7
    assert frame[52:59] == struct.pack(">BHHH", 0, 1, 2, 3)  # sorted by channel
    assert frame[59:66] == struct.pack(">BHHH", 1, 0xFFFF, 0, 0x1234)


def test_frame_rejects_too_many_channels():
    with pytest.raises(ValueError):
        build_frame(AREA, {i: (0, 0, 0) for i in range(21)})


def store_with(universe: int, data: bytes) -> DmxStore:
    store = DmxStore()
    store.update(universe, data)
    return store


def test_mapping_rgb_patch_order():
    m = Mapping(universe=2, first_address=4, channels=(5, 3))  # light 0 at DMX 4-6 -> Hue ch 5
    dmx = bytes(3) + bytes([255, 0, 128]) + bytes([0, 255, 0])
    out = m.frame(store_with(2, dmx))
    assert out[5] == (65535, 0, round(65535 * 128 / 255))
    assert out[3] == (0, 65535, 0)


def test_mapping_gamma():
    m = Mapping(channels=(0,), gamma=2.0)
    assert m.frame(store_with(0, bytes([128, 0, 255])))[0] == (round(65535 * (128 / 255) ** 2), 0, 65535)


def test_mapping_no_signal_is_dark_then_holds_or_blackouts():
    empty = DmxStore()
    assert Mapping(channels=(0,)).frame(empty) == {0: (0, 0, 0)}

    store = store_with(0, bytes([255, 255, 255]))
    hold = Mapping(channels=(0,), signal_timeout_s=0.05)
    assert hold.frame(store)[0] == (65535,) * 3
    time.sleep(0.1)
    assert hold.frame(store)[0] == (65535,) * 3  # holds the last look when the signal drops

    blackout = Mapping(channels=(0,), signal_timeout_s=0.05, on_signal_loss="blackout")
    time.sleep(0.1)
    assert blackout.frame(store)[0] == (0, 0, 0)


def test_old_single_bridge_config_still_loads(tmp_path):
    from hue_relay import config
    p = tmp_path / "old.toml"
    p.write_text('[bridge]\nip = "1.2.3.4"\napp_key = "k"\nclient_key = "00"\narea_id = "a"\n'
                 '[mapping]\nuniverse = 1\nchannels = [3, 1]\n')
    cfg = config.load(p)
    assert [(b.ip, b.channels) for b in cfg.bridges] == [("1.2.3.4", [3, 1])]
    assert cfg.universe == 1


def test_config_round_trips_two_bridges_and_offsets_the_patch(tmp_path):
    from hue_relay import config
    cfg = config.Config(first_address=4, bridges=[
        config.BridgeConfig("1.1.1.1", "k1", "aa", "area1", list(range(10))),
        config.BridgeConfig("2.2.2.2", "k2", "bb", "area2", [2, 0, 1]),
    ])
    p = tmp_path / "c.toml"
    config.save(cfg, p)
    back = config.load(p)
    assert back.bridges == cfg.bridges
    assert [m.first_address for m in back.mappings()] == [4, 34]
    assert back.light_count == 13 and back.required_addresses() == 42


def test_dashboard_snapshot_and_identify(tmp_path):
    from hue_relay import config as cfgmod
    from hue_relay.dashboard import Live
    from hue_relay.dmx import DmxStore

    cfg = cfgmod.Config(bridges=[cfgmod.BridgeConfig(ip="10.0.0.2", app_key="k", client_key="00" * 16,
                                                     area_id="a", channels=[3, 1])], universe=1)
    store = DmxStore()
    store.update(1, bytes([10, 20, 30, 40, 50, 60]))
    live = Live(cfg, tmp_path / "hue-relay.toml", store)
    snap = live.snapshot()
    lights = snap["bridges"][0]["lights"]
    assert [(l["fixture"], l["address"], l["channel"], l["rgb"]) for l in lights] == [
        (1, 1, 3, [10, 20, 30]), (2, 4, 1, [40, 50, 60])]
    assert snap["input"]["universes"] == {} or "1" in snap["input"]["universes"]

    live.identify(0, 1)
    assert live.snapshot()["bridges"][0]["lights"][1]["identifying"]
    assert live.frame(0)[1] in ((65535, 65535, 65535), (0, 0, 0))

    live.set_order(0, [1, 3])
    assert cfgmod.load(tmp_path / "hue-relay.toml").bridges[0].channels == [1, 3]
    assert live.frame(0)[1][0] == round(65535 * 10 / 255) or live.snapshot()["bridges"][0]["lights"][0]["identifying"]


def test_lightkey_match_pairs_by_address_and_flags_problems():
    from hue_relay import lightkey

    fx = lambda name, addr, fp=3: {"name": name, "profile": "Hue Bulb", "address": addr, "footprint": fp,
                                   "x": 0.0, "y": 0.0}
    project = {"name": "Show", "path": "/x.lightkeyproj", "universes": [
        {"label": "Stage", "protocol": "Art-Net", "number": 0, "index": 0, "device": "", "fixtures": [fx("S1", 1, 16)]},
        {"label": "Hue", "protocol": "sACN", "number": 1, "index": 1, "device": "",
         "fixtures": [fx("B1", 1), fx("B2", 4, 6), fx("B3", 7), fx("B4", 13)]},
    ]}
    lights = [{"fixture": 1, "address": 1}, {"fixture": 2, "address": 4}, {"fixture": 3, "address": 10}]
    m = lightkey.match(project, 1, lights)
    assert m["universe"]["label"] == "Hue"
    assert {k: v["name"] for k, v in m["lights"].items()} == {1: "B1", 2: "B2"}
    assert m["lights"][2]["note"] == "6 channels"
    assert [f["name"] for f in m["unmatched"]] == ["B3", "B4"]
    assert any("overlap" in i for i in m["issues"])  # B2 (4-9) runs into B3 at 7

    other = lightkey.match(project, 5, lights)
    assert any("relay listens on 5" in i for i in other["issues"])


def test_hue_xy_to_rgb_primaries():
    from hue_relay.dashboard import xy_to_rgb
    r, g, b = xy_to_rgb(0.6915, 0.3083)
    assert r == 255 and g < 60 and b < 60
    r, g, b = xy_to_rgb(0.1532, 0.0475)
    assert b == 255 and r < 120 and g < 60


def test_sixteen_bit_mapping():
    from hue_relay.dmx import DmxStore
    from hue_relay.mapping import Mapping
    store = DmxStore()
    data = bytearray(512)
    data[0:6] = bytes([0x12, 0x34, 0xFF, 0xFF, 0x00, 0x01])   # light 1: R, R fine, G, G fine, B, B fine
    data[6:12] = bytes([0x80, 0x00, 0, 0, 0, 0])             # light 2 starts 6 addresses later
    store.update(1, bytes(data))
    m = Mapping(universe=1, first_address=1, channels=(4, 7), layout="rgb16")
    assert m.frame(store) == {4: (0x1234, 0xFFFF, 0x0001), 7: (0x8000, 0, 0)}
    assert m.required_addresses() == 12


def test_config_channels_per_light(tmp_path):
    from hue_relay import config as cfgmod
    path = tmp_path / "hue-relay.toml"
    cfg = cfgmod.Config(universe=1, layout="rgb16", bridges=[cfgmod.BridgeConfig(ip="1.2.3.4", channels=[0, 1])] * 2)
    cfgmod.save(cfg, path)
    back = cfgmod.load(path)
    assert back.layout == "rgb16" and back.footprint == 6
    assert [m.first_address for m in back.mappings()] == [1, 13]
    assert back.required_addresses() == 24


def test_store_follows_one_sender_per_universe(monkeypatch):
    from hue_relay import dmx
    clock = [100.0]
    monkeypatch.setattr(dmx.time, "monotonic", lambda: clock[0])
    store = dmx.DmxStore()
    store.update(1, b"\x10", source="10.0.0.113", name="OLA Server")
    store.update(1, b"\x99", source="10.0.0.238", name="OLA Server")  # a second Lightkey: ignored
    assert store.get(1)[0] == 0x10
    assert [(x["source"], x["following"]) for x in store.senders(1)] == [("10.0.0.113", True), ("10.0.0.238", False)]
    clock[0] += 3  # the first one went quiet: the other takes over
    store.update(1, b"\x99", source="10.0.0.238")
    assert store.get(1)[0] == 0x99
    assert [x["source"] for x in store.senders(1)] == ["10.0.0.238"]
    store.update(1, b"\x55", source="10.0.0.5", priority=150)  # higher sACN priority wins straight away
    assert store.get(1)[0] == 0x55


def test_dimmer_rgb_ct_layout():
    from hue_relay.dmx import DmxStore
    from hue_relay.mapping import Mapping, display_rgb
    store = DmxStore()
    data = bytearray(512)
    data[0:6] = bytes([0x80, 0x00, 0, 85, 255, 1])      # half dimmer, Lightkey's blue, 2000 K
    data[6:12] = bytes([0xFF, 0xFF, 255, 255, 255, 1])  # full white at 2000 K: warm
    data[12:18] = bytes([0xFF, 0xFF, 255, 255, 255, 255])  # full white at 6500 K: near neutral
    store.update(1, bytes(data))
    out = Mapping(universe=1, channels=(0, 1, 2), layout="dim_rgb_ct").frame(store)
    half = 0x8000 / 65535
    assert out[0] == (0, round(65535 * half * 85 / 255), round(65535 * half))  # a saturated colour ignores temperature
    r, g, b = out[1]
    assert r == 65535 and b < g < r * 0.7  # amber
    assert min(out[2]) > 60000
    data[12:18] = bytes([0xFF, 0xFF, 255, 255, 255, 0])  # temperature off: white exactly as sent
    store.update(1, bytes(data))
    assert Mapping(universe=1, channels=(0, 1, 2), layout="dim_rgb_ct").frame(store)[2] == (65535, 65535, 65535)
    assert display_rgb(bytes(data), 1, "dim_rgb_ct") == [0, 43, 128]


def test_old_channels_per_light_setting_still_loads(tmp_path):
    from hue_relay import config as cfgmod
    path = tmp_path / "hue-relay.toml"
    path.write_text("[mapping]\nuniverse = 1\nchannels_per_light = 6\n")
    assert cfgmod.load(path).layout == "rgb16"


def test_bookmark_path_finds_existing_file(tmp_path):
    from hue_relay import lightkey
    proj = tmp_path / "Sunday Mornings.lightkeyproj"
    proj.write_bytes(b"")
    path = str(proj).encode()
    # a length byte that happens to be printable sits right before the path in real bookmarks
    data = b"book\x00\x00" + bytes([0x2F]) + b"A" + path + b"\x00file:///\x00"
    assert lightkey._bookmark_path(data) == str(proj)
    assert lightkey._bookmark_path(b"/nope/missing.lightkeyproj") is None


def test_own_addresses_and_follow_on(tmp_path):
    from hue_relay import config as cfgmod
    from hue_relay.dmx import DmxStore
    cfg = cfgmod.Config(universe=1, first_address=1, layout="rgb", bridges=[
        cfgmod.BridgeConfig(ip="a", channels=[0, 1, 2], addresses={1: 101}),
        cfgmod.BridgeConfig(ip="b", channels=[5, 6])])
    # bulb 2 has its own address; bulb 3 and the next bridge follow on from it
    assert cfg.light_addresses() == [[1, 101, 104], [107, 110]]
    assert cfg.required_addresses() == 112 and cfg.address_issues() == {}
    path = tmp_path / "c.toml"
    cfgmod.save(cfg, path)
    back = cfgmod.load(path)
    assert back.bridges[0].addresses == {1: 101} and back.light_addresses() == cfg.light_addresses()
    store = DmxStore()
    data = bytearray(512); data[100:103] = b"\xff\x00\x00"
    store.update(1, bytes(data))
    assert back.mappings()[0].frame(store)[1] == (65535, 0, 0)
    cfg.bridges[1].addresses = {6: 103}  # 103-105 overlaps bulb 3 at 104-106
    assert cfg.address_issues()[(1, 6)] == "Overlaps another bulb"
    cfg.bridges[1].addresses = {6: 511}
    assert cfg.address_issues()[(1, 6)] == "Past address 512"
