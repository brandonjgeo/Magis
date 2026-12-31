// Demo content for a new portal: Cedar Creek layers, a web map, a story, a dashboard and a portfolio.
// npm run seed [-- --data ./data --owner <username> --access public|org|private]
// Run it after the first administrator is set up. It creates no accounts and no passwords.
import "./legacy-env.mjs";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Store } from "./store.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const arg = (k, d) => { const i = process.argv.indexOf("--" + k); return i > 0 ? process.argv[i + 1] : d; };
const dataDir = path.resolve(arg("data", path.join(here, "..", "data")));
const access = arg("access", "public");
const store = new Store(dataDir);
const owner = arg("owner") ? store.findUser(arg("owner")) : store.users.find((u) => u.role === "admin" && !u.disabled);
if (!owner) {
  console.error(store.needsSetup() ? "Set up the portal first: npm start, open it, and create the administrator." : "No such member.");
  process.exit(1);
}
if ([...store.items.values()].some((it) => it.source?.app === "seed")) {
  console.log("The demo content is already here.");
  process.exit(0);
}
const id = () => Math.random().toString(36).slice(2, 10);
const read = (f) => JSON.parse(fs.readFileSync(path.join(here, "..", "seed", f), "utf8"));
const src = { app: "seed" };
const mk = (body) => store.createItem(owner, { access, source: src, ...body });

function layer(file, title, summary, style, tags) {
  const it = mk({ type: "layer", title, summary, tags, data: { style, popup: { enabled: true } } });
  return store.writeLayer(it, read(file));
}
const ZONES = { "R-1": "#f2c66d", "R-2": "#e8a33d", "C-1": "#d95f5f", PUD: "#9c7bd1", AG: "#8fbf6a" };
const parcels = layer("parcels.geojson", "Cedar Creek parcels", "73 parcels with zoning, flood zone, elevation and assessed value.",
  { type: "categorized", field: "zoning", colors: ZONES, show_other: false, stroke: "#ffffff", width: 0.8, fill_opacity: 0.72,
    label: { on: false, field: "address" } }, ["parcels", "zoning"]);
const flood = layer("floodplain.geojson", "100-year floodplain", "The FEMA Zone AE special flood hazard area along Cedar Creek.",
  { type: "single", fill: "#3a8ee6", stroke: "#1d5fa8", width: 1.5, fill_opacity: 0.28 }, ["flood", "FEMA"]);
const creek = layer("cedar_creek.geojson", "Cedar Creek", "The creek centerline.", { type: "single", stroke: "#1f6fd1", width: 3.5 }, ["hydrology"]);
const permits = layer("permits.geojson", "Building permits 2026", "Permits issued this year, placed at each parcel.",
  { type: "categorized", field: "type", colors: { Building: "#e4572e", Remodel: "#f3a712", Pool: "#29b6f6", Fence: "#8d6e63", Floodplain: "#5c6bc0" }, show_other: false,
    radius: 4, stroke: "#ffffff", width: 0.8, marker: "circle" }, ["permits"]);

const bounds = parcels.data.bounds;
const center = [(bounds[0] + bounds[2]) / 2, (bounds[1] + bounds[3]) / 2];
const view = { center, zoom: 15.2, bearing: 0, pitch: 0 };
const wl = (it, title) => ({ id: id(), title: title || it.title, kind: "vector", item: it.id, geometry: it.data.geometry, fields: it.data.fields, visible: true, opacity: 1, style: it.data.style,
  popup: { enabled: true, title: it === parcels ? "{address}" : it === permits ? "{permit_no} · {type}" : "", fields: [] } });
const L = { creek: wl(creek), flood: wl(flood), parcels: wl(parcels), permits: { ...wl(permits), visible: false } };
const map = mk({
  type: "webmap", title: "Cedar Creek floodplain", tags: ["flood", "planning", "demo"],
  summary: "Parcels, permits and the 100-year floodplain along Cedar Creek.",
  data: { basemap: "light", view, legend: true, layers: [L.creek, L.flood, L.permits, L.parcels],
    bookmarks: [{ name: "Whole study area", view }, { name: "Mill Road crossing", view: { center: [-97.742, 30.2612], zoom: 16.6, bearing: 0, pitch: 0 } }] },
});
const flooded = read("parcels.geojson").features.filter((f) => f.properties.flood_zone === "AE");
const atRisk = flooded.reduce((a, f) => a + (f.properties.assessed || 0), 0);

