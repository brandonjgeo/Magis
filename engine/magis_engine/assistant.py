"""The Magis agent: plans and orchestrates GIS work on the user's behalf.

The agent turns a request into a plan of tool calls: Magis's own geoprocessing tools and
the tools of any MCP servers the user connected. The app shows the plan; it runs when the
user presses Run plan, or straight away when the user turned on "Run plans without asking".
Every step goes through the same tool runner as the user's dialogs, lands in History as
Python, writes results to new layers, and can be undone.

Model providers (agent settings, "ai" in the org settings). None is chosen by default:
  anthropic  Claude through the Anthropic API
  openai     any OpenAI-compatible server: LM Studio, llama.cpp, vLLM, LocalAI, Ollama's /v1, OpenAI, OpenRouter...
  ollama     a local model through Ollama's own API
  rules      no model: a small built-in planner for common requests
"""
from __future__ import annotations

import json
import re
from pathlib import Path

from . import mcp_client, project, providers
from .registry import LAYER_TYPES, TOOLS, ToolError, load_all, validate
from .workspace import Workspace

LOOKS = ["fields", "stats", "values", "sample", "extent", "count"]
APP_ACTIONS = ["none", "open_layout", "export_layout", "open_table", "zoom_to_layer", "share"]
REPAIRS = 2  # rounds the agent gets to fix a plan that doesn't pass the checks
PLAN_SCHEMA = {
    "type": "object",
    "properties": {
        "reply": {"type": "string", "description": "Short answer or plan summary for the user, plain language."},
        "steps": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "title": {"type": "string"},
                    "tool": {"type": "string"},
                    "params_json": {"type": "string", "description": "JSON object of the tool's parameters"},
                },
                "required": ["title", "tool", "params_json"],
                "additionalProperties": False,
            },
        },
        "app_action": {"type": "string", "enum": APP_ACTIONS},
        "action_layer": {"type": "string"},
        "continue": {"type": "boolean", "description": "true when you need to see these steps' results before planning the next steps"},
        "look": {
            "type": "array", "description": "Read-only look-ups Magis runs at once and sends back before you plan: use them instead of guessing",
            "items": {"type": "object", "properties": {
                "layer": {"type": "string", "description": "layer id"},
                "what": {"type": "string", "enum": LOOKS},
                "field": {"type": "string", "description": "field name for stats and values; empty otherwise"},
            }, "required": ["layer", "what", "field"], "additionalProperties": False},
        },
        "pipeline": {
            "type": "object", "description": "Offer to save the steps as a re-runnable pipeline (the user decides). save=false unless the work is repeatable or the user asked for a pipeline or a schedule.",
            "properties": {
                "save": {"type": "boolean"},
                "name": {"type": "string"},
                "description": {"type": "string"},
                "schedule": {"type": "string", "enum": ["off", "hourly", "daily", "weekly", "on_open"]},
                "at": {"type": "string", "description": "HH:MM for daily and weekly; empty otherwise"},
            },
            "required": ["save", "name", "description", "schedule", "at"], "additionalProperties": False,
        },
    },
    "required": ["reply", "steps", "app_action", "action_layer", "continue", "look", "pipeline"],
    "additionalProperties": False,
}

CONVERSATIONS: dict[int, list] = {}


def tool_allowed(t, pol: dict) -> bool:
    """The agent settings choose which Magis tools the agent may use: all, analysis only, or chosen categories."""
    acc = pol.get("tools") or {}
    mode = acc.get("mode", "all")
    if mode == "none":
        return False
    if mode == "safe" and t.writes:
        return False
    if mode == "custom":
        cats = set(acc.get("categories") or [])
        if t.category not in cats and not (set(t.also or []) & cats):
            return False
    return t.name not in set(acc.get("blocked") or [])


def skill_text() -> str:
    p = Path(__file__).parent / "skill" / "SKILL.md"
    t = p.read_text(encoding="utf-8") if p.exists() else ""
    return re.sub(r"^---.*?---\s*", "", t, flags=re.S)


def tool_catalog(pol: dict | None = None) -> str:
    load_all()
    lines = []
    for t in TOOLS.values():
        if pol is not None and not tool_allowed(t, pol):
            continue
        ps = []
        for p in t.params:
            s = f"{p.name}:{p.type}"
            if p.options:
                s += "[" + "|".join(p.options) + "]"
            if p.default is not None:
                s += f"={p.default}"
            elif not p.required:
                s += "?"
            ps.append(s)
        flag = " (CHANGES DATA)" if t.writes else ""
        lines.append(f"- {t.name}({', '.join(ps)}){flag}: {t.description}")
    return "\n".join(lines)


def shared_context(ws: Workspace) -> tuple[dict, list[str]]:
    """The project context the agent settings allow, and chips describing it."""
    pol = project.org_settings()["ai"]
    ctx = ws.context(include_rows=pol.get("share_rows", False))
    chips = []
    for l in ctx["layers"]:
        if not pol.get("share_fields", True):
            l.pop("fields", None)
        if not pol.get("share_selection", True):
            l.pop("selected", None)
        if not pol.get("share_names", True):
            l["name"] = l["id"]
    for l in ctx["layers"][:4]:
        f = list((l.get("fields") or {}).keys())[:2]
        chips.append(l["name"] + (" · " + ", ".join(f) if f else ""))
    chips.append(ctx["crs"])
    if pol.get("share_rows"):
        chips.append("sample rows")
    return ctx, chips


