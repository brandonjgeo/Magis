// Add data: one pane for every source. The list on the left groups them (this computer, the open web,
// services, connections); the source fills the rest. It replaced the Add data dialog and the Web data pane.
import { useEffect } from "react";
import { I } from "../icons";
import { set, useStore } from "../store";
import { AddFiles, AddTiles, AddUrl, Connections, RestService } from "./Modals";
import { PortalAdd } from "./Portal";
import { Elevation, Features, Imagery, useWebCats } from "./WebData";

type Src = { id: string; label: string; icon: string; hint: string; web?: boolean };
const GROUPS: [string, Src[]][] = [
  ["Create", [
    { id: "create", label: "New data", icon: "pen", hint: "An empty point, line or polygon layer to draw into" },
  ]],
  ["This computer", [
    { id: "files", label: "Files", icon: "folder", hint: "GeoPackage, GeoJSON, GeoTIFF, LAS, PDF, …" },
  ]],
  ["Open web data", [
    { id: "imagery", label: "Imagery", icon: "image", hint: "Sentinel, Landsat, NAIP (STAC)", web: true },
    { id: "features", label: "Features", icon: "loc", hint: "OpenStreetMap, Overture, boundaries", web: true },
    { id: "elevation", label: "Elevation", icon: "mountain", hint: "Copernicus 30 m DEM", web: true },
    { id: "url", label: "Cloud or URL", icon: "globe", hint: "COG, GeoParquet, PMTiles, Zarr, STAC" },
  ]],
  ["Services", [
    { id: "server", label: "OGC server", icon: "server", hint: "OGC API, WMS, WMTS, WFS, WCS" },
    { id: "rest", label: "REST service", icon: "server", hint: "ArcGIS Feature, Map and Image services" },
    { id: "tiles", label: "Tile URL", icon: "stack", hint: "XYZ {z}/{x}/{y} tiles" },
  ]],
  ["Connections", [
    { id: "db", label: "Database", icon: "db", hint: "PostGIS, SpatiaLite, SQL Server" },
    { id: "portal", label: "Magis Enterprise", icon: "share", hint: "Your organization's portal" },
  ]],
];

export function AddPane() {
  const src = useStore((s) => s.addSrc || "files");
  const off: string[] = useStore((s) => (s.org as any)?.extensions?.disabled || []);
  const world = useStore((s) => (s.project as any)?.world || "Earth");
  const groups = GROUPS.map(([g, list]) => [g, list.filter((x) => !(x.web && off.includes("webdata")))] as [string, Src[]]).filter(([, l]) => l.length);
  const all = groups.flatMap(([, l]) => l);
  const cur = all.find((x) => x.id === src) || all[0];
  useEffect(() => { if (cur.id !== src) set({ addSrc: cur.id }); }, [cur.id, src]);
  return (
    <div className="addpane">
      <nav className="addnav" aria-label="Where the data comes from">
        {groups.map(([g, list]) => (
          <div key={g} className="addgrp">
            <div className="grp">{g}</div>
            {list.map((x) => (
              <button key={x.id} className="addsrc" aria-current={x.id === cur.id ? "true" : undefined} title={x.hint} onClick={() => set({ addSrc: x.id })}>
                <I n={x.icon} size={16} /><span>{x.label}</span>
              </button>
            ))}
          </div>
        ))}
      </nav>
      <section className="addbody" aria-label={cur.label}>
        <h3 className="addh">{cur.label}<small>{cur.hint}</small></h3>
        {cur.web && world !== "Earth" && <p className="warn" style={{ marginTop: 0 }}>These sources cover Earth. Switch the world back to Earth in the basemap menu to use them.</p>}
        {cur.web ? <Web id={cur.id} /> : null}
        {cur.id === "create" && <CreateData />}
        {cur.id === "files" && <AddFiles />}
        {cur.id === "url" && <AddUrl />}
        {cur.id === "server" && <Connections kind="server" />}
        {cur.id === "rest" && <RestService />}
        {cur.id === "tiles" && <AddTiles />}
        {cur.id === "db" && <Connections kind="database" />}
        {cur.id === "portal" && <PortalAdd />}
      </section>
    </div>
  );
}

const KINDS: [string, string, string, string][] = [
  ["point", "Point", "●", "Wells, trees, sample sites, signs"],
  ["line", "Line", "╱", "Roads, streams, pipes, boundaries; with arcs and tangent curves"],
  ["polygon", "Polygon", "⬠", "Parcels, zones, buildings, footprints"],
  ["multipoint", "Multipoint", "⁘", "Several points as one feature"],
  ["table", "Table", "▦", "Rows with no shape, such as inspections"],
];

/** Make an empty layer in the project's geodatabase, then start drawing into it. */
function CreateData() {
  const home = useStore((s) => s.project?.home || "");
  const gdb = useStore((s) => (s.project as any)?.default_gdb || "");
  const where = gdb || (home ? `${home}\\edits.gpkg` : "");
  const open = (k: string) => set({ modal: { kind: "newfc", data: { workspace: where, add: true, template: k !== "table", shape: k } } });
  if (!where) return <p className="note">Open or save a project first: new data goes into the project's geodatabase.</p>;
  return (
    <div className="createdata">
      <div className="kinds">
        {KINDS.map(([k, label, glyph, hint]) => (
          <button key={k} className="kind" onClick={() => open(k)}>
            <span className={`g ${k}`}>{glyph}</span>
            <span><b>{label}</b><small>{hint}</small></span>
          </button>
        ))}
      </div>
      <p className="note">It's made in <b>{where.split(/[\\/]/).pop()}</b>{gdb ? "" : " (made if it doesn't exist yet)"} with the coordinate system you choose, added to the map, and the Edit pane opens to draw the first feature. To make it somewhere else, right-click a folder or geodatabase in the Catalog and choose New.</p>
    </div>
  );
}

function Web({ id }: { id: string }) {
  const cats = useWebCats();
  return <div className="webdata">{id === "imagery" ? <Imagery cats={cats} /> : id === "features" ? <Features cats={cats} /> : <Elevation />}</div>;
}
