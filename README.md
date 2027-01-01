<p align="center"><img src="docs/assets/logo.svg" width="96" alt="Magis logo"></p>

<h1 align="center">Magis</h1>

<p align="center"><b>There's more to every place.</b><br>A free, open source GIS for your desktop and the web.</p>

<p align="center">
  <a href="https://brandonjgeo.github.io/Magis/">Website</a> ·
  <a href="https://github.com/brandonjgeo/Magis/releases/latest">Download</a> ·
  <a href="docs/user-guide.md">User guide</a> ·
  <a href="docs/developer-guide.md">Developer guide</a>
</p>

Magis has two parts:

* **Magis Desktop** is a full desktop GIS. Analyse, edit and design maps, with an AI agent that plans and runs the work for you.
* **Magis Enterprise** shares that work as web maps, stories, dashboards and field apps, from your own server or a free GitHub Pages site.

It maps Earth and 14 other worlds, from the Moon and Mars to Titan and Pluto. This is version 1.0.0: see [LIMITATIONS.md](LIMITATIONS.md) for what it doesn't do yet.

## Screenshots

<table>
  <tr>
    <td><a href="docs/assets/screens/desktop-map.webp"><img src="docs/assets/screens/desktop-map.webp" alt="Magis Desktop: a parcel map by zoning along Cedar Creek, with the Contents pane and the Toolbox"></a></td>
    <td><a href="docs/assets/screens/desktop-layout.webp"><img src="docs/assets/screens/desktop-layout.webp" alt="Magis Desktop: a print layout with a title, map, legend, scale bar and north arrow"></a></td>
  </tr>
  <tr>
    <td align="center"><b>Magis Desktop</b>: map, symbology and the Toolbox</td>
    <td align="center"><b>Magis Desktop</b>: print layouts</td>
  </tr>
  <tr>
    <td><a href="docs/assets/screens/desktop-3d.webp"><img src="docs/assets/screens/desktop-3d.webp" alt="Magis Desktop: the parcels and creek in 3D on terrain"></a></td>
    <td><a href="docs/assets/screens/desktop-data.webp"><img src="docs/assets/screens/desktop-data.webp" alt="Magis Desktop: the Catalog, an attribute table and the agent pane"></a></td>
  </tr>
  <tr>
    <td align="center"><b>Magis Desktop</b>: 3D on terrain</td>
    <td align="center"><b>Magis Desktop</b>: catalog, tables and the agent</td>
  </tr>
  <tr>
    <td><a href="docs/assets/screens/enterprise-webmap.webp"><img src="docs/assets/screens/enterprise-webmap.webp" alt="Magis Enterprise: a web map with a layer list, search and 2D, 3D and globe views"></a></td>
    <td><a href="docs/assets/screens/enterprise-dashboard.webp"><img src="docs/assets/screens/enterprise-dashboard.webp" alt="Magis Enterprise: a dashboard with counts, a map, charts and a table"></a></td>
  </tr>
  <tr>
    <td align="center"><b>Magis Enterprise</b>: web maps</td>
    <td align="center"><b>Magis Enterprise</b>: dashboards</td>
  </tr>
  <tr>
    <td><a href="docs/assets/screens/enterprise-story.webp"><img src="docs/assets/screens/enterprise-story.webp" alt="Magis Enterprise: the opening of a map story called Living with Cedar Creek"></a></td>
    <td><a href="docs/assets/screens/enterprise-portfolio.webp"><img src="docs/assets/screens/enterprise-portfolio.webp" alt="Magis Enterprise: a portfolio page with selected work and skills"></a></td>
  </tr>
  <tr>
    <td align="center"><b>Magis Enterprise</b>: stories</td>
    <td align="center"><b>Magis Enterprise</b>: portfolios</td>
  </tr>
</table>

The screenshots use the built-in Cedar Creek sample, made-up data placed in Austin, Texas, with the basemap turned off.

## What it does

**Desktop**

* **130 geoprocessing tools**: overlay, proximity, rasters, networks, lidar, statistics, GeoAI and GRASS, in one searchable Toolbox.
* **An AI agent** that plans the steps, runs the tools and checks the results. Use Claude, OpenAI, Gemini, Bedrock and others, a model on your own computer, or the built-in offline planner.
* **Any data**: GeoPackage, shapefile, file geodatabase, GeoTIFF, lidar, GeoParquet, CSV, PostGIS, SQL Server, OGC and ArcGIS REST services, and cloud storage.
* **Editing and COGO**: snapping, segment tools, bearings and distances, curves, traverses with compass-rule adjustment, and traverse files.
* **2D, 3D and globe** views, symbology with live preview, and **print layouts** with map series.
* **Pipelines** that rerun tools on a schedule, and **team projects** with versions and one editor at a time.
* **Projects that travel**: a project keeps its data in a folder of its own, and a package carries it all for offline use.

