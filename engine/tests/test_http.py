"""The engine's HTTP mode (pixi run http, for the browser dev build) answers only pages on this computer."""
from __future__ import annotations

import http.client
import json
import socket
import threading
import time

import pytest

from magis_engine import rpc


@pytest.fixture(scope="module")
def port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        p = s.getsockname()[1]
    threading.Thread(target=rpc.serve_http, args=(p,), daemon=True).start()
    for _ in range(50):
        try:
            socket.create_connection(("127.0.0.1", p), timeout=0.2).close()
            break
        except OSError:
            time.sleep(0.1)
    return p


def post(port, headers, body=b'{"jsonrpc": "2.0", "id": 1, "method": "engine.info", "params": {}}'):
    c = http.client.HTTPConnection("127.0.0.1", port, timeout=10)
    h = {"Content-Type": "application/json", **headers}
    c.putrequest("POST", "/rpc", skip_host="Host" in h)
    for k, v in h.items():
        c.putheader(k, v)
    c.putheader("Content-Length", str(len(body)))
    c.endheaders(body)
    r = c.getresponse()
    return r.status, r.getheader("Access-Control-Allow-Origin"), r.read()


def test_tools_and_the_dev_server_are_answered(port):
    status, _, body = post(port, {})                                  # curl, scripts: no Origin
    assert status == 200 and "result" in json.loads(body)
    status, allow, _ = post(port, {"Origin": "http://localhost:1420"})  # the app's dev server
    assert status == 200 and allow == "http://localhost:1420"


def test_other_websites_are_refused(port):
    assert post(port, {"Origin": "https://example.com"})[0] == 403
    assert post(port, {"Origin": "http://localhost.example.com"})[0] == 403
    # DNS rebinding: a site's own name pointed at 127.0.0.1
    assert post(port, {"Host": f"evil.example:{port}"})[0] == 403


def test_only_json_is_accepted(port):
    # a form or text/plain post skips the browser's CORS check, so it is refused outright
    assert post(port, {"Content-Type": "text/plain"})[0] == 415
    assert post(port, {}, body=b"not json")[0] == 400