def system_prompt(ws: Workspace, mcp_lines: str = "", pol: dict | None = None) -> str:
    ext = f"\n\nTools from connected MCP servers (call them like Magis tools; their output is text, not a layer):\n{mcp_lines}" if mcp_lines else ""
    return f"""You are the agent inside Magis, an open source desktop GIS. You do GIS work on the user's behalf:
you plan the steps, Magis runs them, and the results come back to you in the conversation.

Each answer is a plan: an ordered list of steps, each one call to a tool with every parameter filled in.
Results arrive as new layers; nothing silently edits the user's data, and every step can be undone.

Rules:
- Use only the tools listed below and only layers in the project context. Refer to layers by their id.
- A step can use the main output layer of an earlier step: write "$step1", "$step2" and so on as the layer value.
- Use the project's units (feet in a ftUS coordinate system) unless the user names others.
- Keep plans short: the fewest steps that answer the question. Chain steps when the request needs several.
- Steps from tools marked CHANGES DATA need care; say in the reply that they change data.
- If the user only asks a question you can answer from the context or GIS knowledge, answer in "reply" with no steps.
- For app actions (open the print layout, export it to a file, open a table, zoom to a layer, share), set app_action
  and action_layer. export_layout writes the open layout as a PDF (or the format set in the layout) to the layouts folder.
- Point parameters are [longitude, latitude]. If a step needs a location the user has not given, ask in the reply.
- Write the reply in plain, friendly language, two or three sentences at most.
- You orchestrate: for work that needs several rounds (look at a result, then decide), plan the first steps and set
  "continue" to true. Magis runs them and sends you the results; plan the next steps then, and set "continue" to
  false when the work is done. Most requests need one round.
- If a needed tool is not in the list, say so; the user may have limited which tools you can use.
- Do the whole job. When the user asks for a result, carry the work through: run the analysis, then make the map
  readable (symbolize results by a meaningful field, label what needs names, hide or reorder layers that get in the
  way, pick a fitting basemap), and when they ask for a map to print or share, make_layout then export_layout.
  Cartography tools change only how the map looks and can be undone, so use them freely.
- Cartography: graduated colors for amounts and rates (sequential ramps such as Yellow to red, Blues, Viridis;
  diverging ramps such as Red to blue only around a meaningful middle), unique values for categories (Colorblind safe
  or Pastel palettes), proportional sizes for counts at points. Five classes, natural breaks, unless asked otherwise.
  Give a layout a title that says what the map shows.
- Data management: when asked to clean up data or a database, or to make data follow a standard or convention,
  check first (check_standards for a layer, check_database for a GeoPackage), then fix what the check found:
  standardize_fields (naming convention, length, reserved words), clean_data (text, duplicates, empty fields, empty or
  invalid geometry, reprojection), project, repair_geometry, add_attribute_domain. Fixes write cleaned copies; say
  which standard you applied. Use the standard the user names; otherwise snake_case field names of at most 30
  characters (10 for shapefiles, 63 for GeoPackage and PostgreSQL) and the project's coordinate system. Run
  check_standards again on the result to show it passes. compact_database changes the file in place: use it only
  when asked to compact, tidy or clean up the database itself, and drop empty tables only when asked.
- Check your work. After steps run you get each result (feature counts, fields). If a result is empty, far too big,
  or not what was asked, say so and fix it in the next round. When a step fails, read the error, change what caused
  it (a wrong field, layer, unit or value) and try again; don't repeat a plan that failed.
- Look before you leap: when a plan depends on what the data holds (which field, what values, how many, what range),
  ask for read-only look-ups in "look" with no steps. Magis runs them at once and sends the results; then plan.
  Look-ups never change data. Don't look up what the project context already tells you.
- Pipelines: when the work is something to repeat (a weekly report, a nightly update, the same analysis on new data),
  or the user asks to automate or schedule it, fill "pipeline" with save=true, a short name and a schedule. The user
  reviews and saves it; it then appears under Pipelines in the Catalog and can run on its schedule.
- Answer with one JSON object only, matching this schema: {json.dumps(PLAN_SCHEMA)}

Magis tools:
{tool_catalog(pol)}{ext}

Magis expertise:
{skill_text()}"""


# --------------------------------------------------------------- providers
claude_ready = providers.claude_ready
PROVIDERS = {k: v["label"] for k, v in providers.PRESETS.items()}


def _user_msg(ctx, question):
    return {"role": "user", "content": f"Project context:\n{json.dumps(ctx)}\n\nRequest: {question}"}


def _parse_json(text: str) -> dict:
    text = (text or "").strip()
    m = re.search(r"```(?:json)?\s*(.*?)```", text, re.S)
    if m:
        text = m.group(1)
    if not text.startswith("{"):
        i, j = text.find("{"), text.rfind("}")
        if i >= 0 and j > i:
            text = text[i:j + 1]
    try:
        out = json.loads(text)
    except ValueError as e:
        raise ToolError(f"The model did not answer with a plan: {text[:160]}") from e
    out.setdefault("steps", [])
    out.setdefault("reply", "")
    out.setdefault("app_action", "none")
    out.setdefault("action_layer", "")
    return out


def list_models(provider: str, cfg: dict) -> list[str]:
    """Models a connection offers, for the settings dropdown (also a connection test)."""
    return providers.list_models(provider, providers.config_for({provider: cfg}, provider))


