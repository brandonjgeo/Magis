# SPDX-License-Identifier: Apache-2.0
"""GIS Pro Enterprise client: sign in to a portal, publish layers and maps, add portal content.

The sign-in token lives only in this engine process's memory; it is never written to disk.
The portal address and username are remembered in the organization settings so the next
sign-in is quicker. Passwords are sent to the portal once and never stored.
"""
from __future__ import annotations

import json
import math
import os
import urllib.error
import urllib.parse
import urllib.request
import uuid
from pathlib import Path

import numpy as np

from . import data_access as da
from . import portal_github, project
from .registry import ToolError

_session: dict = {}
TIMEOUT = 180


def _base(url: str) -> str:
    u = str(url or "").strip()
    if not u:
        raise ToolError("Enter the portal address, for example http://localhost:8790")
    if not urllib.parse.urlparse(u).scheme:
        u = "http://" + u
    p = urllib.parse.urlparse(u)
    if p.scheme not in ("http", "https") or not p.netloc:
        raise ToolError("The portal address must start with http:// or https://")
    path = p.path.split("#")[0].rstrip("/")
    if path.endswith("/index.html"):
        path = path[: -len("/index.html")]
    return f"{p.scheme}://{p.netloc}{path}"


def _local(url: str) -> bool:
    host = urllib.parse.urlparse(url).hostname or ""
    return host in ("localhost", "127.0.0.1", "::1") or host.endswith(".localhost")


def _request(method: str, path: str, body=None, raw: bytes | None = None, content_type: str | None = None,
             token: str | None = None, base: str | None = None, want: str = "json"):
    if _session.get("kind") == "github" and base is None:
        return _gh_request(method, path, body, raw, content_type, want)
    base = base or _session.get("url")
    if not base:
        raise ToolError("Sign in to GIS Pro Enterprise first.")
    headers = {"Accept": "application/json", "User-Agent": "GIS Pro desktop"}
    tok = token if token is not None else _session.get("token")
    if tok:
        headers["Authorization"] = f"Bearer {tok}"
    data = None
    if raw is not None:
        data, headers["Content-Type"] = raw, content_type or "application/octet-stream"
    elif body is not None:
        data, headers["Content-Type"] = json.dumps(body).encode(), "application/json"
    req = urllib.request.Request(f"{base}/api/{path}", data=data, method=method, headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=TIMEOUT) as r:
            payload = r.read()
    except urllib.error.HTTPError as e:
        try:
            msg = json.loads(e.read().decode("utf-8", "replace")).get("error")
        except Exception:  # noqa: BLE001
            msg = None
        if e.code == 401 and path != "auth/login":
            _session.pop("token", None)
            _session.pop("user", None)
            msg = msg or "Your portal sign-in has ended. Sign in again."
        raise ToolError(msg or f"The portal answered {e.code}.") from None
    except urllib.error.URLError as e:
        raise ToolError(f"Can't reach the portal at {base}. Check the address and that it's running. ({e.reason})") from None
    if want == "bytes":
        return payload
    return json.loads(payload.decode("utf-8")) if payload else None


# ----------------------------------------------------------------- session
def status() -> dict:
    saved = project.org_settings().get("portal", {})
    gh = _session.get("info") if _session.get("kind") == "github" else None
    u = _session.get("url") or saved.get("url") or ""
    return {"signed_in": bool(_session.get("token")), "kind": _session.get("kind") or saved.get("kind") or "portal", "url": u,
            "username": (_session.get("user") or {}).get("username") or saved.get("username", ""),
            "user": _session.get("user"), "org": _session.get("org"), "insecure": bool(u) and u.startswith("http://") and not _local(u),
            "github_repo": (gh or {}).get("repo") or saved.get("github_repo", ""), "pages": (gh or {}).get("pages"),
            "has_site": _session.get("has_site"), "html_url": (gh or {}).get("html_url"),
            "site_app": bool(portal_github.site_app_dir())}


