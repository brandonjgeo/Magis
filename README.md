# GIS Pro Desktop (prototype)

> **Download:** installers are attached to this repository's [Releases](https://github.com/brandonjgeo/GIS-Pro/releases), with the [release notes](release/RELEASE_NOTES.md).
>
> | System | Install | Uninstall |
> |---|---|---|
> | Windows 10 and 11 | `GIS Pro_0.1.0_x64-setup.exe` (or the `.msi`) | `Uninstall GIS Pro.exe` |
> | macOS 11+, Apple Silicon (**untested**) | `GIS Pro_0.1.0_aarch64.dmg` | `release/macos/Uninstall GIS Pro.command` |
>
> Both need [pixi](https://pixi.sh). `npm run release` (Windows) and `bash app/scripts/build-macos.sh` (on a Mac) build them into the `release` folder.

A working prototype of the GIS Pro Desktop mockup, built to `docs/architecture.md` and `docs/roadmap.md`:

| Part | Folder | What it is |
|---|---|---|
| Shell | `app/src-tauri` | Tauri 2 app in Rust. Owns the window, starts the engine, bridges JSON-RPC, native file dialogs, drag and drop, `.gispro` file association. |
| UI | `app/src` | TypeScript + React 19 + MapLibre GL 5. The light, glass-pane interface from the mockup. |
| Engine | `engine/gispro_engine` | Python 3.12 sidecar on GDAL 3.13, GeoPandas, rasterio and shapely. Speaks newline-delimited JSON-RPC 2.0 on stdio (or HTTP for browser development). 120 geoprocessing tools. |
| MCP server | `engine/gispro_engine/mcp_server.py` | The same tool registry, offered to Claude Code, Claude Desktop or any MCP client. |
| Enterprise | `enterprise` | GIS Pro Enterprise: web maps, stories, dashboards, portfolios and field apps. Runs as a public GitHub Pages site or a Node portal server with Viewer, Creator and Administrator accounts. See [enterprise/README.md](enterprise/README.md). |
| Sample | `samples/Cedar Creek` | A small floodplain project in NAD83 / Texas Central (ftUS): parcels, creek, floodplain, contours, lidar DEM, ortho, a 1962 plat scan with control points, a file geodatabase, shapefiles, a CSV, a locator and a toolbox. |

## Where it started

GIS Pro began in January 2024 as a **custom GPT**: a GIS expert assistant for ArcGIS, QGIS, Python, GDAL, PostGIS and spatial analysis. It's still in the GPT Store as [GIS Pro](https://chat.openai.com/g/g-rBNN9ZZSy-gis-pro). Through 2024 it grew with each release: more GIS libraries, better error handling, friendlier conversation starters, shorter answers when people asked for them, and an easter egg.

In December 2026 it became an open **Agent Skill** (`SKILL.md`) that worked in Claude, Claude Code, the Gemini app and other tools that read the skill format. This repository also started planning a desktop app: an AI-first GIS for the jobs people do in ArcGIS Pro and QGIS.

That plan is what's here now: **GIS Pro Desktop** and **GIS Pro Enterprise**. The original skill lives on as the desktop agent's GIS expertise, in [`engine/gispro_engine/skill/SKILL.md`](engine/gispro_engine/skill/SKILL.md).

## Prerequisites

* [pixi](https://pixi.sh) (installs Python, GDAL and the rest from conda-forge on first run)
* Node.js 20 or later
* Rust (stable) and WebView2 (preinstalled on Windows 11) for the desktop shell

## Run it

Desktop app (Tauri starts Vite and the engine for you):

```powershell
cd app; npm install; npx tauri dev
```

Pass a project to open it at start: `npx tauri dev -- -- "..\samples\Cedar Creek\Cedar Creek floodplain.gispro"`.
The shell finds the engine in `engine/` during development. Set `GISPRO_PYTHON` to use a Python of your own instead of pixi, or `GISPRO_ENGINE_DIR` to point at another engine folder.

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
cd app\src-tauri; cargo build; .\target\debug\gis-pro.exe --smoke
```

Engine tests and the sample project:

```powershell
cd engine; pixi run test
```

```powershell
cd engine; pixi run sample "..\samples\Cedar Creek"
```

**On a Mac with Apple Silicon (M1 or later, macOS 11+):** `bash app/scripts/build-macos.sh` makes `GIS Pro.app` and a `.dmg` in `app/src-tauri/target/aarch64-apple-darwin/release/bundle/`. It needs the Xcode command line tools, Rust and Node.js, and the target computer needs pixi (`curl -fsSL https://pixi.sh/install.sh | sh`), as on Windows. The engine's Python and GDAL aren't built in: on first start the engine is copied to `~/Library/Application Support/com.gispro.desktop/engine`, because the app itself can't be written to, and pixi installs its environment there. Updates keep that environment unless `pixi.lock` changed. Set `APPLE_SIGNING_IDENTITY` (and `APPLE_ID`, `APPLE_PASSWORD`, `APPLE_TEAM_ID` to notarize) to sign it for other Macs; otherwise it's ad-hoc signed, and another Mac opens it the first time with right-click → **Open**. GIS Pro Enterprise on a Mac: `open -a "GIS Pro" --args --enterprise`; saved AI keys go in the login Keychain.

A Windows release build: `cd app; npm run release`. It regenerates THIRD_PARTY_NOTICES.md, makes the setup program and an MSI, plus `Uninstall GIS Pro.exe` beside the setup program, which finds GIS Pro on the computer (from either installer) and starts its uninstaller. The setup program also adds an "Uninstall GIS Pro" shortcut to the Start menu, and uninstalling removes the desktop and Start menu shortcuts. The installer bundles the engine source and its pixi manifest; the first start solves the Python environment, so the target computer needs pixi.

The setup program has a **GIS Pro Enterprise** page after the files are installed:

* **Install GIS Pro Enterprise on this computer** (off by default) keeps the local portal and adds a **GIS Pro Enterprise** shortcut to the Start menu, with a green icon. The shortcut runs `gis-pro.exe --enterprise`, which opens the portal in its own window with its own green taskbar button. The portal runs while that window is open and stops when you close it. Its accounts and content are kept in `%USERPROFILE%\.gispro\enterprise`. It needs Node.js; when the computer has none, GIS Pro gets it through pixi the first time. Unticked, the portal's files are removed again.
* **Put a GIS Pro Enterprise shortcut on the desktop** (on when you install it).

The same portal can be opened from GIS Pro: **Profile → GIS Pro Enterprise on this computer**. Running setup again changes the choice, and uninstalling removes both shortcuts. The MSI has no such page. Use the setup program, or `gis-pro.exe --enterprise`, for the local portal.

GIS Pro starts on a quiet loading screen: the logo over static contour lines (`app/public/contours.svg`, traced with GDAL over a made-up landscape), and a bar that shows what the engine is doing: starting, loading your settings and tools, and opening the project. The GIS Pro Enterprise window uses the same contours in green while its portal starts.

## gpropy: GIS Pro in Python

`gpropy` is a Python library for everything GIS Pro desktop analyses and processes and everything GIS Pro Enterprise administers. It ships with the engine; use the engine's environment (`cd engine; pixi run python`, or `pixi shell`).

```python
import gpropy as gp

p = gp.open_project(r"C:\GIS Projects\Cedar Creek\Cedar Creek floodplain.gispro")
p.layers                                              # [<Layer 'Parcels' (vector, polygon, 73 features)>, ...]
buf = gp.buffer("Cedar Creek", distance=500, unit="feet")
near = gp.clip("Parcels", buf.output)                 # Layers, names, paths or GeoDataFrames
near.read().head()                                    # a GeoDataFrame
gp.raster.slope("Lidar DEM, 1 m")                     # tools by Toolbox category
gp.summary_statistics("Parcels", field="acres").table # a pandas DataFrame
p.save()                                              # opens in GIS Pro with the new layers
```

* **Tools**: all 119 Toolbox tools are functions (`gp.buffer`, `gp.zonal_statistics`...). They are made from the same definitions as the Toolbox dialogs, so they have the same parameters and defaults, real signatures and docstrings (`help(gp.buffer)`). They also come by category: `gp.analysis`, `gp.raster`, `gp.data`, `gp.stats`, `gp.network`, `gp.imagery`, `gp.carto`, `gp.lidar`, `gp.grass`. `gp.tools()` lists them, and each run returns a `Result` (`.summary`, `.outputs`, `.table`, `.read()`).
* **Projects**: `gp.Project.open/new`, `.layers`, `p["Parcels"]`, `.add(path)`, `.read(layer)`, `.write(gdf, name)`, `.run(tool, **params)`, `.history`, `.script()`, `.undo()`, `.save()`, `.package(out)`. Results go to the project's `results.gpkg`, exactly as in the app.
* **Every other desktop action**: `p.desktop` has the actions GIS Pro's interface uses, by area: `layer`, `select`, `edit`, `catalog`, `layout`, `raster`, `web`, `team` and more (`p.desktop.layer.table(id=...)`, `p.desktop.select.set(...)`, `p.desktop.undo()`). `gp.desktop.methods()` lists all of them.
* **Coordinate systems**: `gp.crs.search("texas central")`, `.info`, `.compound`, `.transformations`.
* **Teams**: `gp.teams.folder(path)` for a shared-folder team, then `.share(p, ...)`, `.share_changes(p, note)`, `.done(p)`, `.open(id, edit=True)`, `.versions(id)`, `.download(id, to, version)`.
* **GIS Pro Enterprise**: `ent = gp.Enterprise(url, "admin")` asks for the password, which is never stored. A token also works (`token=` or `GPROPY_TOKEN`). Then `ent.org` / `update_org`, `stats`, `activity`, `ent.users` (create, set_role, disable, reset_password, delete with transfer), `ent.teams` (create, add_members, remove_members, content), `ent.items` (search, create, share, transfer, copy, delete), `ent.layers.publish(gdf, title)` / `.read` / `.replace`, `ent.projects` (versions, download, stop_editing), and `publish_github`. `gp.enterprise.serve()` runs the local portal from Python.

History's **Save as script** writes gpropy scripts, so any session reruns outside the app. Scripts written for the older `gispro_engine.api` still run.

From the command line: `pixi run gpropy tools raster`, `pixi run gpropy help buffer`, `pixi run gpropy run buffer --project P.gispro input="Cedar Creek" distance=100`, `pixi run gpropy script P.gispro`, `pixi run gpropy crs texas central`, `pixi run gpropy enterprise http://localhost:8790 admin users`, and `pixi run gpropy serve`.

## The agent

The Agent pane runs GIS work for you. Describe what you need. The agent plans the steps with GIS Pro's tools and any MCP tools you connect, runs them in the engine, and reports back with charts and tables. Results arrive as new layers, every step lands in History as Python, and Undo takes steps back. By default each plan waits for **Run plan**; turn on **Carry out the whole job without asking** to let the agent go straight ahead, check each result, plan the next steps and fix failed steps on its own.

No model is chosen out of the box, and nothing leaves the computer until you pick one. Open the gear in the Agent pane and pick a provider:

* **Cloud**: Claude (Anthropic API; `claude-opus-5-5` by default, effort adjustable, structured output for the plan and server-side refusal fallback), OpenAI, Azure OpenAI and Azure AI Foundry (an API key, or a token from `az account get-access-token`), Google Gemini, Google Vertex AI (project and region, token from `gcloud auth print-access-token`), Amazon Bedrock (any model through the Converse API, with SigV4 signing from your AWS profile or environment, or a Bedrock API key), GitHub Models, Mistral, Groq, OpenRouter, xAI, DeepSeek and Together AI.
* **Local or your own server**: LM Studio, llama.cpp (`llama-server`), Ollama, vLLM, any other OpenAI-compatible server, or the **built-in planner** (no model, fully offline; it also takes over if the chosen model fails, and the reply says so).

**Setting up** takes one step for most people: choose Claude, OpenAI, Gemini or This computer, paste a key (or use one GIS Pro found in your environment or in Claude Code's sign-in), and press Connect. **Get a key** opens the provider's key page. The key is checked, then kept in memory, or in Windows Credential Manager, the macOS Keychain or the Linux Secret Service if you tick **Remember the key on this computer**; it is never written to GIS Pro's settings or projects, and **Forget the key** removes it. This computer finds Ollama, LM Studio and llama.cpp running locally and lists their models. Every other provider and setting is under **More settings**.

**Test and list models** checks the connection and reads the provider's model list.

Microsoft 365 Copilot and GitHub Copilot don't let other apps call their models. To use the same models, connect Azure OpenAI or GitHub Models above; to reach Microsoft 365 or GitHub data, add their MCP servers. The settings explain this under the provider list.

API keys are never stored in GIS Pro's settings. Name the environment variable that holds the key (for example `AZURE_OPENAI_API_KEY`), or give a sign-in command that prints a short-lived token; the engine reads it when it calls the server.

**Toolbox tools.** The agent plans with every tool in the GIS Pro toolbox, and it can open any step in that tool's dialog for you to adjust. Under **GIS Pro tools the agent can use** you can allow all tools, only tools that don't change existing data, or chosen categories, and keep **Always ask before steps that change existing data** on. When the agent needs a step's results to plan the next one, it continues for up to eight rounds, automatically if it carries out the whole job, otherwise with a **Continue** button. The built-in planner also runs any tool you name ("hillshade the DEM", "dissolve parcels by zoning") and fills in its parameters from your request.

The same settings choose what the model sees: layer names, field names, selection counts and, off by default, a few sample rows. With the activity log on, every plan is recorded locally.

**It finishes the job, and checks its work.** Besides analysis, the agent makes the map: **Symbolize layer** (one color, unique values, graduated colors with natural breaks, quantiles and other methods, proportional sizes, heat maps, raster color ramps), **Label features**, **Show, hide and order layers**, **Set the basemap** and **Make a print layout** (title, legend, north arrow, scale bar, fitted to a layer), then opens or exports the layout. These change only how the map looks and Undo takes them back; they are in the Toolbox under Cartography too, and work in pipelines. Before anything runs, GIS Pro checks every step (the tool, its parameters, that each layer and field exists, that `$stepN` names an earlier step) and sends problems back to the agent to fix; the reply notes what it fixed. After each round the agent reads what the steps made (feature counts and fields) and fixes empty or wrong results. When a step fails, it reads the error and tries a corrected plan: on its own when it carries out the whole job, otherwise with **Fix it**. The built-in planner understands map requests too ("color the parcels by zoning", "label parcels with parcel id", "use the imagery with labels basemap", "make a layout titled Flood risk and export it").

**Data management.** Ask the agent to clean up data or a database, or to make data follow a standard ("clean up the parcels", "standardize the parcel fields to snake_case", "check the roads against our standards: EPSG:2277 and a required road_name", "compact the geopackage"). It checks first, then fixes what the check found, then checks the result again:

* **Check data standards** reads a layer and lists each issue with its fix: field names that break the naming convention (snake_case, camelCase, PascalCase, UPPERCASE or lowercase), are too long (10 for shapefiles, 30 for most databases, 63 for GeoPackage and PostgreSQL), are reserved words or clash by case; a missing or different coordinate system; missing, empty, invalid or mixed geometry; duplicate geometry and duplicate records; fields empty everywhere; untidy or blank text; and required fields not filled in.
* **Standardize fields** renames fields to the convention, shortens them, avoids reserved words and clashes, and can sort them.
* **Clean data** tidies text, turns blank text into no value, drops empty fields, removes duplicates, drops features with no geometry, repairs geometry and can reproject.
* **Check database** reports on a GeoPackage: each table with its rows, geometry, coordinate system and spatial index, empty tables, names that break the convention, and how much a compact would free. **Compact database** rebuilds missing spatial indexes and compacts the file; it deletes empty tables only when asked.

The fixes write cleaned copies as new layers and leave the original as it was; Undo removes them. Only **Compact database** changes a file in place, and the agent uses it only when asked to tidy the database itself. With no standard named, it uses snake_case names of at most 30 characters and the project's coordinate system. All five are in the Toolbox under Data and work in pipelines.

**MCP connections** give the agent more tools: data catalogs, geocoders, search, your own services. Start from a preset (Azure, AWS, GitHub, Microsoft Learn) or add a local server by its command and arguments (stdio, for example `npx -y @scope/server` or `uvx some-server`), or a remote one by its URL (Streamable HTTP, with an optional token read from an environment variable). **Test** connects and lists the server's tools. Plans name MCP tools as `mcp__<server>__<tool>`. A step that returns GeoJSON becomes a new layer; other results show in the chat.

Claude credentials for the engine, run in your own terminal:

```powershell
ant auth login   # or set ANTHROPIC_API_KEY
```

Then restart GIS Pro. If Claude Code warns that its own `/login` is expiring or has ended, run `/login` there first, before `ant auth login`, so Claude Code does not switch to the new sign-in on its own.

## Pipelines and schedules

A **pipeline** is a chain of toolbox steps you can run again: a nightly update, a weekly report, the same analysis on new data. Pipelines are saved in the project and listed under **Pipelines** in the Catalog; double-click one, or the Pipelines folder, to open the **Pipelines** pane.

* **Make one** with *New pipeline* (add steps, each a toolbox tool with its parameters; write `$step1`, `$step2`… as a layer to use an earlier step's result), *From History* (every tool you've run this session, linked together), or **Save as pipeline** on any agent plan.
* **Run now**, or set a **schedule**: every 15 minutes to 12 hours, every day at a time, chosen days of the week, or when the project opens. Each run keeps a log (what each step did, how long it took, and where it stopped if a step failed) and, unless you untick it, replaces the layers the previous run made.
* Schedules run while GIS Pro has the project open. To run a pipeline with GIS Pro closed, save the project, press **Command** in the pipeline, and add that command to Windows Task Scheduler or cron. GIS Pro never adds scheduled tasks to your computer itself. From a terminal:

```powershell
python -m gispro_engine.pipelines --project "C:\path\to\project.gispro" --run "Pipeline name"
```

`--due` runs every pipeline whose schedule is due, and `--list` lists them.

**The agent builds pipelines too.** Before planning, it can look at the data itself (read-only): a layer's fields, a field's statistics, its most common values, a count or the extent, so it picks the right field and values instead of guessing; the reply lists what it looked at. When work is repeatable, or you ask it to automate or schedule something ("make this a pipeline that runs every Monday at 6"), it offers a pipeline with a name and schedule, and **Review the pipeline** opens it for you to check and save. Nothing is saved or scheduled until you do. Turn the look-ups off in the agent settings (*Field statistics and common values*); sample rows stay off unless you turn them on.

## Publish to the web

**Share → Publish** sends the map as a web map, with each layer hosted and its symbology kept, to either:

* **GitHub Pages**: a GitHub repository becomes a public site, like ArcGIS Online. You need an empty repository and a fine-grained token with Contents read and write. GIS Pro sets the site up the first time.
* **A GIS Pro Enterprise portal** that your organization runs, for content that isn't public.

Tokens and keys never end up in what's published. The token is kept in memory (or read from an environment variable) and never saved, GIS Pro makes no GitHub Actions secrets or environments, and every file is checked before it's committed: if one holds the token or anything shaped like a key (in a layer's tile address, say), nothing is published and you're told which layer or map it's in.

Then you build stories and dashboards on the site. **Add data → GIS Pro Enterprise / GitHub** brings published layers and web maps back into a map. The setup steps are in [enterprise/README.md](enterprise/README.md).

**Profile → GIS Pro Enterprise** signs in to the portal (or a GitHub Pages site) and shows your organization and role, with links to publish, to your web maps and apps, and to accounts and roles (members and Viewer, Creator or Administrator roles, for administrators).

## Work on projects together

**Profile → Share with team** (or **Share → Work on it with a team**) shares the open project with a team. A team is either:

* **A shared folder**: a OneDrive, SharePoint, Dropbox or Google Drive folder, or a network drive. Everyone who can open the folder is on the team. No server or account is needed.
* **A team on GIS Pro Enterprise**: teams with members on your portal. Viewers can open the project; Creators on the team can edit it. Teams also share web maps, stories and dashboards on the portal (**Teams** in the portal header).

How it works:

* One person edits at a time. Choosing **Edit** takes the edit lock; everyone else opens the project read-only and sees who is editing. If the editor's GIS Pro hasn't been heard from for 15 minutes, a teammate can **Take over**.
* **Share changes** packages the project and its data as a new version, with a note. The 30 newest versions are kept. Any of them can be viewed, or restored by the editor and shared again.
* Everyone works on a copy on their own computer, so a slow or offline shared folder never corrupts the project. GIS Pro tells you when a teammate shares a newer version.
* **Done editing** hands the lock back; you can share first, or keep your unshared changes in your copy. Closing GIS Pro or opening another project also hands it back.

## GIS Pro as an MCP server

The engine's tools are also an MCP server over stdio, so other agents can drive GIS Pro. For Claude Code:

```powershell
claude mcp add gis-pro -- pixi run --manifest-path C:\path\to\GIS_PRO\engine\pixi.toml mcp
```

or in Claude Desktop's `claude_desktop_config.json`:

```json
{ "mcpServers": { "gis-pro": { "command": "pixi", "args": ["run", "--manifest-path", "C:\\path\\to\\GIS_PRO\\engine\\pixi.toml", "mcp"] } } }
```

Tools that change data are marked in their descriptions; outputs always go to new layers in the project's `results.gpkg`.

## What works

* **Start screen**: the splash screen asks whether to start a **New project**, **Open a project…** or pick one of your **previous projects** (Enter opens the last one). Tick *Next time, open the last project without asking* to skip it. **About GIS Pro** (version, license and notices) is at the bottom right of the start screen.
* **Group layers** in Contents: Ctrl-click or Shift-click layers, then **Group** (or Ctrl+G), or right-click a layer for **Group** ▸ New group, Move into another group or Take out of its group. Drag a layer onto a group to put it in, between a group's layers to put it there, or out of the group to take it out; drag the group's header to move it with its layers. A group has its own on and off switch (its layers keep their own), expands and collapses, and has Zoom to group, Rename (or double-click), Ungroup and Remove group and its layers. Groups are saved in the project, kept when you publish a web map, and come back when you add a web map to a map.
* **Right-click menus** are ordered the way people work: look at the layer (zoom, table), change how it draws (symbology, labels, definition query), work with its data (selection, create features, joins, GeoAI), arrange it (drawing order, group), share it, and remove it last. The map's right-click menu has Zoom to all layers, Center here, Face north and Copy the coordinates.
* **Map**: MapLibre map filling the window, floating glass Contents and side panes, basemaps (**Match the theme**, the default, which is light in light mode and dark in dark mode; Light and Dark, which stay as chosen; streets, terrain, imagery, **imagery with labels**, the hybrid with roads, boundaries and place names drawn over the imagery and under your data; and none), labels, definition queries, transparency, drag to reorder, bookmarks. A project with no saved view opens on the lower 48 United States. Search places (magnifier in the top bar, or Ctrl F) by name, address or "lat, long": countries fit their mainland, states and provinces fit the whole state, cities zoom to city scale, and addresses come in close with a pin; plain coordinates pan without changing the zoom. Place names are looked up with OpenStreetMap Nominatim, so name search needs the internet; coordinates work offline.
* **Movable panels**: drag the header of Contents, the side pane (Toolbox, Agent and the rest) or the attribute table, or the grip at the left end of the toolbar, to pull it off its edge and float it over the map; floating panels resize from their bottom-right corner. Drag one back to its edge and a dashed outline shows where it will dock; release to snap it in. Each header also has a float/dock button, and Profile > Reset panel positions docks everything. Positions are remembered.
* **Panels in their own windows**: the window button in the header of the attribute table, Contents or the side pane opens it in a separate window, for a second monitor. It stays in step with the main window (selection, edits, symbology, the pane you're on), and dialogs and zooming it starts happen on the main map. Its dock button puts it back; closing it does the same. Closing the main window closes them all. Drag the docked table's top edge to make it taller or shorter.
* **Light and dark mode**: the moon/sun button in the top bar. It starts from the Windows setting and is remembered. In dark mode the Light gray basemap is drawn as Dark gray, without changing the project.
* **ArcGIS REST services** (Add data, REST service): paste a services directory or a MapServer, FeatureServer or ImageServer URL and browse its folders and layers. Feature layers are downloaded into the project (up to 250,000 features); map and image services draw live from the server, cached map services as tiles. Public services only: no tokens or passwords are stored.
* **Contents**: each layer shows a symbol of its own kind (a marker for points, a line for lines, a fill for polygons, a ramp for rasters). Symbolized layers expand to list their classes. The card under the list has controls for that kind of layer: shape, size and colors for points; color, width and dash for lines; fill, outline and hatch for polygons; ramp and hillshade for rasters. The right-click menu also changes with the layer (heat map and clusters for points, direction arrows for lines, outline only for polygons, hillshade for rasters).
* **Symbology**: one dialog with Symbology, Labels and Visibility tabs that previews live on the map; Apply or OK keeps the change as one Undo step, Cancel puts it back.
  * Colors open on a swatch grid with Transparent first, and the full color picker under Custom. Unique values take a color scheme or any color ramp. *Draw with* groups the styles by how many fields they use: univariate (unique values, graduated, proportional, dot density, heat map), bivariate (a 3 × 3 color grid of two fields by thirds, every square editable) and multivariate (a red-green-blue mix of up to three fields, and charts).
  * Points: single symbol, unique values, graduated colors, proportional size, heat map and clusters, with ten marker shapes or your own picture, size, outline, rotation or rotation by field.
  * Lines: single, unique, graduated or proportional width, with dash styles, ends, offset, casing and direction arrows.
  * Polygons: single, unique or graduated, dot density, with fill opacity, outline style, outline only, eight hatch patterns and 3D extrusion.
  * Charts for points and polygons: pie, donut or bar charts of several fields per feature, sized by their total.
  * Classes: natural breaks, quantile, equal interval, standard deviation, round numbers or manual breaks; 24 color ramps with reverse, including Viridis, Cividis, Turbo and other perceptual ramps; palettes for unique values, including a colorblind-safe one; editable colors, labels and break values.
  * Rasters: stretched (min–max, 2–98 %, standard deviation or custom, gamma), classified, unique values or RGB, with hillshade sun direction, sun height and exaggeration.
  * Labels: field, text before and after, size, bold or italic, capitals, letter spacing, wrapping, halo color and width, placement for points, overlap and a minimum scale. Visibility: scale range for the layer.
* **Toolbar**: contents, Map/Layout switch, select, measure (point at the ruler for Distance, Area and perimeter, Radius, Direction and distance with azimuth and quadrant bearing, Location in latitude/longitude and project X/Y, or a Feature's length, perimeter or area; in your units; **Copy** puts the result on the clipboard as text and **Table** as a tab-separated table with each segment's bearing, length and running total, ready to paste into Excel), edit (opens the Edit pane), add data (files, tile services, database and OGC server connections), basemap, undo/redo, Toolbox, Agent, share, and your profile (name and picture, GIS Pro Enterprise sign-in, and Share with team).
* **Selection** (the target button in the toolbar, and Selection in each layer's menu), as in ArcGIS Pro's Selection group: Select by attribute (an expression such as zoning = 'R-1'), Select by location (intersect, within, contains, within a distance of another layer), each as a new selection, added to, removed from or a subset of the current one, and optionally copied into a new layer; Select all, Switch, Clear (also in the menu when you point at Select in the toolbar), Zoom to selection, Open table of selected, and **Export selected features** to a new feature class or file in any vector format GDAL can write.
* **Default GeoPackage**: tool results and new layers go to the project's results.gpkg, or to any GeoPackage (or Esri file geodatabase) you choose in Project settings, or by right-clicking it in the Catalog and choosing Make default geodatabase (it is marked Default). It is saved with the project. Raster results go to the results folder.
* **Add data** opens every file type the engine's GDAL reads (GeoTIFF, USGS .dem, .hgt, .asc, DTED, ERDAS, NetCDF, shapefiles, geodatabases, GeoPackages, KML, DXF and many more), with filters for raster, vector, point clouds and projects. The Catalog lists all of them too.
* **Contents**: drag layers (or press Alt and the arrow keys, or use Drawing order in the layer menu) to change which draws on top.
* **Several maps and layouts in one project**: keep a utility map, a planning map and a web map together instead of one project file each. The **Map** list at the top of the Contents pane switches maps and has New, Rename, Duplicate and Delete; each map has its own layers, groups, basemap, view and bookmarks, while the data is shared, so an edit shows in every map. Layouts work the same way from the Layout pane, and each layout belongs to a map (*Map it shows*): opening a layout opens its map. Maps and Layouts are also listed at the top of the Catalog (double-click to open, right-click to rename, duplicate or delete). Older projects open with one map and one layout.
* **Project settings**: double-click the project name in the toolbar to change the name and coordinate system.
* **Catalog** (a tab in the Contents pane, opened with the button on the far left of the toolbar): Maps, Layouts, then every folder connection together under Folders (the project folder first), GeoPackages, file geodatabases, shapefiles, CSV, rasters, LAS, toolboxes, styles, locators, database and server connections. Right-click any item for what you can do with it, as in ArcGIS Pro:
  * **New**: folder, file geodatabase, GeoPackage, SpatiaLite database; in a folder, a shapefile, GeoJSON, FlatGeobuf or any other format GDAL/OGR can write; in a geodatabase, GeoPackage or database, a feature class (point, multipoint, line, polygon, optional Z, your fields and coordinate system), a table, a feature dataset (file geodatabase) or an attribute domain.
  * **Add**: folder connections, and database connections for PostgreSQL/PostGIS (host or a pg_service.conf service, SSL, schemas), SQL Server (SQL or Windows sign-in), SpatiaLite/SQLite and any other GDAL connection string, each with a **Test** button. GIS Pro never stores database passwords: name an environment variable that holds the password, or use pg_service/pgpass or Windows sign-in.
  * **Import** files or map layers into a geodatabase, GeoPackage or database; **Export** feature classes to any vector format GDAL can write, and rasters to GeoTIFF, COG and other raster formats.
  * Create features, open the attribute table, project, GRASS tools for rasters, rename, delete (files go to the Recycle Bin; layers inside a geodatabase or database are deleted for good, after you confirm), Open in File Explorer, copy path or connection string, remove connection, refresh and properties.
* **Edit pane** (the pen in the toolbar, or E; point at the pen for a menu of **Create** and **Modify**; click one to open the pane there), like ArcGIS Pro's Create Features and Modify Features panes. Create has two parts: **Draw** and **COGO**.
  * **Create**: one template per point, line and polygon layer, with attribute values for new features. Draw points (click, or type X/Y in project coordinates or longitude/latitude), lines and polygons by clicking, as rectangles, circles or freehand. Snapping to vertices and edges of visible layers (hold Alt to skip it), a live length and area readout, Backspace to remove the last vertex, Enter or double-click to finish. Lines and polygons are drawn with **segment tools** in a bar at the bottom of the map, as in ArcGIS Pro: **Line** (L), **Right angle** (R, at 90° to the last segment), **Arc** (A, a curve through a point you click), **Tangent curve** (T, a curve that leaves the last segment smoothly) and **Direction and distance** (D, type a bearing such as N 45-00-00 E and a length). Right-click the map for the same tools, Undo, Finish and Discard; Backspace takes back the last segment, a whole curve at a time. A table under the tools lists every segment as you draw (direction, distance and, for curves, radius, arc length and delta), with the closing line and total, and **Copy as a table**. **New layer** makes a layer to draw into (in edits.gpkg, or anywhere from the Catalog); read-only data gets **Make an editable copy**.
  * **Modify**: edit vertices (drag, click a midpoint to add, Alt-click to delete), move, rotate and scale by dragging (rotate turns around the selection's center, Shift snaps to 15°; scale grows or shrinks with the distance from it), move by dx/dy, duplicate, merge, explode multipart features, split with a line, delete. Every edit is one undo step.
  * **COGO** (coordinate geometry), with three ways to start at the top of the pane: **By hand** (draw on the map), **By bearing and distance**, and **From a traverse file…**. The tools: **Line by direction and distance**, **Curve** (radius with arc length, chord length or delta, turning left or right, from a chord bearing or tangent to the course before), **Traverse** (a run of lines and curves; paste courses one per line, e.g. `N 45-30-15 E 120.50` or `C R 200 A 50 R`), **Point by direction and distance**, and **Inverse** (bearing, azimuth, distance and ΔX/ΔY between two points). Bearings are quadrant bearings or azimuths in decimal degrees or D-M-S; distances are grid distances in feet, US survey feet or meters. Start from typed project X/Y or a point picked on the map.
    **By hand**: *Draw by hand* in the Traverse tool (or *Traverse by hand* in the pen's menu): click the POB, then click for each course. Each one is written into the course list as you go (bearing to the second, distances to 0.01), so you can see and correct the numbers. Right-click on the map for a menu to switch the next segment between **Line** and **Tangent curve** (a curve that leaves along the last course and ends where you click), type the next course, undo the last one, close back to the POB or finish; the keys L, C, Backspace and Enter do the same. Curves show their delta, chord and arc under the row.
    **COGO fields**: creating into a line layer can make one feature per course with its dimensions in attribute fields, which are added to the layer the first time: Direction (the chord's, for curves), Distance (the chord's, for curves), Radius, ArcLength, Delta, Side (R or L) and Course (its number).
    **Traverse files**: *Open traverse file…* in the Traverse tool (or **From a traverse file…** at the top of the COGO pane) reads a traverse text file of the kind survey and COGO programs save, then you pick the point of beginning (POB) on the map and the traverse is drawn from it (or use the file's own start point). It reads `SP x y` (start), `DT QB|NA|SA|PA` (quadrant bearings, north or south azimuths, polar angles), `DU DMS|DD|GON|RAD`, `AD direction distance`, `DD deflection distance` (R/L), `TC` tangent curves and `NC` non-tangent curves (two of `R` radius, `A` arc, `C` chord, `D` delta, `T` tangent length; for `NC` a chord bearing, or `TB` tangent / `RB` radial bearing; then `R` or `L`), and `EP` (an end at the start closes the traverse). Comments and blank lines are skipped, lines in the paste format work too, and lines it can't read are counted and skipped. For example:
    ```
    SP 3113800.000 10068000.000
    DT QB
    DU DMS
    AD N00-00-00E 300.00
    AD N90-00-00E 250.00
    TC R 150 D 90-00-00 R
    AD S00-00-00E 150.00
    AD N89-59-30W 400.05
    EP 3113800.000 10068000.000
    ```
    A traverse reports its length, misclosure (distance and bearing), precision (1 : n) and area, and can be closed and adjusted with the compass (Bowditch) rule. The result is previewed in purple, then created as a line, a polygon (closed traverse) or points at the corners in any editable layer, with the Create tab's attribute values; undo takes it back.
* **Profile from the portal**: signing in to GIS Pro Enterprise brings your portal name, picture and role into the desktop profile. The role shows as *Role: Administrator* in blue, *Creator* in green or *Viewer* in yellow.
* **GRASS GIS tools** (optional): Toolbox > GRASS > Install GRASS GIS downloads GRASS from conda-forge into its own environment; it is not in the installer. Then slope and aspect, fill sinks, watershed, streams, viewshed, landforms (geomorphons), neighborhood statistics, topology clean, generalize, Voronoi and any GRASS module by name run on your layers, with results added to the map.
* **Attribute table**: hidden until you right-click a feature class (in Contents or the Catalog) and choose Open attribute table; a floating bottom sheet with filter, sort, selected-only, inline edits and Calculate.
* **Selection**: click, Shift-click, from the table or from tools; the info card shows attributes and measurements.
* **Map controls**: 3D at the top of the stack on the right, then rotation (a compass dial you drag to rotate and tilt and click to face north, and 15° turn buttons), then zoom in, zoom out and zoom to all. Bottom right, one pill with the north arrow (click to face north), scale in your units (click to change units) and live X/Y in the project coordinate system.
* **3D**: terrain from the project DEM with hillshade, or world terrain when the project has none; right-click 3D for terrain exaggeration. **Any single-band raster can be raised as a 3D surface** (a canopy height model, a DEM, temperature, depth, population density): Symbology › 3D surface › *Show as a 3D surface*, with a height exaggeration from 0.5× to 100×. The surface rises by each cell's height above the raster's lowest value, so it stands on the map with no cliff at its edges. The globe button shows the world as a globe with sky and haze. Extruded polygons.
* **Coordinate systems**: one picker for the map, Project settings and every tool that asks for a coordinate system. New layers choose theirs from a drop-down you can type in: the project's system, favorites, recent ones, WGS 84 and Web Mercator first, then a search of every system by name or code (or type an EPSG code), and *More options…* for the full picker. Search 13,000+ EPSG, ESRI and IAU systems by name, code, place or projection, browse Projected, Geographic, Vertical and Compound, keep favorites and recent ones, and limit the list to systems that cover the map view. Each system shows a map of where it applies, its datum, ellipsoid, units, projection parameters and WKT. Add a vertical datum (NAVD88, EGM2008, EGM96 and others) to make a compound system. Click the coordinate system at the top of Contents to change the map's. The Project tool lists the datum transformations between the two systems with their accuracy, and can download missing datum grids from cdn.proj.org when you allow it.
* **Other worlds** (Basemap > World): map the Moon, Mars, Mercury, Venus, Ceres, Vesta, Io, Europa, Ganymede, Callisto, Titan, Enceladus, Pluto and Charon with their own IAU coordinate systems, measurements on the right sphere and planetary basemaps. Coming back to Earth restores the project's coordinate system and basemap.
* **Add data pane** (the + in the toolbar): one wide pane with the sources listed on the left (**Create › New data**: a new point, line, polygon, multipoint layer or table to draw into, in the default geodatabase; Files; Imagery, Features, Elevation and Cloud or URL from the open web; OGC server, REST service and Tile URL; Database and GIS Pro Enterprise). Web imagery and features: search Sentinel-2, Landsat, NAIP, Copernicus DEM and other STAC collections from Earth Search or Planetary Computer for the map view, with date and cloud filters and footprints on the map, and add a scene as a streamed Cloud Optimized GeoTIFF. Fetch OpenStreetMap features (buildings, roads, water, parks and more, or any tag), Overture buildings, places and transportation, geoBoundaries administrative boundaries and Copernicus 30 m elevation for the map view.
* **Map settings** (the globe in the toolbar, or click *Map · system* in Contents): the map's coordinate reference system (projection, units, area of use, WKT) with Change…, its datum and ellipsoid, the datum transformations for layers stored in other systems (with Reproject using the one you pick), datum grid downloads, and units: distance, area (acres, hectares, square feet, meters, miles or kilometers) and the cursor position in map units, decimal degrees or degrees, minutes and seconds.
* **Toolbar**: Save, Undo and Redo sit beside the project name; on the right are Search, Add data, Basemap and Map settings, then Toolbox, Agent, Share and your profile. Light and dark appearance is in the profile menu.
* **GeoAI**: supervised classification (random forest, gradient boosting, SVM, maximum likelihood, k-nearest neighbours, with a hold-out accuracy report), unsupervised classification (k-means, ISO cluster, Gaussian mixture), image segmentation, principal components, accuracy assessment, forest-based classification and regression for features, multivariate clustering, density clustering (HDBSCAN, DBSCAN, OPTICS) and outlier detection (isolation forest). Right-click a layer for *Classify (GeoAI)* and *Joins* (attribute join, spatial join, near, summarize within, intersect, union).
* **Any data source**: Add data > Cloud or URL streams COG, GeoParquet, FlatGeobuf, GeoJSON, PMTiles, Zarr, KML, CSV, zipped shapefiles, STAC items and tile templates from https, s3 and other cloud addresses without downloading them.
* **Extensions** (Profile > Extensions): turn Imagery, 3D and lidar, Network analysis, GRASS, Other worlds, Web data or the Agent on or off, install a toolbox from a zip after reviewing what it may do and trusting it, or start your own from a template. Extensions run code, so GIS Pro installs nothing without your say.
* **Toolbox**: 120 tools in categories with search, dialogs generated from each tool's schema; History as Python with Copy as Python and Save as script, with long tools showing progress and Cancel at the top while they run. Every tool is also a gpropy function.
* **Analysis tools** added in this release: symmetrical difference, identity, multiple ring buffer, feature to point, vertices to points, points along lines, polygon to line, multipart to singlepart, minimum bounding geometry, check and repair geometry, XY table to point, tessellations (hexagons, squares, triangles), Thiessen polygons, kernel density, IDW and kriging (with an error surface), pivot table, tabulate intersection, mean center, standard deviational ellipse, average nearest neighbor and a Mann-Kendall trend test.
* **Raster tools**: georeferencing of images and PDF maps (pick the page of a multi-page PDF; control points on scan and map, residuals and RMS, 1st to 3rd order and spline, live overlay, rectify), slope, aspect, hillshade, reclassify, zonal statistics, clip, mosaic, pyramids, LAS to DEM and more.
* **Layout**: a page editor in the style of ArcGIS Pro and Illustrator. The page sits on a pasteboard you zoom (Ctrl + scroll, the zoom bar, Ctrl 0 to fit, Ctrl 1 for actual size) and pan (scroll, Space or middle drag), with rulers in inches. It refits when you change page size or orientation, and elements can resize with the page.
  * Elements: map frames (more than one, each with its own scale, rotation, basemap and the layers it shows), text with dynamic fields (`{project}`, `{author}`, `{date}`, `{time}`, `{year}`, `{crs}`, `{scale}`, `{scaleIn}` as 1 in = N ft, `{rotation}`, `{center}`, `{layers}`, `{page}`, `{pageNum}`, `{pageCount}`, `{prevPage}`, `{nextPage}` and `{attr:FIELD}` for any field of the page's index feature, picked from *Insert dynamic text*), legend (drawn with the layers' real symbols), north arrow, scale bar, picture, rectangle, ellipse and line.
  * Scale bar: six styles (alternating, double alternating, solid, hollow, line with ticks, stepped), feet, yards, miles, meters, kilometers or nautical miles, divisions and a subdivided first division, numbers at every division, at the ends or none, above or below, unit label short, full or none, bar height and colors, and an optional fixed ground length.
  * North arrow: six styles or your own PNG or SVG, turning with the map's rotation or not.
  * Page setup (the gear in the Layout pane): page size and orientation, page color, margins with an on-page guide, and the map series.
  * Editing: draw new elements from the tool bar, then move, resize from eight handles and rotate them, with snapping guides to the page and to other elements. Alt-drag duplicates.
  * Elements list: in the Contents pane, with show, lock, rename and drag to reorder.
  * Element groups: Shift-click elements (on the page or in the list), then **Group** in the Format panel or Ctrl+G; Ctrl+Shift+G ungroups. Clicking any grouped element selects the whole group, which moves, aligns, arranges, duplicates and deletes as one; Ctrl-click one element to change it on its own. In the Elements list a group has its own row to select it, hide or lock it, rename it and collapse it; drag an element onto a grouped one to add it to that group.
  * Format panel: position and size, typeface, size, weight, italic, color, alignment and line spacing, fill, border, dash and opacity, map scale (1:N) and rotation, align to the page or to each other, distribute, and arrange.
  * Double-click a text element to type in it, or a map frame to pan and zoom the map inside it.
  * Layout undo, plus Delete, arrow nudges, Ctrl D, Ctrl C and Ctrl V, and Ctrl [ and Ctrl ].
  * Map series sheets: **Make map sheets** in Page setup (or Toolbox › Cartography › Create map series index) cuts a line into a strip of pages that follow it, each turned to run along the line (north can stay toward the top), or covers lines or polygons with a grid of pages named A1, A2, B1…, sized for the map frame at a scale you give, with overlap. Page 0 is an overview or cover page that fits every sheet. Each sheet stores its page number, scale, rotation, previous and next page and, for grids, the sheets to the north, south, east and west for "continued on" notes. The layout uses them right away, with the extent *From the index*.
  * Inset and locator maps: turn on *Map series sheets* for any map frame to outline every sheet and highlight the current one in a color you pick (tinted and labeled if you like) as you move through the pages. *Layers in this frame* keeps an inset simple. Layers and labels with a visible range (Symbology › Visibility, any typed 1:N scale, and now a *Hide labels past* limit) turn on and off with each frame's scale, and the scale bar and scale text follow each page.
  * Map series: one page per value of a field on an index layer, sorted by any field in either order, with best fit and a margin, centered at the frame's scale, or a fixed scale, and a choice of which pages to include. Export to PDF, PNG, SVG, TIFF or JPEG at up to 600 dpi, and print. The export draws from the same element model as the screen.
* **Projects**: `.gispro` projects are GeoPackages; save, open, recent, templates, and `.gisprox` packages to share. Each project lives in a folder of its own, named after it, with its `results.gpkg` and any data and documents that belong to it (New project and Save as make the folder; **Collect data into project folder** copies data from elsewhere into its `data` folder). A package, and so every share with a team or GIS Pro Enterprise, carries the whole folder, so anyone can download it and work offline.

## Limitations

* Team projects are edited by one person at a time; there is no simultaneous editing or merging of changes. GIS Pro is open source (Apache-2.0), with no licences or seats.
* Teams need a shared folder or a GIS Pro Enterprise portal; a GitHub Pages site has no teams.
* PDF and SVG layout exports carry the page as an image, not as vector paths.
* Network-analysis and geocoding tools work on the sample's local data and locator, not on online services.
* The release installer expects pixi on the target computer; a frozen engine is roadmap work.
* The macOS build is for Apple Silicon (M1 and later) and is made on a Mac; it hasn't been built or tested from this Windows setup.

## License

GIS Pro is open source software, released under the Apache License, Version 2.0 (Apache-2.0). See [LICENSE](LICENSE) and [NOTICE](NOTICE). You may use, change and share it, including in commercial and closed-source work, as long as you keep the license and notices; it comes with no warranty. The license also grants a patent license from each contributor.

GIS Pro is built on open source components (GDAL, PROJ, GEOS, MapLibre, React, Tauri and many more), each under its own license. [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) lists them and reproduces the license texts of everything shipped in the installer. Regenerate it with `npm run notices` in `app/`; `npm run release` does this before every build. The installer includes LICENSE, NOTICE and the notices file and shows the license during setup, and **About GIS Pro** in the profile menu shows the license notice.

GRASS GIS (GPL-2.0-or-later, by the GRASS Development Team) is not bundled: it is downloaded only when you install it from the Toolbox, and GIS Pro runs it as a separate program. The one GIS Pro file that runs inside GRASS, `engine/gispro_engine/grass_session.py`, imports GRASS's Python library and so stays GPL-2.0-or-later, like GRASS.

The Python geoprocessing environment is installed by pixi from conda-forge on first run, under each package's own license; GIS Pro does not ship it. A few of those libraries are GPL or LGPL (for example lzo and librttopo, used inside GDAL and SpatiaLite, and GEOS under LGPL). That is fine for using and sharing GIS Pro as it is. If you build and distribute your own bundle that includes that environment, follow those packages' licenses for the parts they cover.