def model_label(pol: dict) -> str:
    p = pol.get("provider") or ""
    return providers.label(p, providers.config_for(pol, p))


# ------------------------------------------------------------ rules planner
UNIT_WORDS = {"ft": "feet", "feet": "feet", "foot": "feet", "m": "meters", "meter": "meters", "meters": "meters",
              "mi": "miles", "mile": "miles", "miles": "miles", "km": "kilometers", "kilometers": "kilometers"}


def _match_layer(ws, text, kinds=None, geom=None, exclude=()):
    words = set(re.findall(r"[a-z0-9]+", text.lower()))
    best, score = None, 0
    syn = {"river": {"creek", "stream", "river", "centerline"}, "creek": {"creek", "river", "stream"},
           "flood": {"flood", "floodplain"}, "dem": {"dem", "elevation", "lidar", "terrain", "surface"},
           "road": {"road", "roads", "street", "streets", "network"}}
    for l in ws.layers:
        if l.id in exclude or (kinds and l.kind not in kinds) or (geom and l.geometry not in geom):
            continue
        lw = set(re.findall(r"[a-z0-9]+", (l.name + " " + (l.layer or "")).lower()))
        ext = set(lw)
        for k, v in syn.items():
            if lw & v:
                ext |= v
        s = len(words & ext) + 0.5 * sum(1 for w in words for x in lw if len(w) > 3 and (w in x or x in w))
        if s > score:
            best, score = l, s
    return best


def _rules_plan(ws, question, history, ctx, pol):
    q = question.lower()
    steps: list[dict] = []
    m = re.search(r"(\d[\d,\.]*)\s*(ft|feet|foot|m|meters?|mi|miles?|km|kilometers)\b", q)
    carto = _rules_carto(ws, question) or _rules_data(ws, question)
    if carto:
        return carto, "rules"
    if re.search(r"\blayout|print|map sheet", q):
        return {"reply": "I opened the print layout with this map, a title, legend, north arrow and scale bar.",
                "steps": [], "app_action": "open_layout", "action_layer": ""}, "rules"
    if re.search(r"\bshare\b|\bteam\b", q):
        return {"reply": "Sharing reaches other people, so I'll leave it to you: use Share in the toolbar to choose who can view it.",
                "steps": [], "app_action": "share", "action_layer": ""}, "rules"
    if "flood" in q and ("also" in q or "which" in q):
        sel = next((l for l in ws.layers if l.is_new and l.geometry == "polygon" and "select" in l.name.lower()), None) \
            or _match_layer(ws, "parcels", geom=["polygon"])
        fl = _match_layer(ws, "floodplain flood", geom=["polygon"], exclude=(sel.id,) if sel else ())
        if sel and fl:
            steps.append({"title": f"Select {sel.name} that intersect {fl.name}", "tool": "select_by_location",
                          "params": {"input": sel.id, "relation": "intersects", "select_features": fl.id, "add_layer": True, "output": f"{sel.name} in floodplain"}})
            return {"reply": f"I'll select the features of {sel.name} that touch {fl.name}.", "steps": steps,
                    "app_action": "open_table", "action_layer": "$step1"}, "rules"
    if m and re.search(r"within|near|buffer|of the|around", q):
        dist = float(m.group(1).replace(",", ""))
        unit = UNIT_WORDS.get(m.group(2), "feet")
        after = q[m.end():]
        src = _match_layer(ws, after) or _match_layer(ws, "creek river")
        target = _match_layer(ws, q[:m.start()] + " parcels", geom=["polygon"], exclude=(src.id,) if src else ())
        if src is None:
            raise ToolError("I could not tell which layer to measure from")
        steps.append({"title": f"Buffer {src.name} by {dist:g} {unit}", "tool": "buffer",
                      "params": {"input": src.id, "distance": dist, "unit": unit, "dissolve": True, "output": f"{src.name} buffer {dist:g} {unit}"}})
        if target and re.search(r"parcel|feature|select|which|find|total|acre", q):
            steps.append({"title": f"Select {target.name} that touch the buffer", "tool": "select_by_location",
                          "params": {"input": target.id, "relation": "intersects", "select_features": "$step1",
                                     "add_layer": True, "output": f"{target.name} within {dist:g} {unit}"}})
            grp = next((f for f in ("zoning", "zone", "land_use", "class", "type") if f in q), None)
            fields = ctx_fields(ws, target)
            nums = ctx_fields(ws, target, numeric=True)
            num = next((f for f in nums if f in q), None) or next((f for f in nums if "acre" in q and "acre" in f), None)
            if grp or num:
                gf = next((f for f in fields if grp and grp in f.lower()), None)
                steps.append({"title": f"Total {num or 'count'}{' by ' + gf if gf else ''}", "tool": "summary_statistics",
                              "params": {"input": "$step2", "field": num or fields[0], "statistic": "sum",
                                         **({"group_by": gf} if gf else {}), "output": f"{num or 'count'} by {gf or 'all'}"}})
        n = len(steps)
        return {"reply": f"I'll do this in {n} step{'s' if n > 1 else ''}. Nothing changes until you run it, and results arrive as new layers.",
                "steps": steps, "app_action": "none", "action_layer": ""}, "rules"
    for kw, tl in (("hillshade", "hillshade"), ("slope", "slope"), ("aspect", "aspect"), ("contour", "contour")):
        if kw in q:
            dem = _match_layer(ws, q + " dem elevation", kinds=["raster"])
            if dem:
                p = {"input": dem.id, "output": f"{dem.name} {kw}"}
                if tl == "contour":
                    iv = re.search(r"(\d+)\s*(ft|feet|m)", q)
                    p["interval"] = float(iv.group(1)) if iv else 10
                steps.append({"title": f"{kw.capitalize()} from {dem.name}", "tool": tl, "params": p})
                return {"reply": f"I'll make a {kw} from {dem.name}.", "steps": steps, "app_action": "none", "action_layer": ""}, "rules"
    mm = re.search(r"(?:select|show|find)\s+(.+?)\s+where\s+(.+)$", question, re.I)
    if mm:
        lyr = _match_layer(ws, mm.group(1))
        if lyr:
            steps.append({"title": f"Select {lyr.name} where {mm.group(2)}", "tool": "select_by_attribute",
                          "params": {"input": lyr.id, "where": mm.group(2).strip().rstrip("?."), "add_layer": True, "output": f"{lyr.name} selection"}})
            return {"reply": "Here is a one-step plan.", "steps": steps, "app_action": "open_table", "action_layer": "$step1"}, "rules"
    if "undo" in q:
        return {"reply": "Use Undo in the toolbar (Ctrl Z); it takes back my steps and yours.", "steps": [], "app_action": "none", "action_layer": ""}, "rules"
    generic = _tool_plan(ws, question, pol)
    if generic:
        return generic, "rules"
    names = ", ".join(l.name for l in ws.layers[:6])
    return {"reply": ("No model is connected, so I plan offline: name a toolbox tool and the layers (for example "
                      "\"dissolve parcels by zoning\", \"clip the DEM to the floodplain\", \"hillshade the lidar\"), or ask for "
                      "buffers and selections such as parcels within 500 ft of the creek with total acres by zoning. "
                      f"Layers here: {names}."),
            "steps": [], "app_action": "none", "action_layer": ""}, "rules"


