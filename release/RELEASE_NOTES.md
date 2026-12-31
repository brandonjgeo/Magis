# Magis 0.1.0: release notes

Magis is an open source desktop GIS for making maps and doing spatial analysis, with Magis Enterprise for sharing
with your team or publishing to the web. MIT License: free to use, with no licences or seats.

## Download and install

| System | Install | Uninstall | Status |
|---|---|---|---|
| Windows 10 and 11 (64-bit) | `windows/Magis Desktop_0.1.0_x64-setup.exe` (recommended), or `windows/Magis Desktop_0.1.0_x64_en-US.msi` | `windows/Uninstall Magis Desktop.exe`, the **Uninstall Magis Desktop** Start menu shortcut, or Settings › Apps | Tested |
| macOS 11 or later, Apple Silicon (M1 and later) | `macos/Magis Desktop_0.1.0_aarch64.dmg`: open it and drag Magis to Applications | `macos/Uninstall Magis Desktop.command`: double-click it. Everything goes to the Trash. | **Untested**: see below |

Both need [pixi](https://pixi.sh) on the computer. The first start installs the engine (Python, GDAL and the rest, from
conda-forge), which takes a few minutes. That environment isn't in the installer, so the installer stays small and
MIT-licensed.

* Windows: `powershell -ExecutionPolicy ByPass -c "irm -useb https://pixi.sh/install.ps1 | iex"`
* macOS: `curl -fsSL https://pixi.sh/install.sh | sh`

### macOS: untested at this time

The macOS build is new in this release and **has not been built or tested on a Mac yet**. It's provided as a preview.
What to expect:

* It is built on an Apple Silicon Mac with `bash app/scripts/build-macos.sh`. Intel Macs aren't supported.
* Unless it was signed with a Developer ID and notarized, macOS blocks it the first time: right-click Magis in
  Applications and choose **Open**, or allow it in System Settings › Privacy & Security.
* The engine is copied to `~/Library/Application Support/com.magis.desktop/engine` on first start, and pixi installs
  its environment there.
* Magis Enterprise on a Mac starts from Terminal: `open -a "Magis" --args --enterprise`. It needs Node.js, or gets
  it through pixi.
* Saved API keys go in the login Keychain.

Please report what works and what doesn't. Until it has been tested, use Windows for production work.

## What's new

**Agent**
* Carries out the whole job, from analysis to the finished map: symbology, labels, layer order, basemap and a print
  layout. It checks each plan before running it, repairs mistakes, and recovers from failed steps.
* **Data management**: cleans up data and databases and makes them follow your standards and conventions. It can
  check standards, standardize field names (snake_case and others), clean data (text, duplicates, empty fields, bad
  geometry, reprojection), check a GeoPackage and compact it. Fixes write new layers and leave the originals as they were.

**Desktop**
* One **Select** menu: the Select tool, selection by attribute or location, Select all, Switch, Zoom, Table, Export,
  and a single **Clear selection**.
* COGO: the layer to create into, and **New layer…**, are at the top of the COGO tab. By hand, by bearing and
  distance, or from a traverse file.
* Catalog: **Refresh** reloads everything that's open, including a GeoPackage after layers are deleted from it, and
  lists folders and GeoPackages faster.
* About Magis says what Magis is.

**Magis Enterprise**
* AI with any provider: Anthropic, OpenAI, Azure, Gemini, Bedrock, Mistral, Groq, Ollama, LM Studio and more. Paste the
  key for any provider and Save. It's kept encrypted on the server: DPAPI on Windows, the Keychain on macOS, and an
  AES-256-GCM file elsewhere, with its master key outside the data folder.
* Dashboards: a widget's settings open only from its gear.
* Organization menu grouped: Overview, People, Look and feel, Publishing, Features.

**Publishing safety**
* Tokens and keys are never saved, and Magis never creates GitHub Actions secrets or environments.
* Every file is checked before it's published to GitHub Pages, Amazon S3, Azure Storage or a folder. If one holds a
  token or anything shaped like a key, nothing is published, and the message names the file, never the secret.

**License**
* Magis is now MIT-licensed. GRASS GIS is optional, downloaded only if you install it from the Toolbox, and runs as a
  separate program; Magis's small GRASS session script stays GPL-2.0-or-later, like GRASS.

## Known limitations

* The installers need pixi on the target computer; a self-contained engine is roadmap work.
* Team projects are edited by one person at a time.
* PDF and SVG layout exports carry the page as an image.