# ----------------------------------------------------------------- GitHub Pages
def connect_github(repo: str, token: str = "", token_env: str = "") -> dict:
    """Use a GitHub repository served by Pages as the place to publish. The token stays in memory."""
    tok = token or (os.environ.get(token_env.strip()) if token_env else "") or ""
    if not tok:
        raise ToolError(f"Paste a GitHub token, or set the {token_env} environment variable." if token_env else "Paste a GitHub token that can write to the repository.")
    gh = portal_github.GitHub(repo, tok)
    info = gh.info()
    if info["role"] == "viewer":
        raise ToolError(f'This token can read {info["repo"]} but not change it. Give it "Contents: Read and write" access.')
    user = {**gh.user(), "role": info["role"]}
    site = gh.read_json("site/site.json")
    _session.clear()
    _session.update(kind="github", token="github", gh=gh, info=info, user=user, has_site=site is not None,
                    org=(site or {}).get("org", {}).get("name") or info["repo"], site=portal_github.GitHubSite(gh, user))
    project.save_org_settings({"portal": {"kind": "github", "github_repo": info["repo"]}})
    project.audit("portal.github_connect", {"repo": info["repo"], "user": user["username"]})
    _profile_from(user, info["repo"])
    return status()


def setup_site(org_name: str = "") -> dict:
    """Put the GIS Pro web app in the repository and turn on Pages, so it's a site visitors can open."""
    if _session.get("kind") != "github":
        raise ToolError("Connect to a GitHub repository first.")
    app = portal_github.site_app_dir()
    if not app:
        raise ToolError("The GIS Pro site app isn't installed with this copy of GIS Pro. Build it with npm run build in the enterprise folder.")
    _session["site"].install_app(app, org_name or None)
    pages_on = _session["gh"].enable_pages()
    _session["has_site"] = True
    _session["org"] = org_name or _session.get("org")
    project.audit("portal.github_setup", {"repo": _session["info"]["repo"], "pages": pages_on})
    return {**status(), "pages_on": pages_on}


def _gh_request(method, path, body=None, raw=None, content_type=None, want="json"):
    """The portal API, answered from the GitHub repository (as the web app's GitHub mode does)."""
    gh, site, user = _session["gh"], _session["site"], _session["user"]
    p, _, qs = path.partition("?")
    q = dict(urllib.parse.parse_qsl(qs))
    parts = p.split("/")
    if not _session.get("has_site") and method != "GET":
        raise ToolError("This repository doesn't have a GIS Pro site yet. Choose Set up the site first.")

    def read_item(i):
        it = gh.read_json(f"site/items/{i}.json")
        if not it:
            raise ToolError("That item isn't on the site.")
        return it

    def plain(it):
        return {k: v for k, v in it.items() if k not in ("can_edit", "layer", "layers")}

    def need(it):
        if user["role"] != "admin" and it.get("owner") != user["id"]:
            raise ToolError("Only the item's owner or a repository admin can change it.")

    def out(it):
        return {**portal_github.summarize(it), "data": it.get("data"), "can_edit": True}

    if p == "auth/logout":
        return None
    if p == "uploads":
        return {"url": site.upload(raw, content_type)}
    if p == "items" and method == "GET":
        items = (gh.read_json("site/site.json") or {}).get("items", [])
        if q.get("type"):
            items = [i for i in items if i.get("type") == q["type"]]
        if q.get("mine"):
            items = [i for i in items if i.get("owner") == user["id"]]
        if q.get("q"):
            k = q["q"].lower()
            items = [i for i in items if k in " ".join([i.get("title", ""), i.get("summary", ""), *i.get("tags", [])]).lower()]
        return items
    if p == "items" and method == "POST":
        b = dict(body or {})
        fc = b.pop("geojson", None)
        return out(site.save_layer(b, fc) if fc is not None else site.save_item(b))
    if parts[0] == "items" and len(parts) > 1:
        i, sub = parts[1], (parts[2] if len(parts) > 2 else "")
        if not sub and method == "GET":
            return out(read_item(i))
        if not sub and method in ("PUT", "PATCH"):
            cur = read_item(i)
            need(cur)
            patch = {k: v for k, v in (body or {}).items() if k not in ("id", "owner", "created")}
            return out(site.save_item({**plain(cur), **patch}))
        if sub == "data" and method == "GET":
            b = gh.read(f"site/layers/{i}.geojson")
            if b is None:
                raise ToolError("This layer has no features on the site.")
            return b if want == "bytes" else json.loads(b)
        if sub == "data" and method == "PUT":
            cur = read_item(i)
            need(cur)
            return out(site.save_layer(plain(cur), body))
    raise ToolError("That isn't available on a GitHub Pages site.")


