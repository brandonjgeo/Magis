// Writes THIRD_PARTY_NOTICES.md at the repository root: the open source components Magis is built from,
// their licenses, and the license and notice texts of everything shipped inside the installer.
//   node scripts/make-notices.cjs          (run by npm run release, before the build)
// Sources: the npm packages the front end bundles, the Rust crates compiled into the app (cargo metadata),
// and the conda-forge packages pixi installs for the engine on first run (engine/.pixi/envs/default/conda-meta).
const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");

const app = path.resolve(__dirname, "..");
const root = path.resolve(app, "..");
const out = path.join(root, "THIRD_PARTY_NOTICES.md");
const LIC = /^(licen[cs]e|copying|notice|copyright|unlicense)(\b|[-_.].*)?$/i;

const licenseFiles = (dir) => {
  try {
    return fs.readdirSync(dir).filter((f) => LIC.test(f) && fs.statSync(path.join(dir, f)).isFile()).sort()
      .map((f) => ({ file: f, text: fs.readFileSync(path.join(dir, f), "utf8").replace(/\r\n/g, "\n").trim() }))
      .filter((x) => x.text && x.text.length < 200000);
  } catch { return []; }
};

// repository fields come as git+https://, git://, git@host:owner/repo, github:owner/repo or owner/repo
const webUrl = (u) => {
  u = String(u || "").trim().replace(/^git\+/, "").replace(/\.git$/, "").replace(/#.*$/, "");
  if (!u) return "";
  if (/^git@([^:]+):/.test(u)) return u.replace(/^git@([^:]+):/, "https://$1/");
  if (/^(git|ssh):\/\//.test(u)) return u.replace(/^(git|ssh):\/\/(git@)?/, "https://");
  if (/^(github|gitlab|bitbucket):/.test(u)) return u.replace(/^(\w+):/, (m, h) => `https://${h}.${h === "bitbucket" ? "org" : "com"}/`);
  if (/^[\w.-]+\/[\w.-]+$/.test(u)) return `https://github.com/${u}`;
  return u;
};

// ------------------------------------------------------------------ npm (bundled into the app's JavaScript)
function npmPackages() {
  const seen = new Map();
  const find = (name, from) => {
    for (let d = from; ; d = path.dirname(d)) {
      const p = path.join(d, "node_modules", name, "package.json");
      if (fs.existsSync(p)) return p;
      if (d === app || d === path.dirname(d)) return null;
    }
  };
  const walk = (name, from) => {
    const pj = find(name, from);
    if (!pj) return;
    const dir = path.dirname(pj);
    if (seen.has(dir)) return;
    const j = JSON.parse(fs.readFileSync(pj, "utf8"));
    const lic = typeof j.license === "string" ? j.license : j.license?.type || (j.licenses || []).map((l) => l.type || l).join(" OR ") || "see files";
    const repo = typeof j.repository === "string" ? j.repository : j.repository?.url || j.homepage || "";
    seen.set(dir, { name: j.name, version: j.version, license: lic, url: webUrl(repo), files: licenseFiles(dir) });
    for (const d of Object.keys({ ...(j.dependencies || {}), ...(j.optionalDependencies || {}) })) walk(d, dir);
  };
  const pkg = JSON.parse(fs.readFileSync(path.join(app, "package.json"), "utf8"));
  for (const d of Object.keys(pkg.dependencies || {})) walk(d, app);
  // the portal ships its own packages too (the web app, and the Claude SDK bundled into its server)
  const ent = path.join(root, "enterprise");
  const epkg = JSON.parse(fs.readFileSync(path.join(ent, "package.json"), "utf8"));
  for (const d of Object.keys(epkg.dependencies || {})) walk(d, ent);
  return [...seen.values()].filter((p) => !/^@tauri-apps\/cli/.test(p.name));
}

// ------------------------------------------------------------------ Rust crates (compiled into the Magis program)
function cratePackages() {
  let meta;
  try {
    meta = JSON.parse(execFileSync("cargo", ["metadata", "--format-version", "1", "--locked", "--manifest-path", path.join(app, "src-tauri", "Cargo.toml"), "--filter-platform", process.platform === "darwin" ? "aarch64-apple-darwin" : "x86_64-pc-windows-msvc"], { maxBuffer: 1 << 28, encoding: "utf8" }));
  } catch (e) {
    console.warn("cargo metadata failed, Rust crates left out:", e.message.split("\n")[0]);
    return [];
  }
  const byId = new Map(meta.packages.map((p) => [p.id, p]));
  const nodes = new Map(meta.resolve.nodes.map((n) => [n.id, n]));
  const keep = new Set();
  const walk = (id) => {
    if (keep.has(id)) return;
    keep.add(id);
    for (const d of nodes.get(id)?.deps || []) if (d.dep_kinds.some((k) => k.kind === null)) walk(d.pkg);
  };
  walk(meta.resolve.root);
  keep.delete(meta.resolve.root);
  return [...keep].map((id) => byId.get(id)).filter(Boolean).map((p) => ({
    name: p.name, version: p.version, license: p.license || (p.license_file ? "see files" : "unknown"),
    url: p.repository || p.homepage || `https://crates.io/crates/${p.name}`, files: licenseFiles(path.dirname(p.manifest_path)),
  }));
}

// ------------------------------------------------------------------ conda-forge (installed by pixi on first run)
function condaPackages(env) {
  const dir = path.join(root, "engine", ".pixi", "envs", env, "conda-meta");
  if (!fs.existsSync(dir)) { console.warn(`${dir} not found: run pixi install${env === "default" ? "" : " -e " + env} in engine/ first`); return []; }
  return fs.readdirSync(dir).filter((f) => f.endsWith(".json")).map((f) => JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")))
    .map((j) => ({ name: j.name, version: j.version, license: j.license || "unknown", url: `https://anaconda.org/conda-forge/${j.name}` }));
}

const byName = (a, b) => a.name.localeCompare(b.name) || String(a.version).localeCompare(String(b.version));
const cell = (s) => String(s).replace(/\|/g, "\\|").replace(/\n/g, " ");
const table = (list) => ["| Component | Version | License |", "|---|---|---|", ...list.sort(byName).map((p) => `| ${p.url ? `[${cell(p.name)}](${p.url})` : cell(p.name)} | ${cell(p.version)} | ${cell(p.license)} |`)].join("\n");

// identical license texts are printed once, with every component that ships it
function texts(list) {
  const groups = new Map();
  for (const p of list) for (const f of p.files) {
    const key = f.text.replace(/\s+/g, " ");
    if (!groups.has(key)) groups.set(key, { text: f.text, who: new Set() });
    groups.get(key).who.add(`${p.name} ${p.version}`);
  }
  const missing = list.filter((p) => !p.files.length).sort(byName);
  const parts = [...groups.values()].sort((a, b) => [...a.who][0].localeCompare([...b.who][0])).map((g) =>
    `#### ${[...g.who].sort().join(", ")}\n\n\`\`\`text\n${g.text.replace(/```/g, "'''")}\n\`\`\``);
  if (missing.length) parts.push(`#### Components without a license file in their package\n\nThese are distributed under the license named in the table above, whose standard text is reproduced elsewhere in this file or at https://spdx.org/licenses/:\n\n${missing.map((p) => `- ${p.name} ${p.version}: ${p.license}`).join("\n")}`);
  return parts.join("\n\n");
}

const npm = npmPackages(), crates = cratePackages(), conda = condaPackages("default"), grass = condaPackages("grass").filter((p) => p.name === "grass");
const version = JSON.parse(fs.readFileSync(path.join(app, "package.json"), "utf8")).version;
const md = `# Third-party notices

Magis ${version} is open source software, released under the Apache License, Version 2.0 (Apache-2.0). See [LICENSE](LICENSE) and [NOTICE](NOTICE). One file, \`engine/magis_engine/grass_session.py\`, runs inside GRASS GIS with GRASS's own Python library and is licensed GPL-2.0-or-later, like GRASS.

Magis is built on the open source components below. Each one keeps its own license; their copyright holders are named in the license texts. This file is generated by \`app/scripts/make-notices.cjs\`: regenerate it whenever dependencies change.

## 1. Shipped inside the Magis installer

### Rust crates compiled into the app (${crates.length})

${table(crates)}

### JavaScript packages bundled into the app's interface (${npm.length})

${table(npm)}

## 2. Installed on first run, not shipped in the installer

The geoprocessing engine runs in a Python environment that [pixi](https://pixi.sh) installs from conda-forge the first time Magis starts, from \`engine/pixi.lock\`. Those packages are downloaded from conda-forge under their own licenses; their license files are kept with each package in the environment (\`info/licenses\`).

### Engine environment (${conda.length} conda-forge packages)

${table(conda)}

### GRASS GIS (optional, downloaded only when you install it)

GRASS GIS is not part of Magis or its installer. When you choose **Install GRASS GIS** in the Toolbox, pixi downloads it from conda-forge into a separate environment, and Magis runs it as a separate program. GRASS GIS is © the GRASS Development Team, released under GPL-2.0-or-later: https://grass.osgeo.org/about/license/
${grass.length ? `\n${table(grass)}\n` : ""}
## 3. Online services

Basemaps, place search and other online services are provided by their operators under their own terms (OpenFreeMap and OpenStreetMap contributors, NASA GIBS, USGS The National Map, GEBCO, Nominatim, and any service you add). Their attribution is shown on the map while you use them. No service data is shipped with Magis.

Magis can also read, only when you ask for them:

* **Other worlds**: OpenPlanetaryMap (CC BY 4.0), NASA Solar System Treks (NASA/JPL-Caltech, public domain), and the USGS Astrogeology Science Center (public domain) maps of the Moon, Mars, Mercury, Venus, Ceres, Vesta, Jupiter's and Saturn's moons and Pluto.
* **Web data**: Element 84 Earth Search and Microsoft Planetary Computer STAC catalogs (each collection under its own license, such as Copernicus Sentinel data and USDA NAIP), OpenStreetMap through the Overpass API (ODbL), Overture Maps (CDLA Permissive 2.0 and ODbL by theme), geoBoundaries (CC BY 4.0), Copernicus DEM GLO-30 (© DLR e.V. 2010–2014 and © Airbus Defence and Space GmbH 2014–2018, provided under COPERNICUS by the European Union and ESA), and world terrain from Mapzen's Terrarium tiles on AWS Open Data (SRTM, GMTED2010, ETOPO1 and other sources).
* **Coordinate systems**: the EPSG Geodetic Parameter Dataset and IAU planetary systems through PROJ, and datum grids from cdn.proj.org when you turn on grid downloads.
* **Area maps** in the coordinate system picker are drawn from Natural Earth (public domain).

## 4. License and notice texts of the components shipped in the installer

${texts([...crates, ...npm])}
`;
fs.writeFileSync(out, md);
console.log(`Wrote ${path.relative(root, out)}: ${crates.length} crates, ${npm.length} npm packages, ${conda.length} conda packages, ${(md.length / 1024).toFixed(0)} KB`);