def _match_field(ws, layer, text):
    """The field of a layer that the words name ("population", "land use" for land_use)."""
    want = re.sub(r"[^a-z0-9]", "", text.lower())
    fields = ctx_fields(ws, layer)
    for f in fields:
        if re.sub(r"[^a-z0-9]", "", f.lower()) == want:
            return f
    return next((f for f in fields if want and (want in re.sub(r"[^a-z0-9]", "", f.lower()) or re.sub(r"[^a-z0-9]", "", f.lower()) in want)), None)


def _rules_data(ws, question):
    """Data management the built-in planner understands: check standards, clean up, standardize field names, compact."""
    q = question.lower().strip().rstrip("?.!")
    conv = next((c for c in ("snake_case", "camelcase", "pascalcase", "uppercase", "lowercase") if c in q.replace(" ", "").replace("_", "_")), None)
    conv = {"camelcase": "camelCase", "pascalcase": "PascalCase", "uppercase": "UPPERCASE"}.get(conv, conv) or ("snake_case" if "snake" in q else None)
    m = re.search(r"\b(?:check|validate|audit|qa|qc)\b\s+(?:the\s+)?(.+?)(?:\s+(?:against|for)\s+.+)?$", q)
    if m and re.search(r"standard|convention|quality|clean|qa|qc|issue|problem", q):
        lyr = _match_layer(ws, m.group(1), kinds=["vector"])
        if lyr:
            p = {"input": lyr.id, **({"convention": conv} if conv else {})}
            return {"reply": f"I'll check {lyr.name} against the data standards and list each issue with its fix. Nothing changes.",
                    "steps": [{"title": f"Check {lyr.name} against standards", "tool": "check_standards", "params": p}], "app_action": "none", "action_layer": ""}
    m = re.search(r"\b(?:standardi[sz]e|rename)\b.*?\bfields?\b(?:\s+(?:of|in|on)\s+(?:the\s+)?(.+?))?(?:\s+(?:to|as|in)\s+.+)?$", q) or re.search(r"\bstandardi[sz]e\s+(?:the\s+)?(.+?)(?:\s+(?:to|as|in)\s+.+)?$", q)
    if m:
        lyr = _match_layer(ws, m.group(1) or q, kinds=["vector"])
        if lyr:
            p = {"input": lyr.id, "convention": conv or "snake_case"}
            return {"reply": f"I'll write a copy of {lyr.name} with {p['convention']} field names. The original stays as it is.",
                    "steps": [{"title": f"Standardize the fields of {lyr.name}", "tool": "standardize_fields", "params": p}], "app_action": "none", "action_layer": ""}
    m = re.search(r"\bclean(?:\s+up)?\s+(?:the\s+)?(.+)$", q)
    if m and not re.search(r"\bdatabase|geopackage|gpkg\b", q):
        lyr = _match_layer(ws, m.group(1), kinds=["vector"])
        if lyr:
            return {"reply": f"I'll check {lyr.name}, clean a copy (tidy text, duplicates, empty fields, bad geometry), and check the copy again. The original stays as it is.",
                    "steps": [{"title": f"Check {lyr.name}", "tool": "check_standards", "params": {"input": lyr.id}},
                              {"title": f"Clean {lyr.name}", "tool": "clean_data", "params": {"input": lyr.id}},
                              {"title": "Check the cleaned copy", "tool": "check_standards", "params": {"input": "$step2"}}],
                    "app_action": "none", "action_layer": ""}
    if re.search(r"\b(?:compact|vacuum|clean(?:\s+up)?|tidy|check)\b.*\b(?:database|geopackage|gpkg)\b", q):
        src = next((l.source for l in ws.layers if l.kind == "vector" and str(l.source).lower().endswith(".gpkg") and not l.is_new), None)
        if src:
            check = re.search(r"\bcheck\b", q) and not re.search(r"compact|vacuum|clean|tidy", q)
            st = [{"title": "Check the database", "tool": "check_database", "params": {"workspace": src}}]
            if not check:
                st.append({"title": "Compact the database", "tool": "compact_database", "params": {"workspace": src, "drop_empty_tables": bool(re.search(r"empty table", q))}})
            return {"reply": "I'll report on the database" + ("" if check else ", then rebuild missing spatial indexes and compact it. Compacting changes the file but no data in it") + ".",
                    "steps": st, "app_action": "none", "action_layer": ""}
    return None


