# Changelog

Notable changes to Magis Desktop and Magis Enterprise. Versions follow [Semantic Versioning](https://semver.org).

## 1.0.0 (2027-01-01)

The first public release.

**Highlights**

* A desktop GIS for Windows with 130 geoprocessing tools, editing and COGO, 2D, 3D and globe views, print layouts, pipelines and team projects.
* An AI agent that plans the work, runs the tools and checks the results, with the model you choose or a built-in offline planner.
* Magis Enterprise, a portal for sharing maps, dashboards and field apps with your organization, or publishing to the web.

**Changes since the 0.1.0 preview**

* Renamed from GIS Pro to **Magis Desktop** and **Magis Enterprise**. Projects are `.magis` files and packages are `.magisx`; settings live in `~/.magis`.
* Licensed under the **MIT License**. The one GRASS session script stays GPL-2.0-or-later, like GRASS.
* Basemaps come from OpenFreeMap, NASA GIBS, USGS and GEBCO; Esri basemaps are gone. Place search follows the Nominatim usage policy.
* Data credits follow the data: tool results inherit their inputs' credits, which show on the map, in published maps and in a `{credits}` layout text.
* Catalog: **Databases** lists the results GeoPackage and the GeoPackages, file geodatabases and SpatiaLite databases you make or add. Each heading shows only its own actions.
* Map settings explain that the map is drawn in Web Mercator whatever coordinate system you choose.
* The splash screen reads "There's more to every place."
* Security: the engine's local web server accepts only requests from this computer, and Magis Enterprise guards against path tricks and framing.

For install steps and known limitations, see [release/RELEASE_NOTES.md](release/RELEASE_NOTES.md) and [LIMITATIONS.md](LIMITATIONS.md).
