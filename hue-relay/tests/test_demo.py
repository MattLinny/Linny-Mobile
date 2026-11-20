import json
import threading
import urllib.request

import pytest

from hue_relay import dashboard
from hue_relay.demo import NORMAL_EXIT, DemoLive


def test_demo_snapshot_matches_lightkey_and_takes_edits():
    live = DemoLive()
    s = live.snapshot()
    assert s["demo"] is True
    assert [len(b["lights"]) for b in s["bridges"]] == [10, 10]
    first = s["bridges"][0]["lights"][0]
    assert first["lightkey"]["name"] == "B1" and first["address"] == 1
    assert [f["name"] for f in s["lightkey"]["unmatched"]] == ["B21", "B22", "B23", "B24"]
    assert all(len(f["rgb"]) == 3 and max(f["rgb"]) > 0 for f in s["lightkey"]["unmatched"])  # the show plays there too

    live.rename(0, "10.0.0.201-dev-0", "Pulpit")
    live.set_order(0, [1, 0, *range(2, 10)])
    lights = live.snapshot()["bridges"][0]["lights"]
    assert lights[1]["names"] == ["Pulpit"] and lights[1]["fixture"] == 2

    with pytest.raises(ValueError):
        live.switch_mode(False)  # not started by the app


def test_demo_served_by_the_dashboard(monkeypatch):
    monkeypatch.setenv("HUE_RELAY_APP", "1")
    stop = threading.Event()
    live = DemoLive(stop)
    server = dashboard.serve(live, 0, stop)
    port = server.server_address[1]
    try:
        state = json.load(urllib.request.urlopen(f"http://127.0.0.1:{port}/api/state"))
        assert state["can_switch"] and state["lights"] == 20
        req = urllib.request.Request(f"http://127.0.0.1:{port}/api/mode", data=b'{"demo": false}',
                                     headers={"X-Hue-Relay": "1", "Content-Type": "application/json"})
        urllib.request.urlopen(req)
        assert stop.wait(2) and live.exit_code == NORMAL_EXIT
    finally:
        stop.set()
