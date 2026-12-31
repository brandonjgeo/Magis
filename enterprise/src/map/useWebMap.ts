import { useEffect, useState } from "react";
import { api } from "../api";
import { basemapKey, emptyMap, type WebMap } from "./style";

const cache = new Map<string, Promise<{ title: string; map: WebMap }>>();

/** The definition of a saved web map, by item id. null while loading; error text if it can't be opened. */
export function useWebMap(id?: string | null): { map: WebMap | null; title: string; error: string } {
  const [s, setS] = useState<{ map: WebMap | null; title: string; error: string }>({ map: null, title: "", error: "" });
  useEffect(() => {
    if (!id) { setS({ map: null, title: "", error: "" }); return; }
    if (!cache.has(id)) {
      const p = api.item(id).then((it) => ({ title: it.title, map: { ...emptyMap(), ...it.data, basemap: basemapKey(it.data?.basemap) } as WebMap }));
      p.catch(() => cache.delete(id));
      cache.set(id, p);
    }
    let alive = true;
    cache.get(id)!.then((r) => alive && setS({ ...r, error: "" })).catch((e) => alive && setS({ map: null, title: "", error: e.message }));
    return () => { alive = false; };
  }, [id]);
  return s;
}
export const forgetWebMap = (id: string) => cache.delete(id);