def _rules_carto(ws, question):
    """Map-making requests the built-in planner understands without a model: color by a field, labels, the basemap, a layout."""
    q = question.lower().strip().rstrip("?.!")
    steps: list[dict] = []
    m = re.search(r"\b(?:color|colour|symboli[sz]e|style|shade|classify|draw|show)\s+(?:the\s+)?(.+?)\s+by\s+(?:the\s+)?([\w ]+?)(?:\s+(?:in|with|using)\s+(.+))?$", q)
    if m:
        lyr = _match_layer(ws, m.group(1), kinds=["vector"])
        fld = lyr and _match_field(ws, lyr, m.group(2))
        if lyr and fld:
            numeric = fld in ctx_fields(ws, lyr, numeric=True)
            p = {"input": lyr.id, "method": "graduated" if numeric else "unique", "field": fld}
            want = (m.group(3) or "").lower()
            from .tools.mapping import PALETTES, RAMPS
            pick = next((k for k in [*RAMPS, *PALETTES] if k.lower() in want), None)
            if pick:
                p["colors"] = pick
            steps.append({"title": f"Draw {lyr.name} by {fld}", "tool": "symbolize", "params": p})
    m = re.search(r"\blabel\s+(?:the\s+)?(.+?)(?:\s+(?:by|with|using)\s+(?:the\s+)?([\w ]+))?$", q)
    if m and "layout" not in q:
        lyr = _match_layer(ws, m.group(1), kinds=["vector"])
        fld = lyr and m.group(2) and _match_field(ws, lyr, m.group(2))
        if lyr:
            steps.append({"title": f"Label {lyr.name}", "tool": "label_features", "params": {"input": lyr.id, **({"field": fld} if fld else {})}})
    m = re.search(r"\b(imagery with labels|hybrid|imagery|satellite|streets|terrain|topo|light|dark)\b(?:\s+\w+)?\s+basemap|basemap\s+(?:to\s+)?(imagery with labels|hybrid|imagery|satellite|streets|terrain|topo|light|dark)", q)
    if m:
        b = (m.group(1) or m.group(2))
        b = {"satellite": "imagery", "imagery with labels": "hybrid", "topo": "terrain"}.get(b, b)
        steps.append({"title": f"Set the basemap to {b}", "tool": "set_basemap", "params": {"basemap": b}})
    action = "none"
    m = re.search(r"\b(?:make|create|build|new)\b.*\b(?:layout|map sheet|print map)\b(?:.*?\b(?:titled|called|named)\s+[\"\u201c']?(.+?)[\"\u201d']?)?$", question.strip().rstrip("?.!"), re.I)
    if m:
        t = m.group(1) or ""
        q2 = re.match(r"[\"\u201c'](.+?)[\"\u201d']", question[question.lower().find(t.lower()) - 1:] if t else "")
        title = (q2.group(1) if q2 else re.split(r"\s+(?:and|then)\s+(?:export|save|print|open)\b|\s+as\s+a\s+pdf\b", t, flags=re.I)[0]).strip(" \"'\u201c\u201d") or ws.name
        steps.append({"title": f"Make a layout titled {title}", "tool": "make_layout", "params": {"title": title}})
        action = "export_layout" if re.search(r"\bexport|pdf|save it\b", q) else "open_layout"
    elif steps and re.search(r"\bexport|pdf\b", q):
        action = "export_layout"
    if not steps:
        return None
    n = len(steps)
    return {"reply": f"I'll do this in {n} step{'s' if n > 1 else ''}. These change only how the map looks, and Undo takes them back.",
            "steps": steps, "app_action": action, "action_layer": ""}


_STOP = {"the", "a", "an", "of", "to", "by", "on", "in", "for", "and", "with", "from", "run", "use", "tool", "please",
         "make", "create", "layer", "layers", "into", "using", "me", "my", "this", "that", "it", "can", "you", "i"}


def _words(s):
    return [w for w in re.findall(r"[a-z0-9]+", s.lower()) if w not in _STOP]


