import argparse
import json
import os
import subprocess
from pathlib import Path
from types import SimpleNamespace

import pytest

from arsvine_ops.data import initialize_environment, provision
from arsvine_ops.data.initialize_environment import seed_files


def postgres_site(site: str, port: int) -> dict[str, object]:
    return {
        "id": site,
        "repository": "example/platform",
        "runtime": "node",
        "productionRef": "main",
        "localServices": ["postgres"],
        "production": {"hostname": f"{site}.example.com", "port": port},
    }


def test_scoped_postgres_provisions_a_content_owned_database_per_environment(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    registry = tmp_path / "sites.json"
    content = postgres_site("content", 12006)
    content["preview"] = {
        "hostname": "preview-content.example.com",
        "port": 12007,
        "accessAudience": "a" * 64,
    }
    realm = postgres_site("realm", 12008)
    realm["localServices"] = ["postgres", "valkey"]
    registry.write_text(json.dumps({"sites": [realm, content]}))
    monkeypatch.setattr(provision, "CONFIG", tmp_path)
    monkeypatch.setattr(provision.os, "geteuid", lambda: 0, raising=False)
    monkeypatch.setattr(
        provision,
        "psql",
        lambda *args, **kwargs: subprocess.CompletedProcess(args, 0, "127.0.0.1\n", ""),
    )
    writer_roles = {env: provision.role("content", env) for env in ("production", "preview")}
    writers: list[tuple[str, str]] = []
    monkeypatch.setattr(
        provision, "postgres_setup", lambda user, password: writers.append((user, password))
    )

    def unexpected(*args, **kwargs):
        pytest.fail("A scoped PostgreSQL invocation must leave the shared Valkey instance alone")

    monkeypatch.setattr(provision.shutil, "which", unexpected)
    monkeypatch.setattr(provision, "apply_valkey", unexpected)
    parser = argparse.ArgumentParser()
    provision.add_arguments(parser)
    scope = ["--sites", str(registry), "--site", "content"]
    provision.command(parser.parse_args(scope), parser)
    assert json.loads(capsys.readouterr().out) == {
        "postgres": sorted(writer_roles.values()),
        "valkey": [],
    }
    assert writers == []
    provision.command(parser.parse_args([*scope, "--apply"]), parser)
    assert {user for user, _ in writers} == set(writer_roles.values())
    assert writers[0][1] != writers[1][1]
    for environment, role in writer_roles.items():
        file = tmp_path / f"env/content-{environment}.env"
        assert file.read_text().startswith(f"CONTENT_DATABASE_URL=postgresql://{role}:")
        assert file.read_text().endswith(f"/{role}\n")
    assert provision.registered_slots(registry, project="realm")[1] == set()
    assert provision.registered_slots(registry)[1] == {("realm", "production")}


@pytest.mark.skipif(os.name != "posix", reason="Uses root-owned Auth state")
def test_auth_state_binds_only_same_environment_client_ids_to_content(tmp_path, monkeypatch):
    state = tmp_path / "state.json"
    state.write_text(
        json.dumps(
            {
                "issuer": "https://auth-preview.example.com",
                "clients": {
                    "console": {"id": "console-preview", "secret": "fixture-console-secret"},
                    "realm": {"id": "realm-preview", "secret": "fixture-realm-secret"},
                },
            }
        )
    )
    state.chmod(0o600)
    real_fstat = os.fstat

    def root_file(fd):
        attributes = list(real_fstat(fd))
        attributes[4] = 0
        return os.stat_result(attributes)

    monkeypatch.setattr(initialize_environment.os, "fstat", root_file)
    with pytest.raises(ValueError, match="another environment"):
        initialize_environment.auth_client_bindings(
            state, issuer="https://auth.example.com", realm=True
        )
    bound = initialize_environment.auth_client_bindings(
        state, issuer="https://auth-preview.example.com", realm=True
    )
    assert bound["content"]["CONTENT_USER_CLIENT_IDS"] == "console-preview"
    assert json.loads(bound["content"]["CONTENT_CLIENT_GRANTS"].strip("'")) == {
        "realm-preview": {"scopes": ["content:protected:read"], "collections": ["posts"]},
    }
    assert set(bound["content"]) == {"CONTENT_CLIENT_GRANTS", "CONTENT_USER_CLIENT_IDS"}
    assert bound["realm"]["CONTENT_SERVICE_CLIENT_ID"] == "realm-preview"
    state.chmod(0o644)
    with pytest.raises(ValueError, match="private root-owned"):
        initialize_environment.auth_client_bindings(
            state, issuer="https://auth-preview.example.com", realm=True
        )


def test_valkey_configuration_is_retried_until_running(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(provision, "CONFIG", tmp_path)
    monkeypatch.setattr(provision, "VALKEY_UNIT", tmp_path / "test.service")
    starts: list[str] = []

    def run(*args: str) -> subprocess.CompletedProcess[str]:
        action = args[1]
        if action in {"start", "restart"}:
            starts.append(action)
        if starts == ["restart"]:
            raise subprocess.CalledProcessError(1, args)
        return subprocess.CompletedProcess(args, 0, "", "")

    monkeypatch.setattr(provision, "run", run)
    with pytest.raises(subprocess.CalledProcessError):
        provision.apply_valkey("/bin/valkey-server", "bind 127.0.0.1\n")
    assert (tmp_path / "valkey.conf").is_file()
    assert not (tmp_path / "valkey.applied").exists()
    starts.append("retry")
    provision.apply_valkey("/bin/valkey-server", "bind 127.0.0.1\n")
    assert (tmp_path / "valkey.applied").is_file()
    provision.apply_valkey("/bin/valkey-server", "bind 127.0.0.1\n")
    provision.apply_valkey("/opt/valkey/bin/valkey-server", "bind 127.0.0.1\n")
    assert starts == ["restart", "retry", "restart", "start", "restart"]


def test_seeding_keeps_active_files_and_can_be_retried(tmp_path: Path) -> None:
    content = tmp_path / "realm/catalog/current.json"
    content.parent.mkdir(parents=True)
    content.write_text('{"version":"already-active"}', encoding="utf-8")
    contents = {"realm/catalog/current.json": {"version": "initial"}, "missing/catalog.json": {}}
    seed_files(tmp_path, contents, 0, 0)
    seed_files(tmp_path, contents, 0, 0)
    assert content.read_text(encoding="utf-8") == '{"version":"already-active"}'
    assert (tmp_path / "missing/catalog.json").is_file()


@pytest.mark.skipif(os.name != "posix", reason="Uses POSIX catalog ownership")
def test_realm_seed_exposes_only_a_complete_private_catalog(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    import pwd

    monkeypatch.setattr(initialize_environment, "STATE", tmp_path)
    monkeypatch.setattr(pwd, "getpwnam", lambda _: SimpleNamespace(pw_gid=os.getgid()))
    (tmp_path / "media/preview/private").mkdir(parents=True)
    initialize_environment.seed_empty("preview")
    private = tmp_path / "media/preview/private/realm/catalog"
    version = json.loads((private / "current.json").read_text())["version"]
    catalog = private / "versions" / version
    assert {item.name for item in catalog.iterdir()} == {
        "audio.json",
        "collections.json",
        "home.json",
        "links.json",
        "static-assets.json",
        "works.json",
    }
    assert not (tmp_path / "media/preview/public").exists()
