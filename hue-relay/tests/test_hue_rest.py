import pytest

from hue_relay.hue_rest import HueBridge, HueError

from fake_hue import APP_KEY, AREA_ID, CLIENT_KEY, FakeHue


@pytest.fixture
def fake(tmp_path):
    server = FakeHue(tmp_path)
    yield server
    server.close()


def test_pair_waits_for_link_button(fake):
    bridge = HueBridge("127.0.0.1", port=fake.port)
    bridge.pair(wait_s=10)
    assert (bridge.app_key, bridge.client_key) == (APP_KEY, CLIENT_KEY)
    method, path, body = fake.requests[0]
    assert (method, path, body["generateclientkey"]) == ("POST", "/api", True)
    assert len(fake.requests) == 2  # first attempt: button not pressed yet


def test_pair_times_out_without_button(tmp_path):
    fake = FakeHue(tmp_path, button_presses_needed=10**6)
    try:
        with pytest.raises(HueError, match="(?i)link button"):
            HueBridge("127.0.0.1", port=fake.port).pair(wait_s=1.5)
    finally:
        fake.close()


def test_entertainment_areas_names_channels_after_bulbs(fake):
    areas = HueBridge("127.0.0.1", APP_KEY, CLIENT_KEY, port=fake.port).entertainment_areas()
    assert [(a.id, a.name, a.status) for a in areas] == [(AREA_ID, "Stage", "inactive")]
    assert areas[0].channels == [(0, "Stage left 1"), (1, "Stage left 2")]  # sorted by channel id
    assert all(r[2] == APP_KEY for r in fake.requests if r[0] == "GET")  # app key header was sent


def test_set_streaming_start_and_stop(fake):
    bridge = HueBridge("127.0.0.1", APP_KEY, CLIENT_KEY, port=fake.port)
    bridge.set_streaming(AREA_ID, True)
    assert fake.streaming is True
    assert fake.requests[-1] == ("PUT", f"/clip/v2/resource/entertainment_configuration/{AREA_ID}",
                                 {"action": "start"})
    bridge.set_streaming(AREA_ID, False)
    assert fake.streaming is False


def test_unreachable_bridge_is_a_hue_error():
    with pytest.raises(HueError, match="cannot reach bridge"):
        HueBridge("127.0.0.1", APP_KEY, CLIENT_KEY, port=1).entertainment_areas()
