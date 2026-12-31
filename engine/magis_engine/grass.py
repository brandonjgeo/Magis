"""Running GRASS GIS modules from Magis.

GRASS is optional. The engine looks for it in this order:
  1. MAGIS_GRASS: the path of a grass executable or grass*.bat
  2. the pixi environment "grass" next to the engine (Toolbox > GRASS > Install GRASS GIS, or `pixi install -e grass`)
  3. grass on PATH, OSGeo4W, or a standalone GRASS GIS install

Every tool run is one GRASS session in a temporary project (`grass --tmp-project`): inputs are imported,
the modules run, outputs are exported to GeoTIFF or GeoPackage and added to the map. Nothing is kept in GRASS.
"""
from __future__ import annotations

import glob
import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path

from .registry import ToolError

ENGINE_DIR = Path(__file__).resolve().parents[1]

SESSION_SCRIPT = Path(__file__).with_name("grass_session.py")  # GPL-2.0-or-later, runs inside GRASS


def _pixi() -> str | None:
    return os.environ.get("PIXI_EXE") or shutil.which("pixi")


def _manifest() -> Path:
    m = os.environ.get("PIXI_PROJECT_MANIFEST")
    return Path(m) if m and Path(m).exists() else ENGINE_DIR / "pixi.toml"


def command() -> tuple[list[str], str] | None:
    """How to start GRASS here, and where it was found; None if it isn't installed."""
    own = os.environ.get("MAGIS_GRASS")
    if own and Path(own).exists():
        return [own], own
    env = _manifest().parent / ".pixi" / "envs" / "grass"
    if env.exists() and _pixi():
        return [_pixi(), "run", "--manifest-path", str(_manifest()), "-e", "grass", "grass"], "Magis's GRASS environment"
    found = shutil.which("grass")
    if found:
        return [found], found
    cands = []
    if sys.platform == "win32":
        cands += glob.glob(r"C:\OSGeo4W*\bin\grass*.bat") + glob.glob(r"C:\Program Files\GRASS GIS *\grass*.bat")
    elif sys.platform == "darwin":
        cands += glob.glob("/Applications/GRASS-*.app/Contents/Resources/bin/grass*")
    cands = sorted(cands, reverse=True)
    return ([cands[0]], cands[0]) if cands else None


def status() -> dict:
    c = command()
    if not c:
        return {"installed": False, "can_install": bool(_pixi())}
    try:
        r = subprocess.run([*c[0], "--version"], capture_output=True, text=True, timeout=120,
                           creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        ver = next((ln.strip() for ln in (r.stdout + r.stderr).splitlines() if ln.startswith("GRASS")), "GRASS GIS")
    except Exception as e:  # noqa: BLE001
        return {"installed": False, "can_install": bool(_pixi()), "error": str(e)}
    return {"installed": True, "version": ver, "source": c[1]}


def install(ctx) -> str:
    """Install GRASS into the engine's pixi environment "grass" (a few hundred MB, once)."""
    px = _pixi()
    if not px:
        raise ToolError("pixi was not found, so GRASS can't be installed from here. Install GRASS GIS from grass.osgeo.org "
                        "and set MAGIS_GRASS to its grass executable.")
    _stream(ctx, [px, "install", "--manifest-path", str(_manifest()), "-e", "grass"], "Installing GRASS GIS", 3600)
    st = status()
    if not st.get("installed"):
        raise ToolError("GRASS did not install: " + st.get("error", "unknown error"))
    return st["version"]


def _stream(ctx, cmd: list[str], what: str, timeout: float, cwd: str | None = None) -> str:
    """Run a command, report progress, honour Cancel. Returns its output."""
    p = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, encoding="utf-8", errors="replace",
                         cwd=cwd, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
    out: list[str] = []
    start = time.time()
    import threading

    def pump():
        for ln in p.stdout:  # type: ignore[union-attr]
            out.append(ln)
    t = threading.Thread(target=pump, daemon=True)
    t.start()
    pct = 5.0
    try:
        while p.poll() is None:
            if time.time() - start > timeout:
                raise ToolError(f"{what} took too long and was stopped")
            step = next((ln.split(" ", 1)[1].strip() for ln in reversed(out) if ln.startswith("MAGIS_STEP ")), "")
            ctx.progress(min(95.0, pct), f"{what}{' · ' + step if step else ''}")  # raises when the job is cancelled
            pct += (95 - pct) * 0.03
            time.sleep(0.4)
    finally:
        if p.poll() is None:  # stopped, cancelled or failed: end GRASS too
            p.kill()
            p.wait(10)
        t.join(2)
        p.stdout.close()  # type: ignore[union-attr]
    text = "".join(out)
    if p.returncode != 0:
        lines = [ln for ln in text.splitlines() if ln.strip() and "Concurrent mapset locking" not in ln]
        err = next((ln for ln in reversed(lines) if "ERROR" in ln), lines[-1] if lines else f"exit code {p.returncode}")
        raise ToolError(f"{what} failed: {err.strip()}")
    return text


def run(ctx, crs_from: str, inputs: dict, steps: list[dict], outputs: dict, region: str | None = None,
        vregion: str | None = None, res: float | None = None, title: str = "GRASS") -> dict:
    """One GRASS session. inputs/outputs map GRASS map names to {"kind": "raster"|"vector", "path", ...}."""
    c = command()
    if not c:
        raise ToolError("GRASS GIS is not installed. Run Toolbox > GRASS > Install GRASS GIS first.")
    tmp = Path(tempfile.mkdtemp(prefix="magis-grass-"))
    try:
        for name, o in outputs.items():
            if not o.get("path"):
                o["path"] = str(tmp / (name + (".tif" if o["kind"] == "raster" else ".gpkg")))
        job = {"inputs": inputs, "steps": steps, "outputs": outputs, "region": region, "vregion": vregion, "res": res}
        (tmp / "job.json").write_text(json.dumps(job), encoding="utf-8")
        shutil.copy(SESSION_SCRIPT, tmp / "grass_session.py")  # run from here: the engine folder has its own grass.py
        _stream(ctx, [*c[0], "--tmp-project", crs_from, "--exec", "python", str(tmp / "grass_session.py"), str(tmp / "job.json")],
                title, 6 * 3600, cwd=str(tmp))
        missing = [n for n, o in outputs.items() if not Path(o["path"]).exists()]
        if missing:
            raise ToolError(f"GRASS did not write {', '.join(missing)}")
        return {n: o["path"] for n, o in outputs.items()}
    finally:
        # vector outputs are read back by the caller before this folder goes; rasters were written to results/
        ctx_cleanup = getattr(ctx, "_grass_tmp", None)
        if ctx_cleanup is None:
            ctx._grass_tmp = []
        ctx._grass_tmp.append(tmp)


def cleanup(ctx) -> None:
    for t in getattr(ctx, "_grass_tmp", []):
        shutil.rmtree(t, ignore_errors=True)
