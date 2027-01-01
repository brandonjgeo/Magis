# Roadmap

Where Magis could go next. Items are grouped by theme, not by date, and none is promised. What Magis can't do today is in [LIMITATIONS.md](LIMITATIONS.md); the plan Magis was first built from is in [docs/roadmap.md](docs/roadmap.md).

## Installing and updating

* **A self-contained installer** that carries the engine, so Magis installs without pixi or the internet.
* **Signed installers** on Windows and macOS, so SmartScreen and Gatekeeper don't warn.
* **Automatic updates.**
* **A tested macOS build**, then a Linux package.

## Maps in any projection

Today the map is always drawn in Web Mercator or on the globe. Two steps, in order:

1. **Layouts and exported maps (PNG, PDF, SVG) drawn in the map's coordinate system**, using GDAL and PROJ in the engine. A printed Albers map would have Albers shapes and curved graticules, while the map on screen stays Web Mercator. About a day or two of work.
2. **The live map in any projection** (optional): reproject layers as you pan and warp image basemaps. Vector-tile basemaps can't be reprojected this way, so a projected view would use an image basemap or none. Several weeks, and it means replacing or working around MapLibre for that view.

## Layouts

* **Vector PDF and SVG export**, so text and lines stay editable.

## Working together

* **Simultaneous editing** in team projects, with changes merged instead of one editor at a time.

## Data and services

* **Online routing and geocoding services** alongside the local ones.
* **Database files made by Toolbox tools listed under Databases** in the Catalog, as the ones made from the Catalog already are.

## Ideas

Have one? Open an issue: see [CONTRIBUTING.md](CONTRIBUTING.md).
