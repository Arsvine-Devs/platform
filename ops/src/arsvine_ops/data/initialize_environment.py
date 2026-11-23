"""Initialize empty application state and credentials for a Web environment."""

from __future__ import annotations

import argparse
import datetime
import json
import os
import re
import secrets
import stat
from collections.abc import Mapping
from pathlib import Path

from arsvine_ops.data.provision import CONFIG, ENVIRONMENTS, atomic_write, update_environment
from arsvine_ops.web.registry import Site, load_registry

STATE = Path("/var/lib/arsvine-web")


def seed_files(root: Path, contents: Mapping[str, object], uid: int, gid: int) -> None:
    if root.is_symlink():
        raise ValueError("Seed root may not be a symbolic link")
    owns_files = hasattr(os, "geteuid") and os.geteuid() == 0
    for key, value in contents.items():
        relative = Path(key)
        if relative.is_absolute() or ".." in relative.parts:
            raise ValueError("Invalid seed file path")
        file = root / relative
        folders = [
            parent for parent in file.parents if parent != root and parent.is_relative_to(root)
        ]
        for parent in reversed(folders):
            if parent.is_symlink():
                raise ValueError("Seed directory may not be a symbolic link")
            parent.mkdir(mode=0o750, exist_ok=True)
            if owns_files:
                os.chown(parent, uid, gid, follow_symlinks=False)
        if file.is_symlink():
            raise ValueError("Seed file may not be a symbolic link")
        if file.is_file():
            continue
        atomic_write(file, json.dumps(value, ensure_ascii=False) + "\n", mode=0o640, replace=False)
        if owns_files:
            os.chown(file, uid, gid, follow_symlinks=False)


def lookup_password_file(slot: str) -> dict[str, str]:
    file = CONFIG / "environment-credentials" / f"{slot}.json"
    keys = ("auth", "console", "visitor", "protected")
    if file.exists():
        stored = json.loads(file.read_text(encoding="utf-8"))
        if not isinstance(stored, dict) or not all(
            isinstance(stored.get(k), str) and stored[k] for k in keys
        ):
            raise ValueError("Invalid stored environment credentials")
        return {name: stored[name] for name in keys}
    values = {name: secrets.token_urlsafe(36) for name in keys}
    try:
        atomic_write(file, json.dumps(values, indent=2) + "\n", replace=False)
    except FileExistsError:
        return lookup_password_file(slot)
    return values


def auth_client_bindings(
    auth_state: Path, *, issuer: str, realm: bool
) -> dict[str, dict[str, str]]:
    descriptor = os.open(auth_state, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(descriptor, "rb") as stream:
        attributes = os.fstat(stream.fileno())
        if (
            not stat.S_ISREG(attributes.st_mode)
            or attributes.st_uid != 0
            or attributes.st_mode & 0o077
        ):
            raise ValueError("Auth bootstrap state must be a private root-owned file")
        data = stream.read(65537)
    if len(data) > 65536:
        raise ValueError("Auth bootstrap state exceeds the expected size")
    state = json.loads(data)
    if state["issuer"] != issuer:
        raise ValueError("Auth bootstrap file belongs to another environment")

    def credentials(name: str) -> tuple[str, str]:
        client = state["clients"][name]
        identifier, secret = client["id"], client["secret"]
        if (
            not isinstance(identifier, str)
            or not re.fullmatch(r"[A-Za-z0-9_-]{1,200}", identifier, re.ASCII)
            or not isinstance(secret, str)
            or not re.fullmatch(r"[A-Za-z0-9_.~:+/=-]{1,1024}", secret, re.ASCII)
        ):
            raise ValueError("Invalid Auth client credential")
        return identifier, secret

    console, console_secret = credentials("console")
    result: dict[str, dict[str, str]] = {
        "console": {
            "AUTH_OIDC_CLIENT_ID": console,
            "AUTH_OIDC_CLIENT_SECRET": f"'{console_secret}'",
        },
        "content": {"CONTENT_USER_CLIENT_IDS": console, "CONTENT_CLIENT_GRANTS": "'{}'"},
    }
    if realm:
        realm_id, realm_secret = credentials("realm")
        if realm_id == console:
            raise ValueError("Console and Realm require distinct Auth clients")
        result["realm"] = {
            "CONTENT_SERVICE_CLIENT_ID": realm_id,
            "CONTENT_SERVICE_CLIENT_SECRET": f"'{realm_secret}'",
        }
        grants = {realm_id: {"scopes": ["content:protected:read"], "collections": ["posts"]}}
        result["content"]["CONTENT_CLIENT_GRANTS"] = (
            f"'{json.dumps(grants, separators=(',', ':'))}'"
        )
    return result


def environment_values(
    registrations: Mapping[str, Site], environment: str, auth_state: Path | None
) -> None:
    by_name = {
        name: entry.targets[environment].hostname
        for name, entry in registrations.items()
        if environment in entry.targets
    }
    if not by_name.keys() >= {"auth", "console", "content"}:
        raise ValueError("Register Auth, Console, and Content for this environment first")
    clients = (
        auth_client_bindings(
            auth_state, issuer=f"https://{by_name['auth']}", realm="realm" in by_name
        )
        if auth_state is not None
        else {}
    )
    values = lookup_password_file(environment)
    bindings = {
        "auth": {
            "BETTER_AUTH_SECRET": values["auth"],
            "AUTH_TRUSTED_ORIGINS": ",".join(
                f"https://{by_name[name]}" for name in ("auth", "console")
            ),
        },
        "console": {"SESSION_SECRET": values["console"], "TRUST_PROXY": "1"},
    }
    if "realm" in by_name:
        bindings["realm"] = {
            "ACCESS_GRANT_SECRET": values["protected"],
            "VISITOR_STATS_SECRET": values["visitor"],
            "TRUST_PROXY": "1",
        }
    for name, entries in clients.items():
        bindings.setdefault(name, {}).update(entries)
    for name, entries in bindings.items():
        update_environment(CONFIG / "env" / f"{name}-{environment}.env", entries)


def seed_empty(environment: str) -> None:
    import pwd

    timestamp = datetime.datetime.now(datetime.UTC)
    version = timestamp.strftime("%Y%m%dT%H%M%SZ")
    suffix = "live" if environment == "production" else "pr"
    private = STATE / "media" / environment / "private"
    pointer = "realm/catalog/current.json"
    if not (private / pointer).exists():
        account = pwd.getpwnam(f"aw-realm-{suffix}")
        directory = f"realm/catalog/versions/{version}"
        seed_files(
            private,
            {
                f"{directory}/audio.json": [],
                f"{directory}/home.json": [],
                f"{directory}/works.json": [],
                f"{directory}/links.json": [],
                f"{directory}/collections.json": {"collections": []},
                f"{directory}/static-assets.json": {"assets": {}},
                pointer: {"version": version},
            },
            0,
            account.pw_gid,
        )


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("environment", choices=ENVIRONMENTS)
    parser.add_argument("--auth-state", type=Path)
    args = parser.parse_args()
    if not hasattr(os, "geteuid") or os.geteuid() != 0:
        parser.error("Run as the Web host administrator")
    try:
        registrations = load_registry(CONFIG / "sites.json").sites
        environment_values(registrations, args.environment, args.auth_state)
        realm = registrations.get("realm")
        if realm is not None and args.environment in realm.targets:
            seed_empty(args.environment)
    except (OSError, ValueError, KeyError, TypeError) as error:
        parser.exit(1, f"Web environment setup failed: {error}\n")
    print(f"Initialized Web environment: {args.environment}")
