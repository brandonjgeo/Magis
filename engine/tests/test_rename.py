"""Files and settings from before the rename (when Magis was called GIS Pro) keep working."""
from __future__ import annotations

import os
import shutil
from pathlib import Path

import pytest

from magis_engine import project
from magis_engine.sample_data import build
from magis_engine.workspace import Workspace


@pytest.fixture(scope="module")
def sample(tmp_path_factory):
    os.environ["MAGIS_CONFIG"] = str(tmp_path_factory.mktemp("cfg"))
    project.CONFIG_DIR = Path(os.environ["MAGIS_CONFIG"])
    return build(tmp_path_factory.mktemp("Cedar Creek"))


def test_old_project_file_opens(sample, tmp_path):
    old = tmp_path / "Old" / "Old.gispro"
    old.parent.mkdir()
    shutil.copyfile(sample, old)
    ws = Workspace(str(old.parent))
    project.open_project(ws, str(old))
    assert ws.layers and ws.project_path == str(old)
    # saving keeps its name: a .gispro stays a .gispro
    assert project.save(ws) == str(old)


def test_old_package_unpacks(sample, tmp_path):
    ws = Workspace(str(Path(sample).parent))
    project.open_project(ws, str(sample))
    pkg = Path(project.package(ws, str(tmp_path / "p.magisx"))["path"])
    # a package whose project is still a .gispro file, in a .gisprox
    folder = tmp_path / "unpacked"
    shutil.unpack_archive(pkg, folder, "zip")
    for f in folder.glob("*.magis"):
        f.rename(f.with_suffix(".gispro"))
    old = shutil.make_archive(str(tmp_path / "old"), "zip", folder)
    old = Path(old).rename(tmp_path / "old.gisprox")
    assert project.is_package(old)
    path = project.unpack(str(old), str(tmp_path / "again"))
    assert path.endswith(".gispro")
    ws2 = Workspace(str(Path(path).parent))
    project.open_project(ws2, path)
    assert len(ws2.layers) == len(ws.layers)


def test_settings_folder_falls_back_to_the_old_one(tmp_path, monkeypatch):
    monkeypatch.delenv("MAGIS_CONFIG", raising=False)
    monkeypatch.delenv("GISPRO_CONFIG", raising=False)
    monkeypatch.setattr(Path, "home", lambda: tmp_path)
    assert project._config_dir() == tmp_path / ".magis"           # a new install
    (tmp_path / ".gispro").mkdir()
    assert project._config_dir() == tmp_path / ".gispro"          # an earlier version's settings
    (tmp_path / ".magis").mkdir()
    assert project._config_dir() == tmp_path / ".magis"           # once there's a .magis, it wins
    monkeypatch.setenv("GISPRO_CONFIG", str(tmp_path / "elsewhere"))
    assert project._config_dir() == tmp_path / "elsewhere"         # the old variable still works
