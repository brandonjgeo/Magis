"""Magis desktop <-> Magis Enterprise, against a real portal server (needs Node.js)."""
from __future__ import annotations

import json
import urllib.error
import os
import shutil
import socket
import subprocess
import time
import urllib.request
from pathlib import Path

import pytest

from magis_engine import portal, project
from magis_engine.registry import ToolError
from magis_engine.sample_data import build
from magis_engine.workspace import Workspace

ROOT = Path(__file__).resolve().parents[2]
NODE = shutil.which("node") or (r"C:\Program Files\nodejs\node.exe" if Path(r"C:\Program Files\nodejs\node.exe").exists() else None)
pytestmark = pytest.mark.skipif(not NODE or not (ROOT / "enterprise" / "server" / "server.mjs").exists(), reason="needs Node.js and the enterprise folder")
PW = "desktop-test-pass"


def _post(url, body, token=None):
    h = {"Content-Type": "application/json"}
    if token:
        h["Authorization"] = f"Bearer {token}"
    with urllib.request.urlopen(urllib.request.Request(url, json.dumps(body).encode(), h, method="POST"), timeout=20) as r:
        return json.loads(r.read())


@pytest.fixture(scope="module")
def server(tmp_path_factory):
    os.environ["MAGIS_CONFIG"] = str(tmp_path_factory.mktemp("pcfg"))
    project.CONFIG_DIR = Path(os.environ["MAGIS_CONFIG"])
    s = socket.socket(); s.bind(("127.0.0.1", 0)); port = s.getsockname()[1]; s.close()
    data = tmp_path_factory.mktemp("portal-data")
    p = subprocess.Popen([NODE, str(ROOT / "enterprise" / "server" / "server.mjs"), "--port", str(port), "--data", str(data)],
                         stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
    base = f"http://127.0.0.1:{port}"
    for _ in range(100):
        try:
            urllib.request.urlopen(base + "/api/health", timeout=1)
            break
        except Exception:  # noqa: BLE001
            time.sleep(0.1)
    admin = _post(base + "/api/setup", {"username": "admin", "password": PW, "name": "Admin"})["token"]
    _post(base + "/api/users", {"username": "val", "password": PW, "name": "Val", "role": "viewer", "must_change_password": False}, admin)
    yield base
    p.terminate()
    p.wait(10)


@pytest.fixture()
def ws(tmp_path_factory):
    home = tmp_path_factory.mktemp("Cedar Creek")
    w = Workspace(home)
    project.open_project(w, str(build(home)))
    return w


def test_sign_in_and_roles(server):
    with pytest.raises(ToolError, match="match"):
        portal.sign_in(server, "admin", "wrong-password")
    with pytest.raises(ToolError, match="isn't a Magis Enterprise|Can't reach"):
        portal.sign_in("http://127.0.0.1:1", "admin", PW)
    st = portal.sign_in(server + "/#/home", "val", PW)
    assert st["signed_in"] and st["user"]["role"] == "viewer" and st["url"] == server
    with pytest.raises(ToolError, match="Creator"):
        portal.publish_map(Workspace(), "x")
    # the token stays in memory; only the address and username are saved
    saved = (project.CONFIG_DIR / "org.json").read_text()
    assert "token" not in saved and PW not in saved and "val" in saved
    # the portal account's name and role become the desktop profile
    me = project.org_settings()["user"]
    assert me["name"] == "Val" and me["role"] == "viewer" and me["initials"] == "V"
    portal.sign_out()
    assert not portal.status()["signed_in"]


def test_publish_map_and_add_back(server, ws):
    portal.sign_in(server, "admin", PW)
    raster = next(l for l in ws.layers if l.kind == "raster")
    ids = [ws.find("Parcels").id, ws.find("Cedar Creek").id, raster.id]
    r = portal.publish_map(ws, "Cedar Creek floodplain", access="org", layer_ids=ids, view={"center": [-97.79, 30.27], "zoom": 14})
    m = r["map"]
    assert m["type"] == "webmap" and m["access"] == "org" and "#/map/" in m["link"]
    kinds = [l["kind"] for l in m["data"]["layers"]]
    assert kinds == ["vector", "vector", "image"], r["skipped"]
    parcels = m["data"]["layers"][0]
    assert parcels["style"] == ws.find("Parcels").style  # desktop symbology carries over
    img = m["data"]["layers"][2]
    assert img["url"].startswith("api/files/") and len(img["coordinates"]) == 4
    assert -98 < img["coordinates"][0][0] < -97 and 30 < img["coordinates"][0][1] < 31
    hosted = portal.items(type="layer", mine=True)
    assert {h["title"] for h in hosted} >= {"Parcels", "Cedar Creek"}
    assert next(h for h in hosted if h["title"] == "Parcels")["layer"]["count"] == ws.find("Parcels").count

    # publishing again updates the same items instead of copying them
    portal.publish_layer(ws, ws.find("Parcels").id, access="org")
    assert len([h for h in portal.items(type="layer", mine=True) if h["title"] == "Parcels"]) == 1

    # and portal content comes back into a desktop map, with its style
    w2 = Workspace(ws.home)
    out = portal.add_item(w2, m["id"])
    names = [l["name"] for l in out["added"]]
    assert "Parcels" in names and "Cedar Creek" in names
    assert any("image layers" in s for s in out["skipped"])
    back = w2.find("Parcels")
    assert back.count == ws.find("Parcels").count and back.style == ws.find("Parcels").style
    with pytest.raises(ToolError, match="open in the portal"):
        story = portal._request("POST", "items", {"type": "story", "title": "S"})
        portal.add_item(w2, story["id"])


def test_group_layers_go_to_the_web_map_and_back(server, ws):
    portal.sign_in(server, "admin", PW)
    parcels, creek = ws.find("Parcels"), ws.find("Cedar Creek")
    saved = ([l.id for l in ws.layers], {l.id: l.group for l in ws.layers}, [dict(g) for g in ws.groups])
    try:
        ws.groups.append({"id": "gwater", "name": "Water and land", "visible": False, "open": True})
        parcels.group = creek.group = "gwater"
        ws.tidy_groups()
        m = portal.publish_map(ws, "Grouped map", layer_ids=[parcels.id, creek.id])["map"]
        assert [l.get("group") for l in m["data"]["layers"]] == ["gwater", "gwater"]
        assert m["data"]["groups"] == [{"id": "gwater", "title": "Water and land", "visible": False, "open": True}]
        w2 = Workspace(ws.home)
        portal.add_item(w2, m["id"])
        assert [g["name"] for g in w2.groups] == ["Water and land"] and w2.groups[0]["visible"] is False
        assert {l.name for l in w2.layers if l.group == w2.groups[0]["id"]} == {"Parcels", "Cedar Creek"}
    finally:
        order, member, groups = saved
        for l in ws.layers:
            l.group = member.get(l.id)
        ws.groups = groups


@pytest.fixture(scope="module")
def github(tmp_path_factory):
    """The local stand-in for the GitHub API (nothing here talks to GitHub)."""
    from magis_engine import portal_github
    s = socket.socket(); s.bind(("127.0.0.1", 0)); port = s.getsockname()[1]; s.close()
    p = subprocess.Popen([NODE, str(ROOT / "enterprise" / "server" / "test" / "mock-github.mjs"), "--port", str(port)], stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
    for _ in range(100):
        try:
            socket.create_connection(("127.0.0.1", port), 0.2).close()
            break
        except OSError:
            time.sleep(0.1)
    old = portal_github.API
    portal_github.API = f"http://127.0.0.1:{port}"
    app = tmp_path_factory.mktemp("site-app")
    (app / "index.html").write_text("<!doctype html><html><head><title>Magis</title></head></html>")
    (app / "assets").mkdir()
    (app / "assets" / "app.js").write_text("console.log(1)")
    os.environ["MAGIS_SITE_APP"] = str(app)
    yield portal_github.API
    os.environ.pop("MAGIS_SITE_APP", None)
    portal_github.API = old
    p.terminate()
    p.wait(10)


def _gh_file(api, path):
    req = urllib.request.Request(f"{api}/repos/example-org/gis/contents/{path}?ref=main", headers={"Authorization": "Bearer read-token"})
    try:
        with urllib.request.urlopen(req, timeout=10) as r:
            b = r.read()
            return b if b.startswith(b"\x89PNG") else b.decode()
    except urllib.error.HTTPError:
        return None


def test_publish_to_github_pages(github, ws):
    with pytest.raises(ToolError, match="can read"):
        portal.connect_github("example-org/gis", "read-token")
    with pytest.raises(ToolError, match="token"):
        portal.connect_github("https://github.com/example-org/gis", "", "MAGIS_TEST_MISSING_TOKEN")
    os.environ["MAGIS_TEST_GH"] = "admin-token"
    st = portal.connect_github("https://github.com/example-org/gis", token_env="MAGIS_TEST_GH")
    assert st["kind"] == "github" and st["signed_in"] and st["user"]["role"] == "admin" and st["has_site"] is False
    assert st["pages"] == "https://example-org.github.io/gis/"
    saved = (project.CONFIG_DIR / "org.json").read_text()
    assert "admin-token" not in saved and "example-org/gis" in saved
    with pytest.raises(ToolError, match="Set up the site"):
        portal.publish_layer(ws, ws.find("Parcels").id)
    st = portal.setup_site("Example GIS")
    assert st["pages_on"] and st["has_site"]
    assert 'magis-mode' in _gh_file(github, "index.html") and _gh_file(github, "assets/app.js")

    raster = next(l for l in ws.layers if l.kind == "raster")
    r = portal.publish_map(ws, "Cedar Creek floodplain", layer_ids=[ws.find("Parcels").id, ws.find("Cedar Creek").id, raster.id])
    m = r["map"]
    assert m["link"] == f"https://example-org.github.io/gis/#/map/{m['id']}"
    assert [l["kind"] for l in m["data"]["layers"]] == ["vector", "vector", "image"], r["skipped"]
    site = json.loads(_gh_file(github, "site/site.json"))
    assert site["org"]["name"] == "Example GIS"
    assert {i["title"] for i in site["items"]} >= {"Cedar Creek floodplain", "Parcels", "Cedar Creek", "Lidar DEM, 1 m"}
    assert all(i["access"] == "public" for i in site["items"])
    parcels = next(i for i in site["items"] if i["title"] == "Parcels")
    assert parcels["layer"]["count"] == ws.find("Parcels").count
    assert json.loads(_gh_file(github, f"site/layers/{parcels['id']}.geojson"))["features"]
    img = m["data"]["layers"][2]["url"]
    assert img.startswith("api/files/") and _gh_file(github, "site/files/" + img[10:]) is not None

    # nothing holding a token is committed: the token in use, or one pasted into a summary
    before = json.loads(_gh_file(github, "site/site.json"))
    with pytest.raises(ToolError, match="Nothing was published.*the key used to publish"):
        portal.publish_map(ws, "Leaky", summary="published with admin-token", layer_ids=[ws.find("Parcels").id])
    with pytest.raises(ToolError, match="an AWS access key ID"):
        portal.publish_map(ws, "Leaky", summary="key AKIA" + "Q" * 16, layer_ids=[ws.find("Parcels").id])
    after = _gh_file(github, "site/site.json")
    assert "Leaky" not in after and "admin-token" not in after and "AKIA" not in after, "the map with the secret was not committed"
    assert len(json.loads(after)["items"]) == len(before["items"])
    from magis_engine.secrets_scan import find_secrets, redact
    assert find_secrets("https://tiles.example.com/{z}/{x}/{y}.png") == []
    assert redact("bad ghp_" + "a" * 36) == "bad [hidden]"

    # publishing again updates the same layer rather than copying it
    portal.publish_layer(ws, ws.find("Parcels").id)
    site = json.loads(_gh_file(github, "site/site.json"))
    assert len([i for i in site["items"] if i["title"] == "Parcels"]) == 1

    # and the web map comes back into a desktop map
    w2 = Workspace(ws.home)
    out = portal.add_item(w2, m["id"])
    assert {"Parcels", "Cedar Creek"} <= {l["name"] for l in out["added"]}
    assert w2.find("Parcels").style == ws.find("Parcels").style
    portal.sign_out()
    assert not portal.status()["signed_in"]


def test_team_project_on_the_portal(server, ws):
    """Two creators in a team take turns editing one project on Magis Enterprise."""
    from magis_engine import teams
    admin = _post(server + "/api/auth/login", {"username": "admin", "password": PW})["token"]
    for u in ("ana", "ben"):
        _post(server + "/api/users", {"username": u, "password": PW, "name": u.title(), "role": "creator", "must_change_password": False}, admin)
    portal.sign_in(server, "ana", PW)
    assert teams.spaces()["enterprise"]["kind"] == "enterprise"
    ben_id = next(u["id"] for u in teams.EnterpriseSpace().users() if u["username"] == "ben")
    team = teams.EnterpriseSpace().create_team("Flood team", [ben_id])
    p = teams.share(ws, "enterprise", None, "Cedar Creek", "First version", teams=[team["id"]])
    assert p["version"] == 1 and p["editing"]["you"] and ws.team["editing"]
    assert [x["title"] for x in teams.EnterpriseSpace().projects(team["id"])] == ["Cedar Creek"]

    # Ben: read-only while Ana edits
    portal.sign_in(server, "ben", PW)
    ben = Workspace()
    with pytest.raises(teams.Busy) as b:
        teams.open_project(ben, "enterprise", None, p["id"], edit=True)
    assert b.value.editing["name"] == "Ana"
    teams.open_project(ben, "enterprise", None, p["id"], edit=False)
    assert len(ben.layers) == len(ws.layers) and not ben.team["editing"]

    # Ana shares a change and finishes; Ben picks it up and edits
    portal.sign_in(server, "ana", PW)
    ws.bookmarks.append({"name": "Bridge", "bounds": [-97.75, 30.26, -97.74, 30.27]})
    project.save(ws)
    assert teams.share_changes(ws, "Bridge bookmark")["version"] == 2
    teams.done(ws)
    portal.sign_in(server, "ben", PW)
    assert teams.status(ben)["newer"]
    teams.open_project(ben, "enterprise", None, p["id"], edit=True)
    assert ben.team["version"] == 2 and any(x["name"] == "Bridge" for x in ben.bookmarks)
    assert [v["v"] for v in teams.EnterpriseSpace().versions(p["id"])] == [2, 1]
    teams.done(ben)
    portal.sign_out()
