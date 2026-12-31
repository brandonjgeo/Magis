# Magis: developer guide

How to run Magis from source, test it, build the installers, and use it from Python or another agent. For what the app does, see the [user guide](user-guide.md).

**Contents:** [Prerequisites](#prerequisites) · [Run it](#run-it) · [Tests and the sample project](#tests-and-the-sample-project) · [Windows release](#windows-release) · [macOS build](#macos-build) · [magis: Magis in Python](#magis-magis-in-python) · [Magis as an MCP server](#magis-as-an-mcp-server) · [Third-party licenses](#third-party-licenses)

## Prerequisites

* [pixi](https://pixi.sh) (installs Python, GDAL and the rest from conda-forge on first run)
* Node.js 20 or later
* Rust (stable) and WebView2 (preinstalled on Windows 11) for the desktop shell

## Run it

Desktop app (Tauri starts Vite and the engine for you):

```powershell
cd app; npm install; npx tauri dev
```

Pass a project to open it at start: `npx tauri dev -- -- "..\samples\Cedar Creek\Cedar Creek floodplain.magis"`.
The shell finds the engine in `engine/` during development. Set `MAGIS_PYTHON` to use a Python of your own instead of pixi, or `MAGIS_ENGINE_DIR` to point at another engine folder.

Browser development (faster reloads, no Rust build):

```powershell
cd engine; pixi run demo
```

```powershell
cd app; npm run dev
```

Then open http://localhost:1420. `pixi run demo` serves the engine on http://127.0.0.1:8765 with the sample project open; `pixi run http` starts with an empty project. In the browser the file pickers are an in-app browser of the engine's file system.

Check the shell and engine bridge without the UI:

```powershell
cd app\src-tauri; cargo build; .\target\debug\magis.exe --smoke
```

## Tests and the sample project

```powershell
cd engine; pixi run test
```

```powershell
cd engine; pixi run sample "..\samples\Cedar Creek"
```

`pixi run sample` builds the Cedar Creek sample: a small floodplain project in NAD83 / Texas Central (ftUS) with parcels, a creek, a floodplain, contours, a lidar DEM, an ortho, a 1962 plat scan with control points, a file geodatabase, shapefiles, a CSV, a locator and a toolbox. `pixi run demo` opens it from `samples/Cedar Creek`. Magis Enterprise has its own tests: `cd enterprise; npm test`.

## Windows release

A Windows release build: `cd app; npm run release`. It regenerates THIRD_PARTY_NOTICES.md, makes the setup program and an MSI, plus `Uninstall Magis Desktop.exe` beside the setup program, which finds Magis on the computer (from either installer) and starts its uninstaller. The setup program also adds an "Uninstall Magis" shortcut to the Start menu, and uninstalling removes the desktop and Start menu shortcuts. The installer bundles the engine source and its pixi manifest; the first start solves the Python environment, so the target computer needs pixi.

The setup program has a **Magis Enterprise** page after the files are installed:

* **Install Magis Enterprise on this computer** (off by default) keeps the local portal and adds a **Magis Enterprise** shortcut to the Start menu, with a green icon. The shortcut runs `magis.exe --enterprise`, which opens the portal in its own window with its own green taskbar button. The portal runs while that window is open and stops when you close it. Its accounts and content are kept in `%USERPROFILE%\.magis\enterprise`. It needs Node.js; when the computer has none, Magis gets it through pixi the first time. Unticked, the portal's files are removed again.
* **Put a Magis Enterprise shortcut on the desktop** (on when you install it).

The same portal can be opened from Magis: **Profile → Magis Enterprise on this computer**. Running setup again changes the choice, and uninstalling removes both shortcuts. The MSI has no such page. Use the setup program, or `magis.exe --enterprise`, for the local portal.

## macOS build

On a Mac with Apple Silicon (M1 or later, macOS 11+), `bash app/scripts/build-macos.sh` makes `Magis Desktop.app` and a `.dmg` in `app/src-tauri/target/aarch64-apple-darwin/release/bundle/`. It needs the Xcode command line tools, Rust and Node.js, and the target computer needs pixi (`curl -fsSL https://pixi.sh/install.sh | sh`), as on Windows. The engine's Python and GDAL aren't built in: on first start the engine is copied to `~/Library/Application Support/com.magis.desktop/engine`, because the app itself can't be written to, and pixi installs its environment there. Updates keep that environment unless `pixi.lock` changed. Set `APPLE_SIGNING_IDENTITY` (and `APPLE_ID`, `APPLE_PASSWORD`, `APPLE_TEAM_ID` to notarize) to sign it for other Macs; otherwise it's ad-hoc signed, and another Mac opens it the first time with right-click → **Open**. Magis Enterprise on a Mac: `open -a "Magis" --args --enterprise`; saved AI keys go in the login Keychain.

## magis: Magis in Python

`magis` is a Python library for everything Magis desktop analyses and processes and everything Magis Enterprise administers. It ships with the engine; use the engine's environment (`cd engine; pixi run python`, or `pixi shell`).

```python
import magis as gp

p = gp.open_project(r"C:\GIS Projects\Cedar Creek\Cedar Creek floodplain.magis")
p.layers                                              # [<Layer 'Parcels' (vector, polygon, 73 features)>, ...]
buf = gp.buffer("Cedar Creek", distance=500, unit="feet")
near = gp.clip("Parcels", buf.output)                 # Layers, names, paths or GeoDataFrames
near.read().head()                                    # a GeoDataFrame
gp.raster.slope("Lidar DEM, 1 m")                     # tools by Toolbox category
gp.summary_statistics("Parcels", field="acres").table # a pandas DataFrame
p.save()                                              # opens in Magis with the new layers
```

* **Tools**: every Toolbox tool are functions (`gp.buffer`, `gp.zonal_statistics`...). They are made from the same definitions as the Toolbox dialogs, so they have the same parameters and defaults, real signatures and docstrings (`help(gp.buffer)`). They also come by category: `gp.analysis`, `gp.raster`, `gp.data`, `gp.stats`, `gp.network`, `gp.imagery`, `gp.carto`, `gp.lidar`, `gp.grass`. `gp.tools()` lists them, and each run returns a `Result` (`.summary`, `.outputs`, `.table`, `.read()`).
* **Projects**: `gp.Project.open/new`, `.layers`, `p["Parcels"]`, `.add(path)`, `.read(layer)`, `.write(gdf, name)`, `.run(tool, **params)`, `.history`, `.script()`, `.undo()`, `.save()`, `.package(out)`. Results go to the project's `results.gpkg`, exactly as in the app.
* **Every other desktop action**: `p.desktop` has the actions Magis's interface uses, by area: `layer`, `select`, `edit`, `catalog`, `layout`, `raster`, `web`, `team` and more (`p.desktop.layer.table(id=...)`, `p.desktop.select.set(...)`, `p.desktop.undo()`). `gp.desktop.methods()` lists all of them.
* **Coordinate systems**: `gp.crs.search("texas central")`, `.info`, `.compound`, `.transformations`.
* **Teams**: `gp.teams.folder(path)` for a shared-folder team, then `.share(p, ...)`, `.share_changes(p, note)`, `.done(p)`, `.open(id, edit=True)`, `.versions(id)`, `.download(id, to, version)`.
* **Magis Enterprise**: `ent = gp.Enterprise(url, "admin")` asks for the password, which is never stored. A token also works (`token=` or `MAGIS_TOKEN`). Then `ent.org` / `update_org`, `stats`, `activity`, `ent.users` (create, set_role, disable, reset_password, delete with transfer), `ent.teams` (create, add_members, remove_members, content), `ent.items` (search, create, share, transfer, copy, delete), `ent.layers.publish(gdf, title)` / `.read` / `.replace`, `ent.projects` (versions, download, stop_editing), and `publish_github`. `gp.enterprise.serve()` runs the local portal from Python.

History's **Save as script** writes magis scripts, so any session reruns outside the app. Scripts written for the older `magis_engine.api` still run.

From the command line: `pixi run magis tools raster`, `pixi run magis help buffer`, `pixi run magis run buffer --project P.magis input="Cedar Creek" distance=100`, `pixi run magis script P.magis`, `pixi run magis crs texas central`, `pixi run magis enterprise http://localhost:8790 admin users`, and `pixi run magis serve`.

## Magis as an MCP server

The engine's tools are also an MCP server over stdio, so other agents can drive Magis. For Claude Code:

```powershell
claude mcp add magis -- pixi run --manifest-path C:\path\to\Magis\engine\pixi.toml mcp
```

or in Claude Desktop's `claude_desktop_config.json`:

```json
{ "mcpServers": { "magis": { "command": "pixi", "args": ["run", "--manifest-path", "C:\\path\\to\\Magis\\engine\\pixi.toml", "mcp"] } } }
```

Tools that change data are marked in their descriptions; outputs always go to new layers in the project's `results.gpkg`.

## Third-party licenses

Magis is built on open source components (GDAL, PROJ, GEOS, MapLibre, React, Tauri and many more), each under its own license. [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) lists them and reproduces the license texts of everything shipped in the installer. Regenerate it with `npm run notices` in `app/`; `npm run release` does this before every build. The installer includes LICENSE, NOTICE and the notices file and shows the license during setup, and **About Magis** in the profile menu shows the license notice.

GRASS GIS (GPL-2.0-or-later, by the GRASS Development Team) is not bundled: it is downloaded only when you install it from the Toolbox, and Magis runs it as a separate program. The one Magis file that runs inside GRASS, `engine/magis_engine/grass_session.py`, imports GRASS's Python library and so stays GPL-2.0-or-later, like GRASS.

The Python geoprocessing environment is installed by pixi from conda-forge on first run, under each package's own license; Magis does not ship it. A few of those libraries are GPL or LGPL (for example lzo and librttopo, used inside GDAL and SpatiaLite, and GEOS under LGPL). That is fine for using and sharing Magis as it is. If you build and distribute your own bundle that includes that environment, follow those packages' licenses for the parts they cover.