**Enterprise**

* Web maps, stories, dashboards, portfolios and field apps, built in the browser.
* Viewer, Creator and Administrator accounts, teams, sharing and your own branding.
* Runs as a Node server (Windows, Linux or Docker) or as a static site on GitHub Pages, Amazon S3 or Azure. See [enterprise/README.md](enterprise/README.md).

The [user guide](docs/user-guide.md) covers every feature in detail.

## Install

1. **Install [pixi](https://pixi.sh)**, which sets up Magis's mapping engine. In PowerShell:

   ```powershell
   powershell -ExecutionPolicy ByPass -c "irm -useb https://pixi.sh/install.ps1 | iex"
   ```

2. **Download and run** `Magis Desktop_1.0.0_x64-setup.exe` from the [latest release](https://github.com/brandonjgeo/Magis/releases/latest). The installer isn't code-signed yet, so Windows may show "Windows protected your PC": choose **More info**, then **Run anyway**.
3. **Open Magis.** The first start downloads the engine (Python, GDAL and the rest), which takes a few minutes.

It needs Windows 10 or 11 (64-bit). The release also has an `.msi` for managed installs. A macOS build for Apple Silicon is in preview and untested. The [release notes](release/RELEASE_NOTES.md) have the details.

## Build from source

You need [pixi](https://pixi.sh), Node.js 20 or later, and Rust (stable). Then:

```powershell
cd app; npm install; npx tauri dev
```

That starts the app, the web interface and the engine together. `npm run release` in `app` builds the installers, and `cd engine; pixi run test` runs the engine tests. The [developer guide](docs/developer-guide.md) covers browser development, the macOS build, the Python library (`magis`) and using Magis as an MCP server.

## How it's built

| Part | Folder | What it is |
|---|---|---|
| Shell | `app/src-tauri` | Tauri 2 app in Rust: the window, native dialogs, file associations, and the bridge to the engine. |
| Interface | `app/src` | TypeScript, React 19 and MapLibre GL 5. |
| Engine | `engine/magis_engine` | Python 3.12 on GDAL, GeoPandas, rasterio and shapely, with the 130 tools and the agent. It speaks JSON-RPC to the app. |
| Python library | `engine/magis` | Everything the desktop and Enterprise do, from your own scripts. |
| MCP server | `engine/magis_engine/mcp_server.py` | The same tools for Claude Code, Claude Desktop or any MCP client. |
| Enterprise | `enterprise` | The portal: a Node server and a React web app. |
| Website | `docs` | This project's GitHub Pages site, and the guides. |

[docs/architecture.md](docs/architecture.md), [docs/roadmap.md](docs/roadmap.md) (the plan Magis was built from) and [docs/decisions.md](docs/decisions.md) explain the design.

## Limitations and roadmap

Magis doesn't yet bundle its engine, sign its installers, draw the map in projections other than Web Mercator or let two people edit a team project at once. The full list is in [LIMITATIONS.md](LIMITATIONS.md), and what may come next is in [ROADMAP.md](ROADMAP.md).

## Changes and contributing

What's new in each version is in [CHANGELOG.md](CHANGELOG.md). To report a bug, suggest an idea or send a change, see [CONTRIBUTING.md](CONTRIBUTING.md).

## Where it started

Magis began in January 2024 as GIS Pro, an AI skill: a **custom GPT** that works as a GIS expert assistant for ArcGIS, QGIS, Python, GDAL, PostGIS and spatial analysis. It's still in the GPT Store as [GIS Pro](https://chat.openai.com/g/g-rBNN9ZZSy-gis-pro). Through 2024 it grew with each release: more GIS libraries, better error handling, friendlier conversation starters, shorter answers when people asked for them, and an easter egg.

In December 2026 it became an open **Agent Skill and plugin** (`SKILL.md`) with the same expertise, for ChatGPT, Claude, Claude Code, Gemini and other tools, and this repository started planning a desktop app.

That plan is what's here now: **Magis Desktop** and **Magis Enterprise**. The original skill lives on as the desktop agent's GIS expertise, in [`engine/magis_engine/skill/SKILL.md`](engine/magis_engine/skill/SKILL.md).

## License

Magis is open source under the [MIT License](LICENSE). You can use, change and share it, including commercially, as long as you keep the copyright and license notice. See [NOTICE](NOTICE) for the one GPL file. It's built on open source components such as GDAL, PROJ, MapLibre, React and Tauri, each under its own license: see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) and the [developer guide](docs/developer-guide.md#third-party-licenses).

If Magis helps you, you can [sponsor its development](https://github.com/sponsors/brandonjgeo).
