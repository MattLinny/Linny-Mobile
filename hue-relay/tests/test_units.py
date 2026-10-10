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


def sacn_packet(universe: int, data: bytes, start_code: int = 0) -> bytes:
    pkt = bytearray(126 + len(data))
    pkt[0:2] = (0x0010).to_bytes(2, "big")
    pkt[4:16] = b"ASC-E1.17\x00\x00\x00"
    pkt[18:22] = (4).to_bytes(4, "big")  # root vector
    pkt[40:44] = (2).to_bytes(4, "big")  # framing vector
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
