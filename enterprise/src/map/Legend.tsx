import { classes, classSymbol, patchSVG } from "./symbols";
import { drawnLayers, type WebGroup, type WebLayer } from "./style";

export function Patch({ l, sym, w = 22, h = 16 }: { l: WebLayer; sym?: any; w?: number; h?: number }) {
  if (l.kind !== "vector") return <span className="patch img" style={{ width: w, height: h }} />;
  return <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`} aria-hidden="true" dangerouslySetInnerHTML={{ __html: patchSVG(l.geometry, sym ?? l.style ?? {}, w, h, "p" + l.id) }} />;
}

export default function Legend({ layers, groups, compact }: { layers: WebLayer[]; groups?: WebGroup[]; compact?: boolean }) {
  const shown = drawnLayers(layers, groups).filter((l) => l.visible);
  if (!shown.length) return <p className="mute small">No visible layers.</p>;
  const title = new Map((groups || []).map((g) => [g.id, g.title]));
  return (
    <div className={"legend" + (compact ? " compact" : "")}>
      {shown.map((l, i) => {
        const cls = l.kind === "vector" ? classes(l) : [];
        const head = l.group && title.has(l.group) && shown[i - 1]?.group !== l.group ? title.get(l.group) : null;
        return (
          <div key={l.id} className={"lg" + (l.group && title.has(l.group) ? " ing" : "")}>
            {head && <h4 className="lggroup">{head}</h4>}
            <b>{l.title}</b>
            {l.kind !== "vector" ? <div className="lrow"><Patch l={l} /><span>{l.kind === "image" ? "Image" : "Tiles"}</span></div>
              : !cls.length ? <div className="lrow"><Patch l={l} /><span>{l.style?.field && l.style?.type === "heatmap" ? l.style.field : ""}</span></div>
              : <>
                {l.style?.field && <small className="mute">{l.style.field}</small>}
                {cls.map((c, i) => <div key={i} className="lrow"><Patch l={l} sym={classSymbol(l, c)} /><span>{c.label}</span></div>)}
              </>}
          </div>
        );
      })}
    </div>
  );
}
