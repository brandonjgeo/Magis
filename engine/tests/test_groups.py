"""Group layers: create, reorder in and out, hide, ungroup, undo, and save/open."""
import os
from pathlib import Path

import pytest

from magis_engine import project, rpc
from magis_engine.workspace import Layer, Workspace


@pytest.fixture(autouse=True)
def _scratch_config(tmp_path, monkeypatch):
    """Saving a project adds it to the recent list: keep that out of the real settings."""
    monkeypatch.setenv("MAGIS_CONFIG", str(tmp_path / "cfg"))
    monkeypatch.setattr(project, "CONFIG_DIR", Path(tmp_path / "cfg"))


def _ws(tmp_path):
    rpc.WS = Workspace(tmp_path)
    for i in "abcde":
        rpc.WS.layers.append(Layer(id=i, name=i.upper(), kind="vector", source=str(tmp_path / f"{i}.gpkg"), geometry="point"))
    return rpc.WS


def order(ws):
    return "".join(l.id for l in ws.layers)


def test_group_keeps_members_together(tmp_path):
    ws = _ws(tmp_path)
    s = rpc.group_create(["b", "d"], "Roads")
    gid = s["group"]
    assert order(ws) == "abdce"
    assert [g["name"] for g in s["groups"]] == ["Roads"]
    assert {l.id for l in ws.layers if l.group == gid} == {"b", "d"}
    # a reorder that splits the group puts it back together at its topmost layer
    rpc.layer_reorder(list("bacde"))
    assert order(ws) == "bdace"
    # moving c into the group, and b out
    rpc.layer_reorder(list("bdcae"), groups={"c": gid, "b": None})
    assert [l.id for l in ws.layers if l.group == gid] == ["d", "c"]
    rpc.group_update(gid, visible=False, name="Streets")
    assert ws.groups[0]["visible"] is False and ws.groups[0]["name"] == "Streets"
    rpc.group_ungroup(gid)
    assert all(l.group is None for l in ws.layers) and rpc.state()["groups"] == []
    ws.undo()
    assert [l.id for l in ws.layers if l.group == gid] == ["d", "c"]


def test_groups_save_and_open(tmp_path):
    from magis_engine import project
    ws = _ws(tmp_path)
    gid = rpc.group_create(["a", "c"], "Water")["group"]
    path = project.save(ws, str(tmp_path / "g.magis"))
    ws2 = Workspace(tmp_path)
    project.open_project(ws2, path)
    assert [g["name"] for g in ws2.groups] == ["Water"]
    assert [l.id for l in ws2.layers if l.group == gid] == ["a", "c"]


def test_remove_group_and_undo(tmp_path):
    ws = _ws(tmp_path)
    gid = rpc.group_create(["c", "d"])["group"]
    rpc.group_remove(gid)
    assert order(ws) == "abe"
    ws.undo()
    assert order(ws) == "abcde" and [l.id for l in ws.layers if l.group == gid] == ["c", "d"]
