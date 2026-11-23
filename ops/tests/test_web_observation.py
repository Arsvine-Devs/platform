from pathlib import Path

import pytest

from arsvine_ops.web import observation
from arsvine_ops.web.registry import caddy_observed_config, load_registry


def test_origin_traffic_distinguishes_missing_zero_and_observed(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setattr(observation, "prometheus", lambda expressions: None)
    unavailable = observation.traffic("demo.example.com")
    assert unavailable["state"] == "unavailable" and unavailable["requests"] is None
    monkeypatch.setattr(observation, "prometheus", lambda expressions: {"gatewayUp": 1})
    assert observation.traffic("demo.example.com")["state"] == "no_samples"

    def query(expressions):
        assert all(
            'job="gateway",handler="vars",host="demo.example.com"' in expressions[key]
            for key in ("requests", "errors5xx", "p95Milliseconds")
        )
        return {"gatewayUp": 1, "requests": 8, "errors5xx": 2, "p95Milliseconds": 15}

    monkeypatch.setattr(observation, "prometheus", query)
    sample = observation.traffic("demo.example.com")
    assert sample == {
        "state": "available",
        "windowSeconds": 3600,
        "requests": 8,
        "errors5xx": 2,
        "p95Milliseconds": 15,
    }
    monkeypatch.setattr(
        observation,
        "prometheus",
        lambda expressions: {
            "gatewayUp": 1,
            "requests": 0,
            "errors5xx": 0,
            "p95Milliseconds": 15,
        },
    )
    zero = observation.traffic("demo.example.com")
    assert zero["requests"] == 0 and zero["p95Milliseconds"] is None


def test_exporter_current_values_allow_fractional_timestamps_and_disabled_tunnel(monkeypatch):
    def query(expressions):
        return observation.sample_values(
            [
                {"metric": {"projection": "hostUp"}, "value": [1_797_000_000.25, "1"]},
                {"metric": {"projection": "gatewayUp"}, "value": [1_797_000_000.25, "0"]},
                {
                    "metric": {"projection": "memoryTotalBytes"},
                    "value": [1_797_000_000.25, "800000000"],
                },
            ],
            set(expressions),
        )

    monkeypatch.setattr(observation, "prometheus", query)
    current = observation.infrastructure(tunnel_enabled=False)
    assert current["host"]["state"] == "available"
    assert current["host"]["memoryTotalBytes"] == 800000000
    assert current["host"]["cpuPercent"] is None
    assert current["gateway"] == {"state": "unavailable"}
    assert current["tunnel"] == {
        "state": "not_configured",
        "connections": None,
        "activeStreams": None,
    }


def test_ingress_reports_an_existing_empty_log_differently_from_an_unreadable_log(tmp_path: Path):
    log = tmp_path / "ingress.json"
    result = observation.ingress(log)
    assert result["state"] == "unavailable"
    assert result["requests"] is None
    log.touch()
    result = observation.ingress(log)
    assert result["state"] == "available"
    assert result["requests"] == 0
    assert result["sampled"]


def test_public_access_redirect_is_separate_from_origin():
    assert observation.access_redirect(
        "demo.example.com", "/", "https://team.cloudflareaccess.com/cdn-cgi/access/login/demo"
    )
    assert not observation.access_redirect(
        "demo.example.com", "/", "https://login.example.com/cdn-cgi/access/login/demo"
    )
    assert (
        observation.check_public("demo.example.com", "/", protected=True, enabled=False)["state"]
        == "not_checked"
    )
    assert observation.check_origin(lambda: 503)["state"] == "not_ready"


def test_caddy_wraps_only_the_registered_outer_routes(tmp_path: Path):
    source = tmp_path / "sites.json"
    source.write_text(
        '{"sites":[{"id":"demo","repository":"example/demo","runtime":"static","productionRef":"main","production":{"hostname":"demo.example.com"}}]}',
        encoding="utf-8",
    )
    registry = load_registry(source)
    outer = {
        "match": [{"host": ["demo.example.com"]}],
        "handle": [{"handler": "subroute", "routes": [{"handle": [{"handler": "file_server"}]}]}],
    }
    fallback = {"handle": [{"handler": "static_response"}]}
    config = {"apps": {"http": {"servers": {"srv0": {"routes": [outer, fallback]}}}}}
    caddy_observed_config(config, registry.sites)
    assert outer["handle"][0]["handler"] == "vars"
    assert outer["handle"][1]["handler"] == "subroute"
    assert fallback["handle"] == [{"handler": "static_response"}]
