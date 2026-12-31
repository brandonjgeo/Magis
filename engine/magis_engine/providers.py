"""Model connections for the Magis agent.

A connection is a preset (what the user picks in the agent settings) on top of one of five kinds of
client:

  anthropic  Claude through the Anthropic API (the Anthropic SDK)
  openai     any server that speaks the OpenAI Chat Completions API: OpenAI, Azure OpenAI and Azure AI
             Foundry, Google Gemini and Vertex AI, GitHub Models, Mistral, Groq, OpenRouter, xAI,
             DeepSeek, Together, and local servers (LM Studio, llama.cpp, vLLM, LocalAI, Ollama's /v1)
  bedrock    Amazon Bedrock through its Converse API (any Bedrock model)
  ollama     Ollama's own API
  rules      no model: Magis's built-in planner

Secrets are never stored in Magis's settings. A key can be pasted in the agent settings: it is kept in
memory for the session, or in the operating system's credential store if the user asks (secrets_store.py).
A connection can also name the environment variable that holds its key, or a sign-in command whose output is a short-lived token (`gcloud auth print-access-token`,
`az account get-access-token ...`), or for AWS uses the usual AWS credentials (environment, the shared
credentials file, or `aws configure export-credentials` for SSO profiles).
"""
from __future__ import annotations

import configparser
import datetime as _dt
import hashlib
import hmac
import json
import os
import subprocess
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

from .registry import ToolError

