"""Loading NeMo models from a folder unpacked once, instead of unpacking the archive on every start.

A ``.nemo`` model is a tar archive. ``from_pretrained`` unpacks it into a new temporary folder on
each load (470 MB for the diariser, 2.4 GB for Parakeet), and on Windows an antivirus scans the
unpacked files again every time, so the load takes minutes. Here each archive in Hugging Face's
cache is unpacked once into ``~/.reiner/voice/models/<repo>/`` (marked complete only when done),
and NeMo is pointed at that folder through its own ``SaveRestoreConnector.model_extracted_dir``.
A model not in the cache yet loads the usual way, which downloads it.

See:
    [Voice mode: the engine](../../docs/voice.md#the-engine)
"""

from __future__ import annotations

import os
import shutil
import tarfile
from pathlib import Path
from typing import Callable, Optional

from .progress import hf_hub_dir

DONE = ".unpacked"


def models_dir() -> Path:
    return Path(os.path.expanduser("~")) / ".reiner" / "voice" / "models"


def cached_nemo(repo: str, hub: Optional[Path] = None) -> Optional[Path]:
    """The ``.nemo`` archive of a repo in Hugging Face's cache (the newest snapshot), or None."""
    snapshots = (hub or hf_hub_dir()) / f"models--{repo.replace('/', '--')}" / "snapshots"
    try:
        found = sorted(snapshots.glob("*/*.nemo"), key=lambda p: p.stat().st_mtime, reverse=True)
    except OSError:
        return None
    return found[0] if found else None


def unpacked(archive: Path, repo: str, root: Optional[Path] = None) -> Path:
    """The archive unpacked into its own folder, once; a folder left half done is unpacked again.

    The folder is named after the repo and the snapshot, so a newer snapshot gets a fresh folder.
    """
    folder = (root or models_dir()) / f"{repo.replace('/', '--')}--{archive.parent.name[:12]}"
    if (folder / DONE).exists():
        return folder
    if folder.exists():
        shutil.rmtree(folder, ignore_errors=True)
    folder.mkdir(parents=True, exist_ok=True)
    with tarfile.open(archive, "r:*") as tar:
        tar.extractall(folder, filter="data")
    (folder / DONE).write_text(archive.name, encoding="utf-8")
    return folder


def load_nemo(model_class, repo: str, device: str, status: Callable[[str], None]):
    """Load a NeMo model by repo id, from its unpacked folder when the archive is cached."""
    archive = cached_nemo(repo)
    if archive is None:
        return model_class.from_pretrained(repo, map_location=device)
    folder = models_dir() / f"{repo.replace('/', '--')}--{archive.parent.name[:12]}"
    if not (folder / DONE).exists():
        status(f"Unpacking {repo} once, so later starts load it directly…")
    folder = unpacked(archive, repo)
    from nemo.core.connectors.save_restore_connector import SaveRestoreConnector

    connector = SaveRestoreConnector()
    connector.model_extracted_dir = str(folder)
    return model_class.restore_from(str(archive), map_location=device, save_restore_connector=connector)