def _tool_plan(ws, question, pol) -> dict | None:
    """Built-in planner for any toolbox tool the user names: fill parameters from the layers, fields and numbers given."""
    load_all()
    qw = set(_words(question))
    best, score = None, 0.0
    for t in TOOLS.values():
        if t.ui_only or not tool_allowed(t, pol):
            continue
        lw = _words(t.label) or _words(t.name.replace("_", " "))
        hits = sum(1 for w in lw if w in qw or (len(w) > 4 and any(x.startswith(w[:5]) for x in qw)))
        if not hits:
            continue
        s = hits / len(lw) + (0.5 if hits == len(lw) else 0) + 0.01 * hits
        if s > score:
            best, score = t, s
    if not best or score < 1.0:
        return None
    t, q = best, question.lower()
    params, used, missing = {}, set(), []
    nums = [float(x.replace(",", "")) for x in re.findall(r"(?<![\w.])(\d[\d,]*\.?\d*)", q)]
    layer_params = [p for p in t.params if p.type in ("vector", "raster", "layer")]
    for p in t.params:
        v = None
        if p.type in ("vector", "raster", "layer"):
            kinds = ["raster"] if p.type == "raster" else ["vector"] if p.type == "vector" else None
            # second layer parameter: look at the text after "to", "with", "by", "within"...
            text = q
            if p is not layer_params[0]:
                m = re.search(r"\b(?:to|with|by|within|against|using|onto|from)\b(.*)$", q)
                text = m.group(1) if m else q
            lyr = _match_layer(ws, text, kinds=kinds, geom=p.geom, exclude=tuple(used))
            if lyr:
                v = lyr.id
                used.add(lyr.id)
        elif p.type == "layers":
            v = [l.id for l in ws.layers if l.kind in ("vector", "raster") and any(w in l.name.lower() for w in qw if len(w) > 3)][:6] or None
        elif p.type == "field" and p.of and params.get(p.of):
            lyr = ws.get(params[p.of]) if params[p.of] in {l.id for l in ws.layers} else None
            fields = ctx_fields(ws, lyr) if lyr else []
            v = next((f for f in fields if f.lower() in q), None)
        elif p.type in ("number", "integer") and nums:
            v = nums.pop(0)
            v = int(v) if p.type == "integer" else v
        elif p.type == "enum" and p.options:
            v = next((o for o in p.options if o.lower() in q), None)
        elif p.type == "output":
            src = next((ws.get(params[x.name]).name for x in layer_params if params.get(x.name)), "")
            v = f"{src} {t.label.lower()}".strip()
        elif p.type == "bool" and p.default is None:
            v = False
        if v is None and p.default is not None:
            v = p.default
        if v is None:
            if p.required:
                missing.append(p.label or p.name)
            continue
        params[p.name] = v
    reply = f"I'll run {t.label}" + (f" on {ws.get(params[layer_params[0].name]).name}" if layer_params and params.get(layer_params[0].name) else "") + "."
    if missing:
        reply += " It still needs " + ", ".join(missing) + ": open the step in the tool dialog to fill them in."
    return {"reply": reply, "steps": [{"title": t.label, "tool": t.name, "params": params}],
            "app_action": "none", "action_layer": ""}


def ctx_fields(ws, layer, numeric=False):
    import pandas as pd
    try:
        g = ws.read(layer)
        return [c for c in g.columns if c != g.geometry.name and (not numeric or pd.api.types.is_numeric_dtype(g[c]))]
    except Exception:  # noqa: BLE001
        return []


# -------------------------------------------------------------------- api
def run_looks(ws: Workspace, looks: list, pol: dict) -> list[str]:
    """The agent's read-only look-ups: fields, statistics, distinct values, sample rows, extent, count."""
    out = []
    rows_ok = bool(pol.get("share_rows"))
    for lk in (looks or [])[:8]:
        lid, what, field = lk.get("layer", ""), lk.get("what", ""), lk.get("field", "")
        l = ws.find(lid)
        if not l:
            out.append(f"{lid}: no such layer")
            continue
        try:
            if what == "count" or l.kind != "vector":
                out.append(f"{l.name}: {l.kind}, {l.count} features" if l.kind == "vector" else f"{l.name}: a {l.kind} layer")
                continue
            gdf = ws.read(l)
            cols = [c for c in gdf.columns if c != "geometry"]
            if what == "fields":
                out.append(f"{l.name} fields: " + ", ".join(f"{c} ({gdf[c].dtype}, {gdf[c].isna().sum()} empty)" for c in cols))
            elif what == "extent":
                b = gdf.total_bounds
                out.append(f"{l.name} extent ({l.crs}): {[round(float(x), 3) for x in b]}")
            elif what == "sample":
                if not rows_ok:
                    out.append(f"{l.name}: sample rows are off in the agent settings")
                else:
                    out.append(f"{l.name} sample: " + gdf[cols].head(5).to_json(orient="records", default_handler=str)[:1500])
            elif field not in cols:
                out.append(f"{l.name}: no field {field!r}; fields are {', '.join(cols)}")
            elif what == "stats":
                d = gdf[field].describe()
                out.append(f"{l.name}.{field}: " + ", ".join(f"{k} {v:.4g}" if isinstance(v, (int, float)) else f"{k} {v}" for k, v in d.items()))
            elif what == "values":
                vc = gdf[field].astype(str).value_counts().head(25)
                out.append(f"{l.name}.{field} values ({gdf[field].nunique()} distinct): " + ", ".join(f"{k} ({v})" for k, v in vc.items()))
        except Exception as e:  # noqa: BLE001
            out.append(f"{l.name}: couldn't look ({e})")
    return out


