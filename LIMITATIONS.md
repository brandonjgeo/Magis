# Limitations

What Magis 1.0.0 doesn't do yet. Most of these are planned: see [ROADMAP.md](ROADMAP.md).

## Installing

* **The installer needs pixi.** The first start downloads the engine (Python, GDAL and the rest, from conda-forge), which takes a few minutes and needs the internet. The installer stays small, but it can't install Magis offline.
* **The installers aren't code-signed.** Windows SmartScreen shows "Windows protected your PC" until you choose **More info** and **Run anyway**.
* **macOS hasn't been built or tested on a Mac.** The build script is there (`app/scripts/build-macos.sh`), but there is no tested `.dmg`. There is no Linux package yet.

## Maps and projections

* **The map is always drawn in Web Mercator**, or on the globe when zoomed out. Choosing another coordinate system, such as Albers, changes coordinates, measurements, tool outputs and new layers, not how the map looks. This is because MapLibre, which draws the map, supports only those two projections.
* **PDF and SVG layout exports carry the page as an image**, not as vector paths, so text and lines can't be edited in Illustrator or Inkscape.

## Working together

* **Team projects have one editor at a time.** There is no simultaneous editing and no merging of changes.

## Data and services

* **Network analysis and geocoding work on local data**, not online routing or geocoding services.
* **Free worldwide high-resolution imagery isn't available.** The Imagery basemap uses NASA Blue Marble worldwide and USGS imagery in the United States only.
* **GRASS GIS is optional.** Its tools work once you choose **Install GRASS GIS** in the Toolbox, which downloads it separately.
