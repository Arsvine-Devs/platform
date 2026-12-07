"""Publish shared CDN objects before atomically switching a public catalog."""

import hashlib
import json
from pathlib import Path
from tempfile import NamedTemporaryFile

from .registry import match


def publish_object(source: Path, directory: Path) -> str:
    """Store immutable bytes under their digest, independently of the input's lifetime."""
    with (
        source.open("rb") as incoming,
        NamedTemporaryFile(dir=directory, prefix=".asset-", delete=False) as temporary,
    ):
        pending = Path(temporary.name)
        digest = hashlib.sha256()
        try:
            while block := incoming.read(1024 * 1024):
                digest.update(block)
                temporary.write(block)
            if not temporary.tell():
                raise ValueError(f"Empty CDN source: {source.name}")
            name = f"object.{digest.hexdigest()}{source.suffix.lower()}"
            temporary.close()
            target = directory / name
            if not target.exists():
                pending.chmod(0o644)
                pending.replace(target)
            return name
        finally:
            temporary.close()
            pending.unlink(missing_ok=True)


def publish_catalog(spec: Path, public_root: Path, origin: str, name: str) -> int:
    # Catalogs are static JSON. Any object containing only an "asset" key is
    # replaced with the canonical, immutable CDN URL for that public file.
    name = match(name, r"[a-z][a-z0-9-]{0,63}", "catalog name")
    root = public_root.resolve(strict=True)
    catalog = json.loads(spec.read_text(encoding="utf-8"))
    if not isinstance(catalog, dict):
        raise ValueError("A media catalog must be a JSON object")
    shared = root / "shared"
    objects = shared / "objects"
    for path in (shared, objects):
        path.mkdir(mode=0o755, exist_ok=True)
        if not path.is_dir() or path.is_symlink():
            raise ValueError(f"Invalid shared CDN directory: {path}")
    published: dict[Path, str] = {}

    def resolve(value):
        if isinstance(value, list):
            return [resolve(item) for item in value]
        if not isinstance(value, dict):
            return value
        if value.keys() != {"asset"}:
            return {key: resolve(item) for key, item in value.items()}
        key = match(value["asset"], r"(?:[\w-][\w.-]*/)*[\w-][\w.-]*", "public asset path")
        source = (root / key).resolve(strict=True)
        if not source.is_relative_to(root) or not source.is_file():
            raise ValueError(f"Invalid public CDN source: {key}")
        match(source.suffix.lower(), r"\.[a-z0-9]{1,8}", "public asset extension")
        if source not in published:
            published[source] = publish_object(source, objects)
        return f"{origin}/media/shared/objects/{published[source]}"

    content = json.dumps(resolve(catalog), ensure_ascii=False, separators=(",", ":")) + "\n"
    with NamedTemporaryFile(dir=shared, prefix=".catalog-", delete=False) as temporary:
        pending = Path(temporary.name)
        try:
            temporary.write(content.encode())
            temporary.close()
            pending.chmod(0o644)
            pending.replace(shared / f"{name}.json")
        finally:
            temporary.close()
            pending.unlink(missing_ok=True)
    return len(set(published.values()))