# id -> preset. "fields" drive the settings form; "defaults" fill a new connection.
PRESETS: dict[str, dict] = {
    # ------------------------------------------------------------- cloud
    "anthropic": {"kind": "anthropic", "label": "Claude", "by": "Anthropic", "group": "cloud",
                  "defaults": {"model": "claude-opus-5-5", "effort": "medium"},
                  "help": "Paste an API key from the Claude Console. A Claude sign-in made with `ant auth login` also works."},
    "openai_platform": {"kind": "openai", "label": "OpenAI", "by": "OpenAI", "group": "cloud",
                        "defaults": {"base_url": "https://api.openai.com/v1", "api_key_env": "OPENAI_API_KEY", "model": ""},
                        "fields": ["model", "api_key_env"]},
    "azure": {"kind": "openai", "label": "Azure OpenAI and AI Foundry", "by": "Microsoft", "group": "cloud",
              "defaults": {"base_url": "https://YOUR-RESOURCE.openai.azure.com/openai/v1", "model": "",
                           "auth": "api-key", "api_key_env": "AZURE_OPENAI_API_KEY",
                           "token_command": "az account get-access-token --resource https://cognitiveservices.azure.com --query accessToken -o tsv"},
              "fields": ["base_url", "model", "auth"],
              "auth_options": ["api-key", "command"],
              "model_label": "Deployment name",
              "help": "Use your resource's endpoint ending in /openai/v1 (Azure AI Foundry projects work too). "
                      "Sign in with an API key, or with your Microsoft Entra account through the Azure CLI (`az login`)."},
    "gemini": {"kind": "openai", "label": "Google Gemini API", "by": "Google", "group": "cloud",
               "defaults": {"base_url": "https://generativelanguage.googleapis.com/v1beta/openai", "api_key_env": "GEMINI_API_KEY", "model": ""},
               "fields": ["model", "api_key_env"],
               "help": "Create a key in Google AI Studio and put it in the environment variable named here."},
    "vertex": {"kind": "openai", "label": "Google Vertex AI", "by": "Google Cloud", "group": "cloud",
               "defaults": {"project": "", "region": "global", "model": "", "auth": "command",
                            "token_command": "gcloud auth print-access-token"},
               "fields": ["project", "region", "model", "auth"], "auth_options": ["command"],
               "model_placeholder": "google/gemini-…",
               "help": "Signs in with the Google Cloud CLI (`gcloud auth login`). Uses Vertex AI's OpenAI-compatible endpoint, so models are named like google/…"},
    "bedrock": {"kind": "bedrock", "label": "Amazon Bedrock", "by": "AWS", "group": "cloud",
                "defaults": {"region": "us-east-1", "model": "", "api_key_env": "AWS_BEARER_TOKEN_BEDROCK", "profile": ""},
                "fields": ["region", "model", "profile", "api_key_env"],
                "model_label": "Model or inference profile ID",
                "help": "Uses a Bedrock API key from the environment variable named here, or your AWS credentials: "
                        "environment variables, ~/.aws/credentials, or an SSO profile (`aws sso login`)."},
    "github": {"kind": "openai", "label": "GitHub Models", "by": "GitHub", "group": "cloud",
               "defaults": {"base_url": "https://models.github.ai/inference", "api_key_env": "GITHUB_TOKEN", "model": "",
                            "models_url": "https://models.github.ai/catalog/models"},
               "fields": ["model", "api_key_env"],
               "help": "A GitHub token with the models permission. Copilot subscriptions raise the free limits."},
    "mistral": {"kind": "openai", "label": "Mistral", "by": "Mistral AI", "group": "cloud",
                "defaults": {"base_url": "https://api.mistral.ai/v1", "api_key_env": "MISTRAL_API_KEY", "model": ""},
                "fields": ["model", "api_key_env"]},
    "groq": {"kind": "openai", "label": "Groq", "by": "Groq", "group": "cloud",
             "defaults": {"base_url": "https://api.groq.com/openai/v1", "api_key_env": "GROQ_API_KEY", "model": ""},
             "fields": ["model", "api_key_env"]},
    "openrouter": {"kind": "openai", "label": "OpenRouter", "by": "OpenRouter", "group": "cloud",
                   "defaults": {"base_url": "https://openrouter.ai/api/v1", "api_key_env": "OPENROUTER_API_KEY", "model": ""},
                   "fields": ["model", "api_key_env"]},
    "xai": {"kind": "openai", "label": "xAI Grok", "by": "xAI", "group": "cloud",
            "defaults": {"base_url": "https://api.x.ai/v1", "api_key_env": "XAI_API_KEY", "model": ""},
            "fields": ["model", "api_key_env"]},
    "deepseek": {"kind": "openai", "label": "DeepSeek", "by": "DeepSeek", "group": "cloud",
                 "defaults": {"base_url": "https://api.deepseek.com/v1", "api_key_env": "DEEPSEEK_API_KEY", "model": ""},
                 "fields": ["model", "api_key_env"]},
    "together": {"kind": "openai", "label": "Together AI", "by": "Together", "group": "cloud",
                 "defaults": {"base_url": "https://api.together.xyz/v1", "api_key_env": "TOGETHER_API_KEY", "model": ""},
                 "fields": ["model", "api_key_env"]},
    # ------------------------------------------------------------- local
    "lmstudio": {"kind": "openai", "label": "LM Studio", "by": "On this computer", "group": "local",
                 "defaults": {"base_url": "http://localhost:1234/v1", "model": ""}, "fields": ["base_url", "model"],
                 "help": "In LM Studio open Developer and start the server, then load a model."},
    "llamacpp": {"kind": "openai", "label": "llama.cpp", "by": "On this computer", "group": "local",
                 "defaults": {"base_url": "http://localhost:8080/v1", "model": ""}, "fields": ["base_url", "model"],
                 "help": "Start `llama-server -m model.gguf`; the model name can be anything."},
    "ollama": {"kind": "ollama", "label": "Ollama", "by": "On this computer", "group": "local",
               "defaults": {"endpoint": "http://localhost:11434", "model": ""}, "fields": ["endpoint", "model"]},
    "vllm": {"kind": "openai", "label": "vLLM", "by": "Your server", "group": "local",
             "defaults": {"base_url": "http://localhost:8000/v1", "model": ""}, "fields": ["base_url", "model", "api_key_env"]},
    "openai": {"kind": "openai", "label": "Other OpenAI-compatible", "by": "Any server", "group": "local",
               "defaults": {"base_url": "http://localhost:1234/v1", "model": "", "api_key_env": "", "auth": "bearer"},
               "fields": ["base_url", "model", "auth"], "auth_options": ["bearer", "api-key", "command", "none"],
               "help": "Any server with /v1/chat/completions: LocalAI, Jan, text-generation-webui, a company gateway or proxy."},
    "rules": {"kind": "rules", "label": "Built-in planner", "by": "No model", "group": "local", "defaults": {},
              "help": "Plans common requests offline (buffers, selections, summaries, terrain, and any toolbox tool you name). Nothing leaves the computer."},
}


def kind_of(preset: str) -> str:
    return (PRESETS.get(preset) or {}).get("kind", "")


