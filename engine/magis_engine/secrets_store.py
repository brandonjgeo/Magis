# SPDX-License-Identifier: Apache-2.0
"""API keys for model connections.

A pasted key lives in this engine process's memory for the session. If the user ticks "Remember the key
on this computer", it also goes to the operating system's credential store (Windows Credential Manager,
the macOS Keychain, or the Secret Service on Linux), never to Magis's settings files or the project.
"""
from __future__ import annotations

import os
import shutil
import subprocess
import sys

SERVICE = "Magis"
LEGACY = "GIS Pro"  # keys remembered by earlier versions, before the app was renamed: still read, and forgotten with the rest
_SESSION: dict[str, str] = {}


# ------------------------------------------------------------ OS stores
def _win():
    import ctypes
    from ctypes import wintypes

    class CREDENTIAL(ctypes.Structure):
        _fields_ = [("Flags", wintypes.DWORD), ("Type", wintypes.DWORD), ("TargetName", wintypes.LPWSTR),
                    ("Comment", wintypes.LPWSTR), ("LastWritten", wintypes.FILETIME),
                    ("CredentialBlobSize", wintypes.DWORD), ("CredentialBlob", ctypes.POINTER(ctypes.c_char)),
                    ("Persist", wintypes.DWORD), ("AttributeCount", wintypes.DWORD), ("Attributes", ctypes.c_void_p),
                    ("TargetAlias", wintypes.LPWSTR), ("UserName", wintypes.LPWSTR)]
    adv = ctypes.WinDLL("advapi32", use_last_error=True)
    adv.CredReadW.argtypes = [wintypes.LPCWSTR, wintypes.DWORD, wintypes.DWORD, ctypes.POINTER(ctypes.POINTER(CREDENTIAL))]
    adv.CredWriteW.argtypes = [ctypes.POINTER(CREDENTIAL), wintypes.DWORD]
    adv.CredDeleteW.argtypes = [wintypes.LPCWSTR, wintypes.DWORD, wintypes.DWORD]
    adv.CredFree.argtypes = [ctypes.c_void_p]
    return ctypes, CREDENTIAL, adv


def _target(name: str, service: str = SERVICE) -> str:
    return f"{service}/{name}"


def _os_set(name: str, value: str) -> bool:
    try:
        if sys.platform == "win32":
            ctypes, CREDENTIAL, adv = _win()
            blob = value.encode("utf-16-le")
            c = CREDENTIAL()
            c.Type = 1  # CRED_TYPE_GENERIC
            c.TargetName = _target(name)
            c.UserName = "api-key"
            c.CredentialBlobSize = len(blob)
            c.CredentialBlob = ctypes.cast(ctypes.create_string_buffer(blob, len(blob)), ctypes.POINTER(ctypes.c_char))
            c.Persist = 2  # CRED_PERSIST_LOCAL_MACHINE: this user, this computer
            return bool(adv.CredWriteW(ctypes.byref(c), 0))
        if sys.platform == "darwin":
            r = subprocess.run(["security", "add-generic-password", "-U", "-s", SERVICE, "-a", name, "-w", value],
                               capture_output=True, timeout=20)
            return r.returncode == 0
        if shutil.which("secret-tool"):
            r = subprocess.run(["secret-tool", "store", "--label", f"{SERVICE} {name}", "service", SERVICE, "account", name],
                               input=value.encode(), capture_output=True, timeout=20)
            return r.returncode == 0
    except Exception:  # noqa: BLE001
        return False
    return False


def _os_get(name: str) -> str:
    return _os_get_from(name, SERVICE) or _os_get_from(name, LEGACY)


def _os_get_from(name: str, service: str) -> str:
    try:
        if sys.platform == "win32":
            ctypes, CREDENTIAL, adv = _win()
            p = ctypes.POINTER(CREDENTIAL)()
            if not adv.CredReadW(_target(name, service), 1, 0, ctypes.byref(p)):
                return ""
            try:
                n = p.contents.CredentialBlobSize
                return ctypes.string_at(p.contents.CredentialBlob, n).decode("utf-16-le")
            finally:
                adv.CredFree(p)
        if sys.platform == "darwin":
            r = subprocess.run(["security", "find-generic-password", "-s", service, "-a", name, "-w"], capture_output=True, timeout=20)
            return r.stdout.decode().strip() if r.returncode == 0 else ""
        if shutil.which("secret-tool"):
            r = subprocess.run(["secret-tool", "lookup", "service", service, "account", name], capture_output=True, timeout=20)
            return r.stdout.decode().strip() if r.returncode == 0 else ""
    except Exception:  # noqa: BLE001
        return ""
    return ""


def _os_delete(name: str) -> None:
    for service in (SERVICE, LEGACY):
        _os_delete_from(name, service)


def _os_delete_from(name: str, service: str) -> None:
    try:
        if sys.platform == "win32":
            _, _, adv = _win()
            adv.CredDeleteW(_target(name, service), 1, 0)
        elif sys.platform == "darwin":
            subprocess.run(["security", "delete-generic-password", "-s", service, "-a", name], capture_output=True, timeout=20)
        elif shutil.which("secret-tool"):
            subprocess.run(["secret-tool", "clear", "service", service, "account", name], capture_output=True, timeout=20)
    except Exception:  # noqa: BLE001
        pass


def can_remember() -> bool:
    return sys.platform in ("win32", "darwin") or bool(shutil.which("secret-tool"))


def store_name() -> str:
    return {"win32": "Windows Credential Manager", "darwin": "the macOS Keychain"}.get(sys.platform, "the system keyring")


# ------------------------------------------------------------ public
def set_key(name: str, value: str, remember: bool = False) -> bool:
    """Keep a key for this session, and in the OS store if asked. Returns whether it was remembered."""
    value = (value or "").strip()
    if not value:
        return False
    _SESSION[name] = value
    if remember:
        return _os_set(name, value)
    return False


def get_key(name: str, env: str = "") -> str:
    """The key for a connection: pasted this session, remembered on this computer, or from an env var."""
    if name in _SESSION:
        return _SESSION[name]
    v = _os_get(name)
    if v:
        _SESSION[name] = v
        return v
    return os.environ.get(env, "") if env else ""


def source(name: str, env: str = "") -> str:
    """Where the key comes from: 'session', 'saved', 'env' or ''."""
    if name in _SESSION:
        return "saved" if _os_get(name) == _SESSION[name] else "session"
    if _os_get(name):
        return "saved"
    if env and os.environ.get(env):
        return "env"
    return ""


def forget(name: str) -> None:
    _SESSION.pop(name, None)
    _os_delete(name)


def mask(v: str) -> str:
    return (v[:7] + "…" + v[-4:]) if len(v) > 14 else "…"
