from pathlib import Path

from arsvine_ops.web import diagnostics


def test_ingress_reports_an_existing_empty_log_differently_from_an_unreadable_log(tmp_path: Path):
    log = tmp_path / "ingress.json"
    result = diagnostics.ingress(log)
    assert result["state"] == "unavailable"
    assert result["requests"] is None
    log.touch()
    result = diagnostics.ingress(log)
    assert result["state"] == "available"
    assert result["requests"] == 0
    assert result["sampled"]


def test_public_access_redirect_is_separate_from_origin():
    assert diagnostics.access_redirect(
        "demo.example.com", "/", "https://team.cloudflareaccess.com/cdn-cgi/access/login/demo"
    )
    assert not diagnostics.access_redirect(
        "demo.example.com", "/", "https://login.example.com/cdn-cgi/access/login/demo"
    )
    assert (
        diagnostics.check_public("demo.example.com", "/", protected=True, enabled=False)["state"]
        == "not_checked"
    )
    assert diagnostics.check_origin(lambda: 503)["state"] == "not_ready"