def _profile_from(user: dict, where: str) -> None:
    """Carry the portal account's name, picture and role into GIS Pro desktop's profile.

    The role (Viewer, Creator or Administrator) is what the profile shows as the person's role; the portal
    sets it, so it follows the account. Name and picture come over when the portal has them.
    """
    if not user:
        return
    cur = dict(project.org_settings().get("user") or {})
    name = (user.get("name") or "").strip() or cur.get("name", "")
    new = {**cur, "name": name, "role": user.get("role") or cur.get("role", ""), "role_from": where}
    if name and name != cur.get("name"):
        new["initials"] = "".join(w[0] for w in name.split() if w)[:2].upper()
    if user.get("avatar"):
        new["avatar"] = user["avatar"]
    project.save_org_settings({"user": new})


def sign_in(url: str, username: str, password: str) -> dict:
    base = _base(url)
    try:
        h = _request("GET", "health", base=base, token="")
    except ToolError as e:
        raise ToolError(f"{e} Is this a GIS Pro Enterprise portal?") from None
    if not h or h.get("product") != "GIS Pro Enterprise":
        raise ToolError("That address isn't a GIS Pro Enterprise portal server.")
    r = _request("POST", "auth/login", {"username": username, "password": password, "client": "gispro-desktop"}, base=base, token="")
    _session.clear()
    _session.update(kind="portal", url=base, token=r["token"], user=r["user"], org=h.get("org"))
    project.save_org_settings({"portal": {"kind": "portal", "url": base, "username": r["user"]["username"]}})
    project.audit("portal.sign_in", {"portal": base, "username": r["user"]["username"]})
    if r["user"].get("must_change_password"):
        raise ToolError("Your account has a temporary password. Sign in to the portal in a web browser to choose your own, then sign in here.")
    _profile_from(r["user"], h.get("org") or base)
    return status()


def sign_out() -> dict:
    if _session.get("kind") == "github":
        _session.clear()
        return status()
    if _session.get("token"):
        try:
            _request("POST", "auth/logout", {})
        except ToolError:
            pass
    url = _session.get("url")
    _session.clear()
    if url:
        _session["url"] = url
    return status()


def _need_creator():
    u = _session.get("user")
    if not u or not _session.get("token"):
        raise ToolError("Sign in to GIS Pro Enterprise first.")
    if u.get("role") not in ("creator", "admin"):
        raise ToolError("Publishing needs a Creator account. Ask a portal administrator to change your role.")


def items(type: str | None = None, q: str | None = None, mine: bool = False) -> list[dict]:
    qs = urllib.parse.urlencode({k: v for k, v in {"type": type, "q": q, "mine": "1" if mine else None}.items() if v})
    return _request("GET", f"items?{qs}")


def portal_link(item: dict) -> str:
    kind = {"webmap": "map", "story": "story", "dashboard": "dashboard", "portfolio": "portfolio", "layer": "layer"}.get(item.get("type"), "item")
    if _session.get("kind") == "github":
        return f"{_session['info']['pages']}#/{kind}/{item['id']}"
    return f"{_session.get('url')}/#/{kind}/{item['id']}"


# ----------------------------------------------------------------- publishing
def render_raster(path: str, style: dict, max_px: int = 2048) -> tuple[bytes, list[list[float]]]:
    """The raster drawn with its style into one web-mercator PNG, with its lon/lat corners."""
    import rasterio
    from rasterio.enums import Resampling
    from rasterio.transform import from_bounds
    from rasterio.warp import reproject, transform_bounds
    from pyproj import Transformer
    t = style.get("type", "stretch")
    bands = style.get("bands", [1, 2, 3]) if t == "rgb" else [int(style.get("band", 1))]
    with rasterio.open(path) as src:
        if src.crs is None:
            raise ToolError("This raster has no coordinate system, so it can't be placed on a web map. Georeference it first.")
        b = transform_bounds(src.crs, "EPSG:3857", *src.bounds, densify_pts=21)
        w, h = b[2] - b[0], b[3] - b[1]
        native = max(src.width, src.height)
        long_side = max(64, min(max_px, native))
        ow, oh = (long_side, max(1, round(long_side * h / w))) if w >= h else (max(1, round(long_side * w / h)), long_side)
        dst_t = from_bounds(*b, ow, oh)
        arrays, valid = [], np.zeros((oh, ow), dtype=bool)
        for bi in bands:
            dst = np.full((oh, ow), np.nan, dtype="float32")
            reproject(source=rasterio.band(src, bi), destination=dst, dst_transform=dst_t, dst_crs="EPSG:3857",
                      resampling=Resampling.nearest if t == "unique" else Resampling.bilinear, src_nodata=src.nodata,
                      dst_nodata=np.nan, init_dest_nodata=True)
            arrays.append(dst)
            valid |= np.isfinite(dst)
    lat = math.degrees(math.atan(math.sinh(((b[1] + b[3]) / 2) / 6378137.0)))
    cell_m = (w / ow) * math.cos(math.radians(lat))
    st = dict(style)
    if st.get("hillshade") and "z_factor" not in st:
        st["z_factor"] = float(style.get("z_to_m", 1.0)) * float(style.get("hs_exaggeration", 1.0))
    png = da.png_bytes(da.colorize(arrays, st, valid, cell_m))
    tr = Transformer.from_crs("EPSG:3857", "EPSG:4326", always_xy=True)
    (w_, n_), (e_, s_) = tr.transform(b[0], b[3]), tr.transform(b[2], b[1])
    return png, [[w_, n_], [e_, n_], [e_, s_], [w_, s_]]


