# Contributing to Magis

Thanks for helping. Bug reports, ideas and pull requests are all welcome.

## Reporting a bug or an idea

Open an issue on GitHub. For a bug, say what you did, what you expected and what happened, with your Windows version and the Magis version from **About Magis**. Leave out API keys, passwords and private data.

## Licensing of contributions

Magis is under the [MIT License](LICENSE). By sending a pull request, you agree that your contribution is licensed under the MIT License too, and that you have the right to contribute it.

Sign off each commit (`git commit -s`) to certify the [Developer Certificate of Origin](https://developercertificate.org): that you wrote the change, or otherwise have the right to submit it under this license.

* **Don't copy code from GPL projects** such as QGIS or GRASS GIS into Magis. Reading their documentation and file formats is fine.
* Code that must import a GPL library in the same process stays in its own GPL file that runs as a separate program, like `engine/magis_engine/grass_session.py`.
* Start new source files with `SPDX-License-Identifier: MIT` in a comment on the first line.
* Never commit secrets: no API keys, tokens or passwords, not even in tests. Use made-up values that can't work.

## Building and testing

You need [pixi](https://pixi.sh), Node.js 20 or later, and Rust (stable). The [developer guide](docs/developer-guide.md) has the details.

```powershell
cd app; npm install; npx tauri dev
```

Before you send a pull request, run the checks for what you changed:

```powershell
cd engine; pixi run test
```
```powershell
cd app; npx tsc --noEmit -p .
```
```powershell
cd enterprise; npx tsc --noEmit -p .; node --test server/test/
```

## Pull requests

* Keep each pull request to one change, and describe what it does and why.
* Add or update tests for behavior you change.
* Update the [user guide](docs/user-guide.md) when something a user sees changes, and add a line to [CHANGELOG.md](CHANGELOG.md).