KEY_URLS = {
    "anthropic": "https://console.anthropic.com/settings/keys", "openai_platform": "https://platform.openai.com/api-keys",
    "gemini": "https://aistudio.google.com/apikey", "mistral": "https://console.mistral.ai/api-keys",
    "groq": "https://console.groq.com/keys", "openrouter": "https://openrouter.ai/keys", "xai": "https://console.x.ai",
    "deepseek": "https://platform.deepseek.com/api_keys", "together": "https://api.together.ai/settings/api-keys",
    "github": "https://github.com/settings/personal-access-tokens/new",
}
# Connections that take a pasted key (the rest sign in another way, or need none).
PASTE_KEY = {"anthropic", "openai_platform", "gemini", "mistral", "groq", "openrouter", "xai", "deepseek", "together", "github", "azure"}


def key_env(preset: str, cfg: dict | None = None) -> str:
    if preset == "anthropic":
        return "ANTHROPIC_API_KEY"
    return (cfg or {}).get("api_key_env") or ((PRESETS.get(preset) or {}).get("defaults") or {}).get("api_key_env", "")


def config_for(pol: dict, preset: str) -> dict:
    from . import secrets_store
    cfg = dict((PRESETS.get(preset) or {}).get("defaults") or {})
    cfg.update({k: v for k, v in (pol.get(preset) or {}).items() if v not in (None,)})
    cfg.pop("api_key", None)  # never read a key from settings
    if preset in PASTE_KEY:
        k = secrets_store.get_key(preset, key_env(preset, cfg))
        if k:
            cfg["api_key"] = k
    return cfg


def public_presets() -> list[dict]:
    return [{"id": k, **{x: y for x, y in v.items()}, "key_url": KEY_URLS.get(k, ""), "paste_key": k in PASTE_KEY,
             "key_env": key_env(k)} for k, v in PRESETS.items()]


# ------------------------------------------------------------------ http
def http_json(url, body=None, headers=None, timeout=300, method=None, raw: bytes | None = None):
    data = raw if raw is not None else (json.dumps(body).encode() if body is not None else None)
    req = urllib.request.Request(url, data, {"Content-Type": "application/json", **(headers or {})},
                                 method=method or ("POST" if data is not None else "GET"))
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return json.loads(r.read() or b"{}")
    except urllib.error.HTTPError as e:
        detail = e.read().decode("utf-8", "replace")[:300]
        if e.code in (401, 403):
            raise ToolError(f"{_host(url)} refused the sign-in ({e.code}): {detail or e.reason}. Check the key or sign in again.") from e
        raise ToolError(f"{url} answered {e.code}: {detail or e.reason}") from e
    except OSError as e:
        why = getattr(e, "reason", e)
        if isinstance(why, ConnectionRefusedError) or "10061" in str(why) or "refused" in str(why).lower():
            raise ToolError(f"Nothing is answering at {url}. Start the model server (in LM Studio: Developer, Start server) or check the URL.") from e
        raise ToolError(f"Cannot reach {url}: {why}") from e


def _host(url):
    return urllib.parse.urlsplit(url).netloc or url


def env_key(name: str, required=True) -> str:
    if not name:
        return ""
    v = os.environ.get(name, "")
    if required and not v:
        raise ToolError(f"The environment variable {name} is not set. Set it to the key and restart Magis.")
    return v


_TOKENS: dict[str, tuple[float, str]] = {}


def command_token(cmd: str) -> str:
    """Run a sign-in command (gcloud, az ...) and return its output as a bearer token, cached for 40 minutes."""
    cmd = (cmd or "").strip()
    if not cmd:
        raise ToolError("Set the sign-in command for this connection.")
    hit = _TOKENS.get(cmd)
    if hit and hit[0] > time.time():
        return hit[1]
    try:
        r = subprocess.run(cmd, shell=True, capture_output=True, text=True, timeout=90)
    except (OSError, subprocess.TimeoutExpired) as e:
        raise ToolError(f"The sign-in command did not finish: {e}") from e
    tok = (r.stdout or "").strip().splitlines()[-1].strip() if (r.stdout or "").strip() else ""
    if r.returncode or not tok:
        tool = cmd.split()[0]
        why = (r.stderr or r.stdout or "").strip().splitlines()[-1:] or ["no output"]
        raise ToolError(f"`{tool}` could not give a sign-in token ({why[0][:160]}). Sign in with it in a terminal first "
                        f"(for example `{tool} login` or `{tool} auth login`), then try again.")
    _TOKENS[cmd] = (time.time() + 40 * 60, tok)
    return tok