def render_elevation(path: str, style: dict, max_px: int = 1024) -> tuple[bytes, list[list[float]], float] | None:
    """A single-band raster's values as one Terrarium-encoded web-mercator PNG (metres), so a web map can raise it in 3D.
    Returns the PNG, its lon/lat corners and the height used where the raster has no data; None for colour images."""
    import rasterio
    from rasterio.enums import Resampling
    from rasterio.transform import from_bounds
    from rasterio.warp import reproject, transform_bounds
    from pyproj import Transformer
    if style.get("type") == "rgb":
        return None
    with rasterio.open(path) as src:
        if src.crs is None or src.count < 1:
            return None
        b = transform_bounds(src.crs, "EPSG:3857", *src.bounds, densify_pts=21)
        w, h = b[2] - b[0], b[3] - b[1]
        long_side = max(64, min(max_px, max(src.width, src.height)))
        ow, oh = (long_side, max(1, round(long_side * h / w))) if w >= h else (max(1, round(long_side * w / h)), long_side)
        dst = np.full((oh, ow), np.nan, dtype="float64")
        reproject(source=rasterio.band(src, int(style.get("band", 1))), destination=dst, dst_transform=from_bounds(*b, ow, oh),
                  dst_crs="EPSG:3857", resampling=Resampling.bilinear, src_nodata=src.nodata, dst_nodata=np.nan, init_dest_nodata=True)
        crs_text = str(src.crs).lower()
    z_to_m = float(style.get("z_to_m", 0.3048006096 if ("ft" in crs_text or "2277" in crs_text) else 1.0))
    valid = np.isfinite(dst)
    if not valid.any():
        return None
    dst = dst * z_to_m
    base = float(np.nanmin(dst))
    v = np.where(valid, dst, base) + 32768.0
    r, g, bch = np.floor(v / 256), np.floor(v % 256), np.floor((v - np.floor(v)) * 256)
    rgba = np.stack([r, g, bch, np.full_like(r, 255)], axis=-1).clip(0, 255).astype("uint8")
    tr = Transformer.from_crs("EPSG:3857", "EPSG:4326", always_xy=True)
    (w_, n_), (e_, s_) = tr.transform(b[0], b[3]), tr.transform(b[2], b[1])
    return da.png_bytes(rgba), [[w_, n_], [e_, n_], [e_, s_], [w_, s_]], base


def _find_existing(ws, l) -> dict | None:
    """A layer this project published before, so publishing again updates it instead of copying it."""
    me = (_session.get("user") or {}).get("id")
    for it in items(type="layer", mine=True):
        src = it.get("source") or {}
        if it.get("owner") == me and src.get("app") == "GIS Pro desktop" and src.get("project") == ws.name and src.get("layer") == l.name:
            return it
    return None