def describe_output(ws: Workspace, lid: str) -> str:
    """What a step made, for the agent to check: the layer id, its features and fields."""
    l = ws.find(lid)
    if not l:
        return f"layer {lid}"
    bits = [f"layer {lid}"]
    if l.kind == "vector":
        try:
            g = ws.read(l)
            bits.append(f"{len(g):,} {l.geometry or 'feature'}{'' if len(g) == 1 else 's'}")
            cols = [c for c in g.columns if c != "geometry"]
            if cols:
                bits.append("fields " + ", ".join(cols[:12]) + ("…" if len(cols) > 12 else ""))
            if not len(g):
                bits.append("EMPTY")
        except Exception:  # noqa: BLE001
            pass
    else:
        bits.append(l.kind)
    return ", ".join(bits)


def plan(ws: Workspace, question: str, conversation: int = 0, followup: bool = False, failed: dict | None = None) -> dict:
    pol = project.org_settings()["ai"]
    ctx, chips = shared_context(ws)
    hist = CONVERSATIONS.setdefault(conversation, [])
    provider = pol.get("provider") or ""
    if provider not in providers.PRESETS:
        return {"reply": "Choose a model for the agent first: open the agent settings (the gear above) and connect Claude, "
                         "Azure OpenAI, Google Gemini or Vertex AI, Amazon Bedrock, a local model, or the built-in planner.",
                "steps": [], "problems": [], "context": chips, "app_action": "none", "action_layer": "",
                "model": "", "provider": "", "note": None, "needs_setup": True}
    kind = providers.kind_of(provider)
    if failed:
        question = (f"Step {failed.get('step')} of your plan failed: {failed.get('error')}. The steps before it ran and their "
                    "results are above. Fix what caused the failure and plan the steps that finish the job; don't repeat "
                    "the same call. If it can't be done, say why and what the user could do.")
        followup = True
    elif followup:
        question = ("Here are the results of the steps you planned (above). Check them against what was asked, then plan "
                    "the next steps, or answer and set continue to false if the work is done.")
    mcp_lines, lookup = mcp_client.catalog() if pol.get("mcp_servers") and kind != "rules" else ("", {})
    note = None
    looked: list[str] = []
    repaired: list[str] = []
    if kind == "rules":
        raw, model = ({"reply": "That's all the steps.", "steps": []}, "rules") if followup else _rules_plan(ws, question, hist, ctx, pol)
    else:
        system = system_prompt(ws, mcp_lines, pol)
        cfg = providers.config_for(pol, provider)
        try:
            msgs = list(hist) + [_user_msg(ctx, question)]
            text, model = providers.chat(provider, cfg, system, msgs, PLAN_SCHEMA)
            raw = _parse_json(text)
            # the agent looks at the data on its own (read-only), then plans; a few rounds at most
            for _ in range(3):
                looks = raw.get("look") or []
                if not looks or raw.get("steps") or pol.get("lookups") is False:
                    break
                found = run_looks(ws, looks, pol)
                looked.extend(found)
                ws.notify("agent.look", {"lines": found})
                msgs += [{"role": "assistant", "content": text}, {"role": "user", "content": "Look-up results:\n" + "\n".join(found) + "\nNow plan, or answer."}]
                text, model = providers.chat(provider, cfg, system, msgs, PLAN_SCHEMA)
                raw = _parse_json(text)
            # validate before anything runs, and let the agent fix its own plan
            for _ in range(REPAIRS):
                _, probs = normalize_steps(ws, raw.get("steps", []), lookup, pol)
                if not probs:
                    break
                ws.notify("agent.repair", {"problems": probs})
                repaired.extend(probs)
                msgs += [{"role": "assistant", "content": text},
                         {"role": "user", "content": "Magis checked your plan before running it and found problems:\n- " + "\n- ".join(probs)
                          + "\nSend the whole plan again with these fixed. Use only layer ids and fields from the context or your look-ups."}]
                text, model = providers.chat(provider, cfg, system, msgs, PLAN_SCHEMA)
                raw = _parse_json(text)
        except ToolError as e:
            note = str(e)
            raw, model = ({"reply": "", "steps": []}, "rules") if followup else _rules_plan(ws, question, hist, ctx, pol)
    steps, problems = normalize_steps(ws, raw.get("steps", []), lookup, pol)
    project.audit("agent.plan", {"provider": provider, "model": model, "question": question,
                                 "context_layers": [l["name"] for l in ctx["layers"]], "steps": [s["tool"] for s in steps]})
    hist.append({"role": "user", "content": question})
    hist.append({"role": "assistant", "content": raw.get("reply", "") + (
        "\nPlan: " + "; ".join(f"{s['tool']}({json.dumps(s['params'])})" for s in steps) if steps else "")})
    del hist[:-24]
    ask_writes = (pol.get("tools") or {}).get("ask_writes", True)
    return {"reply": raw.get("reply", ""), "steps": steps, "problems": problems, "context": chips,
            "app_action": raw.get("app_action", "none"), "action_layer": raw.get("action_layer", ""),
            "model": model, "provider": provider if note is None else "rules", "note": note,
            "more": bool(raw.get("continue")) and bool(steps),
            "looked": looked, "repaired": repaired, "pipeline": _pipeline_offer(raw.get("pipeline"), steps, question),
            "auto_run": bool(pol.get("auto_run")) and not problems and not (ask_writes and any(s.get("writes") for s in steps))}


