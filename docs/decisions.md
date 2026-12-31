# Open decisions

Each item has a recommended default so work can start. Change any of them here, and note the date and reason.

| # | Decision | Recommended default | Why | Status |
| :- | :- | :- | :- | :- |
| 1 | License for the skill and the app | MIT for both (one GRASS session script stays GPL-2.0-or-later, like GRASS) | The simplest permissive license: anyone can use, change, sell and build on Magis, in open or closed work, keeping the copyright and license notice. Replaces Apache-2.0, which replaced the earlier GPL choice. Brandon chose it on 2026-12-30. | Decided |
| 2 | Desktop stack | Tauri 2, TypeScript and React, MapLibre and deck.gl, Python engine | See [architecture.md](architecture.md#proposed-stack). | Open |
| 3 | Default AI provider | Anthropic API (Claude) behind an adapter, plus local models | Strong tool use for multi-step GIS work, with a local option for offline networks. | Open |
| 4 | Project file format | `.magis` file that is a GeoPackage | Open standard, one file, readable by other GIS. | Open |
| 5 | Product name | Renamed from "GIS Pro" to **Magis Desktop** and **Magis Enterprise** (December 2026) | "GIS Pro" was too close to Esri's ArcGIS Pro and to an existing mobile app called GIS Pro. A search found no GIS product called Magis; a formal trademark search (US classes 9 and 42) is still worth doing before a public launch. | Done |
| 6 | Open source or open core | MIT open source engine and app, with paid support, training or hosting | Builds trust and contributors, which matters against two established tools. | Open |

## Contributions under MIT

Magis is MIT-licensed. Companies can already use it commercially and keep their own changes private, so there is no separate commercial license to protect. MIT doesn't say how contributions are licensed, so state it in CONTRIBUTING or the pull request template: contributions are accepted under the MIT License.

- Ask contributors to sign off their commits (the Developer Certificate of Origin), so each contribution's origin is on record. A CLA is optional.
- Keep the NOTICE file and the license headers (`SPDX-License-Identifier: MIT`) in new files.
- Do not copy code from GPL projects such as QGIS: GPL code can't be added to an MIT project. Reading their file formats and documentation is fine.
- Code that has to import a GPL library in the same process (like `engine/magis_engine/grass_session.py`, which runs inside GRASS) stays in its own GPL file that runs as a separate program.
