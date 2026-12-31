# SPDX-License-Identifier: Apache-2.0
"""A last check before anything is published to GitHub Pages: no file may carry a token, key or password.

The same rules as the Enterprise portal's shared/secrets.mjs. Publishing stops and names the file and the kind of
secret, never the secret itself.
"""
from __future__ import annotations

import re

from .registry import ToolError

PATTERNS = [
    ("a GitHub token", re.compile(r"\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{50,})\b")),
    ("an AWS access key ID", re.compile(r"\b(?:AKIA|ASIA)[A-Z0-9]{16}\b")),
    ("an AWS secret access key", re.compile(r"aws_?secret_?access_?key[\"']?\s*[:=]\s*[\"']?[A-Za-z0-9/+=]{40}", re.I)),
    ("an Azure storage account key", re.compile(r"AccountKey=[A-Za-z0-9+/=]{40,}")),
    ("an Azure SAS token", re.compile(r"[?&]sig=[A-Za-z0-9%/+=]{20,}")),
    ("an Anthropic API key", re.compile(r"\bsk-ant-[A-Za-z0-9_-]{20,}")),
    ("an OpenAI-style API key", re.compile(r"\bsk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{32,}")),
    ("a Google API key", re.compile(r"\bAIza[0-9A-Za-z_-]{35}\b")),
    ("a Slack token", re.compile(r"\bxox[abprs]-[A-Za-z0-9-]{10,}")),
    ("a private key", re.compile(r"-----BEGIN (?:[A-Z]+ )?PRIVATE KEY-----")),
    ("a token in a web address", re.compile(r"[?&](?:access_token|token|client_secret|password|passwd|auth)=[^&#\"'\s<>]{12,}", re.I)),
    ("a password in a web address", re.compile(r"\b[a-z][a-z0-9+.-]*://[^/\s:@\"'<>]+:[^/\s@\"'<>]{6,}@", re.I)),
]
BINARY = re.compile(r"\.(png|jpe?g|gif|webp|avif|ico|woff2?|ttf|otf|eot|pbf|mvt|tif{1,2}|zip|gz|br|mp4|webm|pdf)$", re.I)


def find_secrets(text, known=()) -> list[str]:
    t = text.decode("utf-8", "replace") if isinstance(text, (bytes, bytearray)) else str(text or "")
    out = ["the key used to publish" for k in known if k and len(str(k)) >= 8 and str(k) in t][:1]
    out += [kind for kind, rx in PATTERNS if rx.search(t)]
    return list(dict.fromkeys(out))


def redact(text, known=()) -> str:
    t = str(text or "")
    for k in known:
        if k and len(str(k)) >= 8:
            t = t.replace(str(k), "[hidden]")
    for _, rx in PATTERNS:
        t = rx.sub("[hidden]", t)
    return t


def assert_no_secrets(files, known=()) -> None:
    found = []
    for f in files:
        if f.get("delete") or BINARY.search(f["path"]):
            continue
        kinds = find_secrets(f.get("content", ""), known)
        if kinds:
            found.append(f"{f['path']} ({', '.join(kinds)})")
    if found:
        raise ToolError(f"Nothing was published: {'a file looks' if len(found) == 1 else f'{len(found)} files look'} like "
                        f"{'it holds' if len(found) == 1 else 'they hold'} a secret: {'; '.join(found[:5])}. Remove the token "
                        "or key from the layer or map (for a layer's web address, use a key restricted to your site or a "
                        "service that needs no key), then publish again.")