def _pipeline_offer(p, steps, question) -> dict | None:
    """The agent's offer to save its steps as a pipeline, in the form pipelines.save takes. The user saves it."""
    if not p or not p.get("save") or not steps:
        return None
    k = p.get("schedule", "off")
    sched = {"kind": "interval", "minutes": 60} if k == "hourly" else {"kind": k, "at": p.get("at") or "06:00", "days": [0]} if k in ("daily", "weekly") else {"kind": k if k == "on_open" else "off"}
    return {"name": (p.get("name") or question[:40]).strip(), "description": p.get("description") or question,
            "steps": [{"title": s["title"], "tool": s["tool"], "params": s["params"]} for s in steps if not s.get("external")],
            "schedule": sched, "enabled": True, "replace": True}


def record_results(conversation: int, lines: list[str]) -> None:
    """Tell the agent what its plan produced, so the next request can build on it."""
    hist = CONVERSATIONS.get(conversation)
    if hist and hist[-1]["role"] == "assistant" and lines:
        hist[-1]["content"] += "\nResults: " + " | ".join(lines)[:4000]


def normalize_steps(ws: Workspace, raw_steps: list, mcp_lookup: dict | None = None, pol: dict | None = None) -> tuple[list, list]:
    load_all()
    steps, problems = [], []
    for i, s in enumerate(raw_steps):
        params = s.get("params")
        if params is None:
            try:
                params = json.loads(s.get("params_json") or "{}")
            except ValueError:
                problems.append(f"Step {i + 1}: parameters are not valid JSON")
                params = {}
        name = s.get("tool", "")
        if name.startswith("mcp__"):
            ref = (mcp_lookup or {}).get(name)
            if not ref:
                problems.append(f"Step {i + 1}: no connected MCP tool named {name}")
                continue
            steps.append({"title": s.get("title") or ref["tool"]["name"], "tool": name, "label": f"{ref['server'].get('name')} · {ref['tool']['name']}",
                          "params": params, "writes": False, "external": True,
                          "python": f"# MCP {ref['server'].get('name')}\n{ref['tool']['name']}({json.dumps(params)})"})
            continue
        t = TOOLS.get(name)
        if not t:
            problems.append(f"Step {i + 1}: no tool named {name}")
            continue
        if pol is not None and not tool_allowed(t, pol):
            problems.append(f"Step {i + 1}: the agent settings do not allow {t.label}")
            continue
        check = {k: (ws.layers[0].id if isinstance(v, str) and v.startswith("$step") and ws.layers else v) for k, v in params.items()}
        try:
            validate(t, check)
        except ToolError as e:
            problems.append(f"Step {i + 1}: {e}")
        problems += [f"Step {i + 1}: {p}" for p in check_refs(ws, t, params, i)]
        steps.append({"title": s.get("title") or t.label, "tool": t.name, "label": t.label, "params": params,
                      "writes": t.writes, "python": f"{t.name}(" + ", ".join(f"{k}={json.dumps(v)}" for k, v in params.items()) + ")"})
    return steps, problems


def check_refs(ws: Workspace, t, params: dict, index: int) -> list[str]:
    """Layers and fields a step names must exist (a $stepN layer must come from an earlier step)."""
    out = []
    by = {p.name: p for p in t.params}
    layer_of: dict[str, object] = {}
    for k, v in params.items():
        p = by.get(k)
        if not p or v in (None, ""):
            continue
        vals = v if isinstance(v, list) and p.type == "layers" else [v] if p.type in LAYER_TYPES or p.type == "layers" else []
        for x in vals:
            if not isinstance(x, str):
                continue
            m = re.fullmatch(r"\$step(\d+)", x)
            if m:
                if not 1 <= int(m.group(1)) <= index:
                    out.append(f"{x} must name an earlier step")
                continue
            if "|" in x or re.match(r"^[a-zA-Z]:[\\/]|^/", x):
                continue  # a file path: the tool reads it
            l = ws.find(x)
            if not l:
                out.append(f"no layer '{x}' in the project for {p.label or k}")
            elif p.type in LAYER_TYPES:
                layer_of[k] = l
    for k, v in params.items():
        p = by.get(k)
        if not p or p.type not in ("field", "fields") or not p.of or v in (None, ""):
            continue
        l = layer_of.get(p.of)
        if not l or getattr(l, "kind", "") != "vector":
            continue
        try:
            cols = set(ws.read(l).columns) - {"geometry"}
        except Exception:  # noqa: BLE001
            continue
        for f in (v if isinstance(v, list) else [v]):
            if isinstance(f, str) and f not in cols:
                out.append(f"{l.name} has no field '{f}' (its fields: {', '.join(sorted(cols))[:300]})")
    return out


def resolve_refs(params: dict, outputs: list[list[str]]) -> dict:
    out = {}
    for k, v in params.items():
        if isinstance(v, str) and re.fullmatch(r"\$step\d+", v):
            n = int(v[5:]) - 1
            if n >= len(outputs) or not outputs[n]:
                raise ToolError(f"{v} has no output layer to use")
            v = outputs[n][0]
        elif isinstance(v, list):
            v = [outputs[int(x[5:]) - 1][0] if isinstance(x, str) and re.fullmatch(r"\$step\d+", x) else x for x in v]
        out[k] = v
    return out