# ---------------------------------------------------------------- openai
def openai_base(cfg: dict) -> str:
    base = (cfg.get("base_url") or "").rstrip("/")
    if cfg.get("project"):  # Vertex AI
        region = cfg.get("region") or "global"
        host = "aiplatform.googleapis.com" if region == "global" else f"{region}-aiplatform.googleapis.com"
        base = f"https://{host}/v1/projects/{cfg['project']}/locations/{region}/endpoints/openapi"
    if not base:
        raise ToolError("Set the server URL for this connection in the agent settings.")
    if "YOUR-RESOURCE" in base:
        raise ToolError("Put your Azure resource name in the endpoint URL.")
    return base


def openai_headers(cfg: dict) -> dict:
    auth = cfg.get("auth") or ("bearer" if cfg.get("api_key_env") or cfg.get("api_key") else "none")
    if auth == "command":
        return {"Authorization": f"Bearer {command_token(cfg.get('token_command', ''))}"}
    if auth == "none" and not cfg.get("api_key"):
        return {}
    key = cfg.get("api_key") or env_key(cfg.get("api_key_env", ""))
    if not key:
        return {}
    return {"api-key": key} if auth == "api-key" else {"Authorization": f"Bearer {key}"}


def openai_chat(cfg: dict, system: str, messages: list, schema: dict) -> tuple[str, str]:
    base = openai_base(cfg)
    if not cfg.get("model"):
        raise ToolError("Choose a model for this connection in the agent settings.")
    msgs = [{"role": "system", "content": system}] + messages
    formats = [{"type": "json_schema", "json_schema": {"name": "plan", "schema": schema, "strict": True}},
               {"type": "json_object"}, None]
    last = None
    headers = openai_headers(cfg)
    for fmt in formats:  # not every server supports structured output; fall back to plain JSON in the text
        body = {"model": cfg["model"], "messages": msgs, **({"response_format": fmt} if fmt else {})}
        if not cfg.get("no_temperature"):
            body["temperature"] = 0.2
        try:
            out = http_json(base + "/chat/completions", body, headers)
        except ToolError as e:
            last = e
            if " 400" in str(e) or " 422" in str(e):
                continue
            raise
        text = ((out.get("choices") or [{}])[0].get("message") or {}).get("content") or ""
        return text, out.get("model") or cfg["model"]
    raise last or ToolError("The server did not answer")


def openai_models(cfg: dict) -> list[str]:
    url = cfg.get("models_url") or openai_base(cfg) + "/models"
    out = http_json(url, headers=openai_headers(cfg), timeout=20)
    items = out if isinstance(out, list) else out.get("data") or out.get("models") or []
    return sorted({(m.get("id") or m.get("name") or "") for m in items if isinstance(m, dict)} - {""})


# ---------------------------------------------------------------- ollama
def ollama_chat(cfg: dict, system: str, messages: list, schema: dict) -> tuple[str, str]:
    if not cfg.get("model"):
        raise ToolError("Choose an Ollama model in the agent settings.")
    url = (cfg.get("endpoint") or "http://localhost:11434").rstrip("/") + "/api/chat"
    body = {"model": cfg["model"], "stream": False, "format": schema,
            "messages": [{"role": "system", "content": system}] + messages}
    out = http_json(url, body)
    return (out.get("message") or {}).get("content", ""), cfg["model"]


def ollama_models(cfg: dict) -> list[str]:
    out = http_json((cfg.get("endpoint") or "http://localhost:11434").rstrip("/") + "/api/tags", timeout=10)
    return sorted(m.get("name") for m in out.get("models") or [])


# --------------------------------------------------------------- bedrock
def aws_credentials(cfg: dict) -> tuple[str, str, str]:
    profile = cfg.get("profile") or ""
    if not profile and os.environ.get("AWS_ACCESS_KEY_ID") and os.environ.get("AWS_SECRET_ACCESS_KEY"):
        return os.environ["AWS_ACCESS_KEY_ID"], os.environ["AWS_SECRET_ACCESS_KEY"], os.environ.get("AWS_SESSION_TOKEN", "")
    profile = profile or os.environ.get("AWS_PROFILE") or "default"
    f = Path(os.environ.get("AWS_SHARED_CREDENTIALS_FILE") or Path.home() / ".aws" / "credentials")
    cp = configparser.RawConfigParser()
    try:
        cp.read(f)
    except configparser.Error:
        pass
    if cp.has_section(profile) and cp.has_option(profile, "aws_access_key_id"):
        return (cp.get(profile, "aws_access_key_id"), cp.get(profile, "aws_secret_access_key"),
                cp.get(profile, "aws_session_token", fallback=""))
    try:  # SSO and other profiles the AWS CLI understands
        r = subprocess.run(["aws", "configure", "export-credentials", "--profile", profile, "--format", "process"],
                           capture_output=True, text=True, timeout=60, shell=os.name == "nt")
        if r.returncode == 0:
            j = json.loads(r.stdout)
            return j["AccessKeyId"], j["SecretAccessKey"], j.get("SessionToken", "")
    except (OSError, ValueError, KeyError, subprocess.TimeoutExpired):
        pass
    raise ToolError("No AWS sign-in found. Set a Bedrock API key in the environment variable named in the settings, "
                    "or AWS credentials (environment, ~/.aws/credentials, or `aws sso login` for the profile).")


