import json
from pathlib import Path
from urllib.parse import urlsplit

import pytest

from arsvine_ops.web.media import publish_catalog


def test_catalog_reuses_identical_media_and_switches_only_when_every_source_exists(
    tmp_path: Path,
) -> None:
    public = tmp_path / "public"
    public.mkdir()
    clip = b"published media"
    (public / "app1.mp3").write_bytes(clip)
    (public / "app2.mp3").write_bytes(clip)
    source = tmp_path / "catalog.json"
    source.write_text(json.dumps({"urls": [{"asset": "app1.mp3"}, {"asset": "app2.mp3"}]}))
    origin = "https://cdn.example.com"
    assert publish_catalog(source, public, origin, "audio") == 1

    catalog = public / "shared" / "audio.json"
    previous = catalog.read_text()
    first, second = json.loads(previous)["urls"]
    assert first == second
    assert (public / urlsplit(first).path.removeprefix("/media/")).read_bytes() == clip

    source.write_text(json.dumps({"urls": [{"asset": "unpublished.mp3"}]}))
    with pytest.raises(FileNotFoundError):
        publish_catalog(source, public, origin, "audio")
    assert catalog.read_text() == previous