def publish_layer(ws, layer_id: str, title: str | None = None, access: str = "private", summary: str = "",
                  tags=None, overwrite: bool = True) -> dict:
    """Publish one desktop layer as a hosted layer: vector features, or a raster drawn as an image."""
    _need_creator()
    l = ws.get(layer_id)
    source = {"app": "GIS Pro desktop", "project": ws.name, "layer": l.name}
    meta = {"title": title or l.name, "access": access, "summary": summary, "tags": tags or [], "source": source}
    existing = _find_existing(ws, l) if overwrite else None
    if l.kind == "vector" and l.geometry:
        fc = da.to_geojson(ws.read(l))
        for f in fc.get("features", []):
            f.get("properties", {}).pop("__fid", None)
        data = {"style": l.style, "popup": {"enabled": True}}
        if existing:
            _request("PUT", f"items/{existing['id']}/data", fc)
            it = _request("PUT", f"items/{existing['id']}", {**meta, "data": {**(_request('GET', f"items/{existing['id']}").get('data') or {}), **data}})
        else:
            it = _request("POST", "items", {"type": "layer", **meta, "geojson": fc, "data": data})
    elif l.kind == "raster":
        png, corners = render_raster(l.source, l.style or {})
        url = _request("POST", "uploads", raw=png, content_type="image/png")["url"]
        data = {"kind": "image", "url": url, "coordinates": corners, "opacity": l.opacity,
                "bounds": [corners[3][0], corners[3][1], corners[1][0], corners[1][1]]}
        el = render_elevation(l.source, l.style or {})
        if el:  # its values too, so the web map can show it as a 3D surface
            epng, ecorners, base = el
            eurl = _request("POST", "uploads", raw=epng, content_type="image/png")["url"]
            data["elevation"] = {"url": eurl, "coordinates": ecorners, "base": base, "encoding": "terrarium"}
            if (l.style or {}).get("surface"):
                data["surface"] = {"on": True, "exaggeration": float(l.style.get("surface_exag", 1))}
        if existing:
            it = _request("PUT", f"items/{existing['id']}", {**meta, "data": data})
        else:
            it = _request("POST", "items", {"type": "layer", **meta, "data": data})
    else:
        raise ToolError(f"{l.name}: only vector layers and rasters can be published. Tile and web service layers go into web maps as links.")
    project.audit("portal.publish_layer", {"portal": _session.get("url"), "layer": l.name, "item": it["id"], "access": access})
    return {**it, "link": portal_link(it), "updated": bool(existing)}


def _web_layer(l, it: dict | None) -> dict | None:
    lid = l.id
    if it and (it.get("data") or {}).get("kind") == "image":
        d = it["data"]
        st = {"surface": True, "surface_exag": float((l.style or {}).get("surface_exag", 1))} if (l.style or {}).get("surface") and d.get("elevation") else {}
        return {"id": lid, "title": l.name, "kind": "image", "item": it["id"], "url": d["url"], "coordinates": d["coordinates"], "elevation": d.get("elevation"), "visible": l.visible, "opacity": l.opacity, "style": st}
    if it:
        d = it.get("data") or {}
        return {"id": lid, "title": l.name, "kind": "vector", "item": it["id"], "geometry": l.geometry, "fields": d.get("fields"),
                "visible": l.visible, "opacity": l.opacity, "style": l.style, "popup": {"enabled": True}}
    if l.kind == "tiles" and str(l.source).startswith(("http://", "https://")):
        return {"id": lid, "title": l.name, "kind": "tiles", "url": l.source, "visible": l.visible, "opacity": l.opacity, "style": {}}
    return None


def publish_map(ws, title: str, access: str = "private", summary: str = "", tags=None, layer_ids=None,
                view: dict | None = None, map_item: str | None = None) -> dict:
    """Publish the map: each layer as a hosted layer, then a web map that draws them with their desktop symbology."""
    _need_creator()
    chosen = [l for l in ws.layers if (layer_ids is None or l.id in layer_ids)]
    if not chosen:
        raise ToolError("Choose at least one layer to publish.")
    out_layers, skipped, published = [], [], []
    for l in chosen:  # desktop order is top first, same as a web map
        it = None
        if (l.kind == "vector" and l.geometry) or l.kind == "raster":
            try:
                it = publish_layer(ws, l.id, access=access, tags=tags)
                published.append(it)
            except ToolError as e:
                skipped.append(f"{l.name}: {e}")
                continue
        wl = _web_layer(l, it)
        if wl and getattr(l, "attribution", None):
            wl["attribution"] = l.attribution  # the data's credit goes with it
        if wl:
            if getattr(l, "group", None):
                wl["group"] = l.group
            out_layers.append(wl)
        elif not it:
            skipped.append(f"{l.name}: this kind of layer can't be published yet")
    v = view or ws.view or {}
    basemap = {"terrain": "topo"}.get(ws.basemap, ws.basemap) or "light"
    data = {"basemap": basemap, "view": {"center": v.get("center") or [-98.5, 39.5], "zoom": v.get("zoom", 4), "bearing": v.get("bearing", 0), "pitch": v.get("pitch", 0)},
            "layers": out_layers, "legend": True,
            # group layers come along: the web map shows the same groups, on or off as on the desktop
            "groups": [{"id": g["id"], "title": g["name"], "visible": g.get("visible", True), "open": g.get("open", True)}
                       for g in getattr(ws, "groups", []) if any(w.get("group") == g["id"] for w in out_layers)],
            "bookmarks": [{"name": b["name"], "view": _bm_view(b)} for b in (ws.bookmarks or []) if _bm_view(b)]}
    meta = {"type": "webmap", "title": title or ws.name, "summary": summary, "tags": tags or [], "access": access,
            "source": {"app": "GIS Pro desktop", "project": ws.name}, "data": data}
    if map_item:
        it = _request("PUT", f"items/{map_item}", meta)
    else:
        it = _request("POST", "items", meta)
    project.audit("portal.publish_map", {"portal": _session.get("url"), "map": it["id"], "layers": len(out_layers), "access": access})
    return {"map": {**it, "link": portal_link(it)}, "layers": published, "skipped": skipped}


