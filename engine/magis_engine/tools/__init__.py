"""Geoprocessing tools, one module per toolbox category."""
from __future__ import annotations

import re

from ..registry import ToolError

UNITS = ["feet", "meters", "miles", "kilometers"]


def sql_to_query(where: str) -> str:
    """Translate a simple SQL WHERE clause into a pandas query string.

    Supports = <> != < > <= >=, AND OR NOT, IN (...), LIKE with % and _, IS NULL.
    """
    if not where or not where.strip():
        raise ToolError("An expression is required, for example zoning = 'R-1' AND acres > 2")
    s = where.strip()
    if "__" in s or "@" in s or "lambda" in s or "import" in s:
        raise ToolError("That expression is not allowed")
    # protect string literals
    lits: list[str] = []

    def keep(m):
        lits.append(m.group(0))
        return f"\x00{len(lits) - 1}\x00"

    s = re.sub(r"'(?:[^']|'')*'|\"(?:[^\"])*\"", keep, s)
    s = re.sub(r"(\w+)\s+NOT\s+LIKE\s+(\x00\d+\x00)", lambda m: f"~{m.group(1)}.astype('str').str.match({_like(lits, m.group(2))})", s, flags=re.I)
    s = re.sub(r"(\w+)\s+LIKE\s+(\x00\d+\x00)", lambda m: f"{m.group(1)}.astype('str').str.match({_like(lits, m.group(2))})", s, flags=re.I)
    s = re.sub(r"(\w+)\s+IS\s+NOT\s+NULL", r"\1.notna()", s, flags=re.I)
    s = re.sub(r"(\w+)\s+IS\s+NULL", r"\1.isna()", s, flags=re.I)
    s = re.sub(r"\bNOT\s+IN\b", " not in ", s, flags=re.I)
    s = re.sub(r"\bIN\s*\(", " in (", s, flags=re.I)
    s = re.sub(r"<>", "!=", s)
    s = re.sub(r"(?<![<>!=])=(?!=)", "==", s)
    s = re.sub(r"\bAND\b", " and ", s, flags=re.I)
    s = re.sub(r"\bOR\b", " or ", s, flags=re.I)
    s = re.sub(r"\bNOT\b", " not ", s, flags=re.I)
    s = re.sub(r"\x00(\d+)\x00", lambda m: _lit(lits[int(m.group(1))]), s)
    return s


def _lit(l: str) -> str:
    if l.startswith("'"):
        return repr(l[1:-1].replace("''", "'"))
    return "`" + l[1:-1] + "`"  # "quoted identifiers" become backticked columns


def _like(lits, token) -> str:
    raw = lits[int(token.strip("\x00"))][1:-1].replace("''", "'")
    rx = "^" + re.escape(raw).replace("%", ".*").replace("_", ".") + "$"
    return repr(rx)


def query(df, where: str):
    q = sql_to_query(where)
    try:
        return df.query(q, engine="python")
    except Exception as e:  # noqa: BLE001
        raise ToolError(f"Could not use the expression '{where}': {e}")
