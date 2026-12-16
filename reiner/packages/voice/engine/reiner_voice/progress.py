"""Progress while the engine loads: a heartbeat with the elapsed time and how much is downloading.

The first start imports PyTorch and NeMo (thousands of files, slow on a cold disk or under an
antivirus scan) and may download models; without a sign of life it looks hung. The heartbeat
repeats the current step every few seconds with the time so far, and the size of model files
Hugging Face is still downloading.

See:
    [Voice mode: installing](../../docs/voice.md#installing)
"""

from __future__ import annotations

import os
import threading
import time
from pathlib import Path
from typing import Callable, Optional


def hf_hub_dir() -> Path:
    """Hugging Face's model cache, where downloads land (``HF_HUB_CACHE`` or ``HF_HOME`` move it)."""
    if os.environ.get("HF_HUB_CACHE"):
        return Path(os.environ["HF_HUB_CACHE"])
    home = os.environ.get("HF_HOME") or os.path.join(os.path.expanduser("~"), ".cache", "huggingface")
    return Path(home) / "hub"


def cached(repo: str, file_glob: str = "*", hub: Optional[Path] = None) -> bool:
    """True when a snapshot of the repo in the cache has a file matching ``file_glob``."""
    folder = (hub or hf_hub_dir()) / f"models--{repo.replace('/', '--')}" / "snapshots"
    try:
        return any(folder.glob(f"*/{file_glob}"))
    except OSError:
        return False


def go_offline_if_cached(repos: "list[tuple[str, str]]") -> bool:
    """Skip Hugging Face's online checks when every model (and voice) is already in the cache.

    Each load otherwise asks the Hub whether a newer copy exists, which costs seconds per model
    and fails without a network. Must run before ``huggingface_hub`` is imported.
    """
    if os.environ.get("HF_HUB_OFFLINE") is not None:
        return os.environ["HF_HUB_OFFLINE"] == "1"
    if all(cached(repo, pattern) for repo, pattern in repos):
        os.environ["HF_HUB_OFFLINE"] = "1"
        return True
    return False


def downloading_bytes(hub: Optional[Path] = None) -> int:
    """Bytes in partly downloaded files (``*.incomplete``) in the cache."""
    total = 0
    try:
        for f in (hub or hf_hub_dir()).glob("*/blobs/*.incomplete"):
            try:
                total += f.stat().st_size
            except OSError:
                pass
    except OSError:
        pass
    return total


def clock(seconds: float) -> str:
    s = int(seconds)
    return f"{s // 60}:{s % 60:02d}"


def size(n: int) -> str:
    return f"{n / 1e9:.1f} GB" if n >= 1e9 else f"{n / 1e6:.0f} MB"


class Heartbeat:
    """Repeats the current step with the elapsed time every ``interval`` seconds until stopped."""

    def __init__(self, status: Callable[[str], None], interval: float = 10.0):
        self._status = status
        self._interval = interval
        self._step = "Loading"
        self._start = time.monotonic()
        self._stop = threading.Event()
        self._thread = threading.Thread(target=self._run, name="heartbeat", daemon=True)

    def step(self, text: str) -> None:
        """Say what is happening now (also passed on at once)."""
        self._step = text.rstrip("….")
        self._status(text)

    def _run(self) -> None:
        while not self._stop.wait(self._interval):
            extra = downloading_bytes()
            got = f", {size(extra)} downloaded so far" if extra else ""
            self._status(f"{self._step}… ({clock(time.monotonic() - self._start)}{got})")

    def __enter__(self) -> "Heartbeat":
        self._thread.start()
        return self

    def __exit__(self, *exc) -> None:
        self._stop.set()