def sigv4_headers(method: str, url: str, body: bytes, region: str, service: str, creds: tuple[str, str, str],
                  now: _dt.datetime | None = None) -> dict:
    ak, sk, tok = creds
    u = urllib.parse.urlsplit(url)
    t = now or _dt.datetime.now(_dt.timezone.utc)
    amz, day = t.strftime("%Y%m%dT%H%M%SZ"), t.strftime("%Y%m%d")
    payload = hashlib.sha256(body).hexdigest()
    h = {"host": u.netloc, "x-amz-date": amz, "x-amz-content-sha256": payload}
    if tok:
        h["x-amz-security-token"] = tok
    names = sorted(h)
    q = urllib.parse.parse_qsl(u.query, keep_blank_values=True)
    cq = "&".join(f"{urllib.parse.quote(k, safe='-_.~')}={urllib.parse.quote(v, safe='-_.~')}" for k, v in sorted(q))
    canon = "\n".join([method, urllib.parse.quote(u.path or "/", safe="/~"), cq,
                       "".join(f"{n}:{h[n].strip()}\n" for n in names), ";".join(names), payload])
    scope = f"{day}/{region}/{service}/aws4_request"
    sts = "\n".join(["AWS4-HMAC-SHA256", amz, scope, hashlib.sha256(canon.encode()).hexdigest()])
    k = ("AWS4" + sk).encode()
    for part in (day, region, service, "aws4_request"):
        k = hmac.new(k, part.encode(), hashlib.sha256).digest()
    sig = hmac.new(k, sts.encode(), hashlib.sha256).hexdigest()
    h["Authorization"] = f"AWS4-HMAC-SHA256 Credential={ak}/{scope}, SignedHeaders={';'.join(names)}, Signature={sig}"
    h.pop("host")
    return h


def _bedrock_call(cfg: dict, url: str, body: dict | None, timeout=300):
    raw = json.dumps(body).encode() if body is not None else b""
    method = "POST" if body is not None else "GET"
    key = cfg.get("api_key") or env_key(cfg.get("api_key_env", ""), required=False)
    if key:
        headers = {"Authorization": f"Bearer {key}"}
    else:
        headers = sigv4_headers(method, url, raw, cfg.get("region") or "us-east-1", "bedrock", aws_credentials(cfg))
    return http_json(url, headers=headers, timeout=timeout, method=method, raw=raw if body is not None else None)


def bedrock_runtime(cfg: dict) -> str:
    return (cfg.get("endpoint") or f"https://bedrock-runtime.{cfg.get('region') or 'us-east-1'}.amazonaws.com").rstrip("/")


def bedrock_chat(cfg: dict, system: str, messages: list, schema: dict) -> tuple[str, str]:
    if not cfg.get("model"):
        raise ToolError("Choose a Bedrock model or inference profile in the agent settings.")
    msgs = []
    for m in messages:  # Converse wants alternating turns starting with the user
        role = "assistant" if m["role"] == "assistant" else "user"
        if msgs and msgs[-1]["role"] == role:
            msgs[-1]["content"][0]["text"] += "\n\n" + m["content"]
        else:
            msgs.append({"role": role, "content": [{"text": m["content"]}]})
    body = {"system": [{"text": system + "\n\nAnswer with the JSON object only."}], "messages": msgs,
            "inferenceConfig": {"maxTokens": 8000}}
    url = f"{bedrock_runtime(cfg)}/model/{urllib.parse.quote(cfg['model'], safe='')}/converse"
    out = _bedrock_call(cfg, url, body)
    parts = ((out.get("output") or {}).get("message") or {}).get("content") or []
    return next((p["text"] for p in parts if "text" in p), ""), cfg["model"]


