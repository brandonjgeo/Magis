# Magis desktop: roadmap

Phases are in order of dependency, not dates. Each phase ends with something a user can try.

## Phase 0: foundation (this change)

- Skill packaged for Claude, Claude Code and Gemini, with a validation and zip script.
- Architecture, roadmap and open decisions written down.
- Repository layout for the engine and the app.

## Phase 1: engine and MCP server

- Python package in `engine/` with the tool registry, job runner and history log.
- First tools: open and inspect data, reproject, buffer, clip, intersect, union, dissolve, spatial join, select by attribute and by location, summary statistics, zonal statistics, raster clip and reproject.
- MCP server exposing those tools, usable from Claude Desktop and Claude Code with the Magis skill.
- Tests on small sample datasets in CI, on Windows, macOS and Linux.

**A user can:** ask Claude to run real GIS analysis on files on their own computer.

## Phase 2: desktop shell

- Tauri app in `app/` that starts the engine as a sidecar.
- Map view with basemaps, add data by drag and drop, layer list, simple symbology.
- Attribute table linked to the map selection.
- Tool dialogs generated from the tool registry.
- `.magis` project files: save, open, recent projects.
- Installers for Windows, macOS and Linux.

**A user can:** open data, map it, run tools and save a project, without the assistant.

## Phase 3: assistant in the app

- Assistant panel with plan preview, step approval and undo.
- Project context sharing with clear controls over what is sent.
- History panel and "export session as Python".
- The Skill loaded as the assistant's instructions.
- Provider settings: Anthropic API by default, plus a local model option.

**A user can:** describe an analysis in plain language, review the plan and get layers and a script back.

## Phase 4: depth and interoperability

- Editing tools: create, reshape, split and merge features, with snapping.
- Raster analysis: terrain, map algebra, reclassify, and so on.
- Network analysis: routing and service areas.
- Read ArcGIS Pro (`.aprx`) and QGIS (`.qgz`) projects, at least layers and basic styles.
- Esri feature services, OGC API and STAC catalogs as data sources.
- Plugin system so others can add tools in Python.

## Phase 5: production polish

- Print layouts and map export (PDF, PNG, SVG).
- 3D scenes with deck.gl.
- Signed installers and automatic updates.
- Accessibility and localization.

## Later

- **Draw maps in the chosen projection.** Today the map is always drawn in Web Mercator or on the globe, because MapLibre draws only those two; the map's coordinate system affects coordinates, measurements and tools, not the picture. Two steps, in order:
  1. Draw layouts and exported maps (PNG, PDF, SVG) in the map's coordinate system with GDAL and PROJ in the engine, so a printed Albers map has Albers shapes and curved graticules. About a day or two.
  2. Optionally, draw the live map in any projection: reproject layers as you pan and warp image basemaps. Vector-tile basemaps can't be reprojected this way, so a projected view would use an image basemap or none. Several weeks, and it means replacing or working around MapLibre for that view.

## Risks to watch

- **Packaging GDAL on all three platforms** is the hardest engineering problem early on. Phase 1 should prove the installer pipeline, not only the code.
- **Scope.** ArcGIS Pro and QGIS have decades of tools. The bet is on the AI workflow and the 50 tools people use most, not on matching every tool.
- **Trust.** The assistant must never change data without approval. This is worth slowing down for.
