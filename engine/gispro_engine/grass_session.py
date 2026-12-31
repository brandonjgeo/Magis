# SPDX-License-Identifier: GPL-2.0-or-later
"""Runs inside a GRASS GIS session (grass --tmp-project ... --exec python grass_session.py job.json).

This file imports GRASS's own Python library (grass.script), so it is licensed like GRASS: GPL-2.0-or-later.
It is the only GRASS-side code in GIS Pro. The rest of the engine starts GRASS as a separate program and
exchanges files with it; it does not import or link GRASS.
"""
import json, sys
import grass.script as gs
job = json.load(open(sys.argv[1], encoding="utf-8"))
for name, inp in job["inputs"].items():
    if inp["kind"] == "raster":
        gs.run_command("r.import", input=inp["path"], output=name, resample="bilinear", overwrite=True, quiet=True)
    else:
        gs.run_command("v.import", input=inp["path"], layer=inp.get("layer") or None, output=name, overwrite=True, quiet=True)
if job.get("region"):
    gs.run_command("g.region", raster=job["region"])
elif job.get("vregion"):
    gs.run_command("g.region", vector=job["vregion"], res=job.get("res") or None)
for st in job["steps"]:
    print("GISPRO_STEP " + st["module"], flush=True)
    gs.run_command(st["module"], overwrite=True, **{k: v for k, v in st.get("params", {}).items() if k != "flags"},
                   flags=st.get("params", {}).get("flags", ""))
for name, out in job["outputs"].items():
    if out["kind"] == "raster":
        gs.run_command("r.out.gdal", input=name, output=out["path"], format="GTiff", createopt="COMPRESS=DEFLATE,TILED=YES",
                       flags="c", overwrite=True, quiet=True)
    else:
        # drop zero-length lines and duplicate pieces, which other software can't read
        if out.get("type") not in ("point", "area"):
            gs.run_command("v.clean", input=name, output=name + "_x", tool="rmline,rmdupl", overwrite=True, quiet=True)
            gs.run_command("g.rename", vector=(name + "_x", name), overwrite=True, quiet=True)
        gs.run_command("v.out.ogr", input=name, output=out["path"], format="GPKG", output_layer=name,
                       type=out.get("type") or "auto", overwrite=True, quiet=True)
print("GISPRO_DONE", flush=True)