def bedrock_models(cfg: dict) -> list[str]:
    region = cfg.get("region") or "us-east-1"
    base = (cfg.get("control_endpoint") or f"https://bedrock.{region}.amazonaws.com").rstrip("/")
    ids = set()
    out = _bedrock_call(cfg, base + "/inference-profiles?maxResults=1000", None, timeout=20)
    ids |= {p.get("inferenceProfileId") for p in out.get("inferenceProfileSummaries") or []}
    try:
        out = _bedrock_call(cfg, base + "/foundation-models?byOutputModality=TEXT", None, timeout=20)
        ids |= {m.get("modelId") for m in out.get("modelSummaries") or []
                if "ON_DEMAND" in (m.get("inferenceTypesSupported") or ["ON_DEMAND"])}
    except ToolError:
        pass
    return sorted(i for i in ids if i)


# -------------------------------------------------------------- anthropic
def claude_ready() -> bool:
    """True when the Anthropic SDK can find credentials (API key, auth token, or an `ant auth login` profile)."""
    from . import secrets_store
    if secrets_store.get_key("anthropic", "ANTHROPIC_API_KEY"):
        return True
    try:
        import anthropic
        c = anthropic.Anthropic()
        return bool(c.api_key or c.auth_token or getattr(c, "credentials", None))
    except Exception:  # noqa: BLE001
        return False


def anthropic_chat(cfg: dict, system: str, messages: list, schema: dict) -> tuple[str, str]:
    import anthropic
    try:
        client = anthropic.Anthropic(timeout=240, max_retries=2, **({"api_key": cfg["api_key"]} if cfg.get("api_key") else {}))
        if not (client.api_key or client.auth_token or getattr(client, "credentials", None)):
            raise RuntimeError("no credentials")
    except Exception:  # noqa: BLE001
        raise ToolError("Claude isn't connected yet. Paste an API key in the agent settings.")
    try:
        resp = client.beta.messages.create(
            model=cfg.get("model") or "claude-opus-5-5",
            max_tokens=16000,
            betas=["server-side-fallback-2026-07-01"],
            fallbacks="default",
            system=system,
            messages=messages,
            output_config={"effort": cfg.get("effort") or "medium",
                           "format": {"type": "json_schema", "schema": schema}},
        )
    except anthropic.AuthenticationError:
        raise ToolError("Claude didn't accept the API key. Paste a new one in the agent settings.")
    except anthropic.PermissionDeniedError:
        raise ToolError("This Claude account cannot use that model. Pick another model in the agent settings.")
    except anthropic.NotFoundError:
        raise ToolError("That Claude model was not found. Check the model in the agent settings.")
    except anthropic.RateLimitError:
        raise ToolError("Claude is rate limited right now. Try again in a moment.")
    except anthropic.APIStatusError as e:
        raise ToolError(f"Claude returned an error ({e.status_code}): {e.message}")
    except anthropic.APIConnectionError:
        raise ToolError("Cannot reach the Anthropic API. Check the network, or pick a local model.")
    if resp.stop_reason == "refusal":
        raise ToolError("Claude declined this request.")
    return next((b.text for b in resp.content if getattr(b, "type", "") == "text"), ""), resp.model


def anthropic_models(cfg: dict) -> list[str]:
    if not (cfg.get("api_key") or claude_ready()):
        raise ToolError("Paste a Claude API key first.")
    import anthropic
    try:
        c = anthropic.Anthropic(timeout=20, **({"api_key": cfg["api_key"]} if cfg.get("api_key") else {}))
        return [m.id for m in c.models.list(limit=50)]
    except anthropic.AuthenticationError:
        raise ToolError("Claude didn't accept that key. Check you copied all of it.") from None
    except anthropic.APIConnectionError:
        raise ToolError("Can't reach Claude. Check the internet connection.") from None
    except Exception as e:  # noqa: BLE001
        raise ToolError(f"Could not list Claude models: {e}") from e


CHAT = {"anthropic": anthropic_chat, "openai": openai_chat, "ollama": ollama_chat, "bedrock": bedrock_chat}
MODELS = {"anthropic": anthropic_models, "openai": openai_models, "ollama": ollama_models, "bedrock": bedrock_models}


def chat(preset: str, cfg: dict, system: str, messages: list, schema: dict) -> tuple[str, str]:
    return CHAT[kind_of(preset)](cfg, system, messages, schema)


def list_models(preset: str, cfg: dict) -> list[str]:
    fn = MODELS.get(kind_of(preset))
    return fn(cfg) if fn else []


def label(preset: str, cfg: dict) -> str:
    p = PRESETS.get(preset)
    if not p:
        return "Not set up"
    if p["kind"] == "rules":
        return p["label"]
    return cfg.get("model") or p["label"]
