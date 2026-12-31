// Hash routes, so every page works on GitHub Pages and from a sub-folder without server rewrites.
//   #/                 home            #/gallery          public and shared content
//   #/content          my content      #/item/<id>        item details
//   #/map/<id>         web map viewer  #/map/<id>/edit    map designer   (#/new/map)
//   #/story/<id>       story           #/story/<id>/edit  story builder
//   #/dashboard/<id>   dashboard       #/dashboard/<id>/edit
//   #/portfolio/<id>   portfolio       #/portfolio/<id>/edit
//   #/field/<id>       collect data    #/field/<id>/edit  field app designer
//   #/layer/<id>       hosted layer    #/org              organization (admin)
//   #/account          my account      #/signin
//   #/teams            my teams        #/teams/<id>       a team, its members and what it shares
import { useSyncExternalStore } from "react";

export type Route = { page: string; id?: string; sub?: string; query: URLSearchParams };

function parse(): Route {
  const h = location.hash.replace(/^#\/?/, "");
  const [path, qs] = h.split("?");
  const [page = "home", id, sub] = path.split("/").filter(Boolean).map(decodeURIComponent);
  return { page, id, sub, query: new URLSearchParams(qs || "") };
}

let cur = parse();
const subs = new Set<() => void>();
window.addEventListener("hashchange", () => { cur = parse(); subs.forEach((f) => f()); window.scrollTo(0, 0); });

export const useRoute = () => useSyncExternalStore((f) => (subs.add(f), () => subs.delete(f)), () => cur);
export const go = (path: string) => { location.hash = path.startsWith("#") ? path : "#" + path; };
export const href = (path: string) => "#" + path;
export const APP_PATH: Record<string, string> = { webmap: "map", story: "story", dashboard: "dashboard", portfolio: "portfolio", field: "field", layer: "layer" };
export const openPath = (type: string, id: string, edit = false) => `/${APP_PATH[type] || "item"}/${id}${edit ? "/edit" : ""}`;