def _bm_view(b: dict) -> dict | None:
    bb = b.get("bounds")
    if b.get("view"):
        return b["view"]
    if not bb or len(bb) != 4:
        return None
    cx, cy = (bb[0] + bb[2]) / 2, (bb[1] + bb[3]) / 2
    span = max(abs(bb[2] - bb[0]), abs(bb[3] - bb[1]) * 1.4, 1e-6)
    return {"center": [cx, cy], "zoom": max(1.0, min(19.0, math.log2(360 / span))), "bearing": 0, "pitch": 0}


# ----------------------------------------------------------------- adding portal content
def add_item(ws, item_id: str) -> dict:
    """Add a hosted layer, or every layer of a web map, to the desktop map."""
    it = _request("GET", f"items/{urllib.parse.quote(item_id)}")
    added, skipped = [], []
    if it["type"] == "layer":
        added += _add_layer(ws, it, it.get("data", {}).get("style"), it["title"], skipped)
    elif it["type"] == "webmap":
        groups = {g.get("id"): g for g in (it.get("data") or {}).get("groups") or [] if g.get("id")}
        made: dict[str, str] = {}  # the web map's group id -> the desktop group id

        def into_group(new, wl):
            g = groups.get(wl.get("group"))
            if not g or not new:
                return
            if g["id"] not in made:
                gid = "g" + uuid.uuid4().hex[:8]
                made[g["id"]] = gid
                ws.groups.append({"id": gid, "name": g.get("title") or "Group", "visible": g.get("visible", True), "open": g.get("open", True)})
            for l in new:
                l.group = made[g["id"]]
        for wl in reversed((it.get("data") or {}).get("layers", [])):
            before = len(added)
            if wl.get("kind") == "vector" and wl.get("item"):
                try:
                    li = _request("GET", f"items/{wl['item']}")
                    added += _add_layer(ws, li, wl.get("style"), wl.get("title") or li["title"], skipped, visible=wl.get("visible", True), opacity=wl.get("opacity", 1))
                except ToolError as e:
                    skipped.append(f"{wl.get('title')}: {e}")
            elif wl.get("kind") == "tiles" and wl.get("url"):
                added += ws.add_data(wl["url"], None, wl.get("title") or "Tile layer")
            else:
                skipped.append(f"{wl.get('title')}: image layers open on the portal only for now")
            into_group(added[before:], wl)
        ws.tidy_groups()
    else:
        raise ToolError("Stories, dashboards and portfolios open in the portal. Add a web map or a hosted layer instead.")
    return {"added": [l.to_dict() for l in added], "skipped": skipped, "title": it["title"]}


def _add_layer(ws, it: dict, style, name: str, skipped: list, visible=True, opacity=1.0):
    d = it.get("data") or {}
    if d.get("kind") == "image":
        skipped.append(f"{name}: image layers open on the portal only for now")
        return []
    raw = _request("GET", f"items/{it['id']}/data", want="bytes")
    folder = Path(ws.home) / "portal"
    folder.mkdir(parents=True, exist_ok=True)
    from .workspace import slug
    path = folder / f"{slug(it['title']) or 'layer'}_{it['id'][:6]}.geojson"
    path.write_bytes(raw)
    layers = ws.add_data(str(path), None, name)
    for l in layers:
        if style:
            l.style = style
        l.visible, l.opacity = visible, opacity
    return layers