const W = (type, title, x, y, w, h, cfg) => ({ id: id(), type, title, x, y, w, h, cfg });
const dash = mk({
  type: "dashboard", title: "Cedar Creek parcels and permits", tags: ["dashboard", "demo"],
  summary: "Parcels by zoning and flood zone, with this year's permits.",
  data: { theme: { preset: "light" }, columns: 12, row: 56, widgets: [
    W("text", "", 0, 0, 4, 3, { html: "<h3>Cedar Creek</h3><p>Click a bar or a zoning class to filter every widget.</p>" }),
    W("indicator", "Parcels", 4, 0, 2, 3, { source: parcels.id, agg: "count", decimals: 0, extent: true }),
    W("indicator", "In the floodplain", 6, 0, 2, 3, { source: parcels.id, agg: "count", decimals: 0, label: "Zone AE", where: { field: "flood_zone", value: "AE" } }),
    W("indicator", "Assessed value", 8, 0, 2, 3, { source: parcels.id, agg: "sum", field: "assessed", decimals: 1, prefix: "$", compact: true, extent: true }),
    W("indicator", "Permits", 10, 0, 2, 3, { source: permits.id, agg: "count", decimals: 0 }),
    W("map", "Map", 0, 3, 7, 9, { map: map.id, extent_source: true }),
    W("selector", "Zoning", 7, 3, 5, 2, { source: parcels.id, field: "zoning", style: "buttons" }),
    W("chart", "Parcels by flood zone", 7, 5, 5, 4, { source: parcels.id, kind: "donut", category: "flood_zone", agg: "count", sort: "value", limit: 12, interact: true }),
    W("chart", "Assessed value by owner type", 7, 9, 5, 3, { source: parcels.id, kind: "bar", category: "owner_type", agg: "sum", field: "assessed", sort: "value", limit: 12, interact: true }),
    W("chart", "Permits by type", 0, 12, 6, 5, { source: permits.id, kind: "column", category: "type", agg: "count", sort: "value", limit: 12, interact: true }),
    W("table", "Parcels", 6, 12, 6, 5, { source: parcels.id, limit: 200, fields: ["parcel_id", "address", "zoning", "flood_zone", "acres", "assessed"], extent: true }),
  ] },
});

mk({
  type: "story", title: "Living with Cedar Creek", tags: ["flood", "story", "demo"],
  summary: "How the 100-year floodplain shapes the parcels, permits and plans along Cedar Creek.",
  data: { theme: { preset: "tidewater" }, blocks: [
    { id: id(), type: "cover", title: "Living with Cedar Creek", subtitle: "What the 100-year floodplain means for the parcels along the creek", media: "map", map: map.id, layout: "full", overlay: 0.45, byline: "Planning department" },
    { id: id(), type: "text", html: `<p>Cedar Creek runs through the middle of the study area. In a 1-in-100-year flood, water spreads across <b>${flooded.length} of the 73 parcels</b>, which together carry about <b>$${(atRisk / 1e6).toFixed(1)} million</b> in assessed value.</p>` },
    { id: id(), type: "sidecar", media: "map", map: map.id, side: "left", slides: [
      { id: id(), html: "<h3>The creek</h3><p>The creek flows east to west through the study area. The floodplain is widest where the valley flattens out.</p>", view: { ...view, zoom: 15 }, layers: [L.creek.id, L.flood.id] },
      { id: id(), html: "<h3>Parcels in the floodplain</h3><p>Parcels in Zone AE need flood insurance with a federally backed mortgage, and new building there needs a floodplain permit.</p>", view: { ...view, zoom: 15.6 }, layers: [L.creek.id, L.flood.id, L.parcels.id] },
      { id: id(), html: "<h3>Permits this year</h3><p>Turn on the permits and the floodplain permits cluster along the creek.</p>", view: { center: [-97.742, 30.2612], zoom: 16.4, bearing: 0, pitch: 0 }, layers: [L.flood.id, L.permits.id] },
    ] },
    { id: id(), type: "quote", text: "The best time to plan for a flood is before the water rises.", cite: "Floodplain management handbook" },
    { id: id(), type: "heading", text: "Explore the numbers" },
    { id: id(), type: "text", html: "<p>The dashboard below filters as you click: choose a zoning class or a flood zone and everything else follows.</p>" },
    { id: id(), type: "embed", item: dash.id, height: 760 },
    { id: id(), type: "separator" },
  ] },
});

mk({
  type: "portfolio", title: `${owner.name} · Portfolio`, tags: ["portfolio", "demo"], summary: "Selected GIS work.",
  data: { theme: { preset: "topo", accent: "" },
    profile: { name: owner.name, headline: "GIS analyst · floodplain and land use", location: "", bio: "I make maps that help communities plan for water, land and growth.", avatar: owner.avatar || "", email: "", website: "", linkedin: "", github: "" },
    sections: [
      { id: id(), type: "projects", title: "Selected work", layout: "grid", projects: [
        { id: id(), title: "Cedar Creek floodplain", summary: "Web map of parcels and permits in the 100-year floodplain, published from Magis desktop.", item: map.id, year: "2026", role: "Analysis and cartography", tags: ["Flood", "Web map"] },
        { id: id(), title: "Cedar Creek parcels dashboard", summary: "An operations dashboard that filters parcels by zoning and flood zone.", item: dash.id, year: "2026", role: "Design", tags: ["Dashboard"] },
      ] },
      { id: id(), type: "skills", title: "Skills", skills: ["Spatial analysis", "Cartography", "Hydrology", "Python", "SQL", "Magis"] },
      { id: id(), type: "experience", title: "Experience", entries: [{ id: id(), role: "GIS analyst", org: "Planning department", start: "2022", end: "Now", html: "<p>Floodplain mapping, permit review and public maps.</p>" }] },
    ] },
});
if (!store.org.home?.featured?.length) store.setOrg({ home: { featured: [map.id, dash.id] } });
console.log(`Restart the portal server if it's running, so it loads the new content.`);
console.log(`Added the Cedar Creek demo (${access}) for ${owner.username}: 4 layers, a web map, a story, a dashboard and a portfolio.`);
