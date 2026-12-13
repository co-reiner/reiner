"""Warm up after installing: import the heavy packages once and download the models.

``python -m reiner_voice --prefetch --check`` prints what is missing (packages, models) as one JSON
line, quickly, so ``/voice install`` can skip what already works.

``python -m reiner_voice --prefetch`` runs at the end of ``/voice install``, where waiting is
expected and the installer shows each line. Importing PyTorch, NeMo and Kokoro once writes their
bytecode caches, and the models land in Hugging Face's cache, so the first ``/voice start`` only
loads them. Progress goes to stdout as plain lines.

See:
    [Voice mode: installing](../../docs/voice.md#installing)
"""

from __future__ import annotations

import argparse
import importlib.util
import json
import sys
import time

from .progress import Heartbeat, cached, clock

# The modules the engine needs, by the package that provides them (for the installer's messages).
PACKAGES = {
    "torch": "torch",
    "torchaudio": "torchaudio",
    "nemo": "nemo-toolkit",
    "silero_vad": "silero-vad",
    "kokoro": "kokoro",
    "misaki": "misaki",
    "en_core_web_sm": "en_core_web_sm",
    "sounddevice": "sounddevice",
    "numpy": "numpy",
}


def say(text: str) -> None:
    print(text, flush=True)


def prefetch(stt: str, diarizer: str, tts: str, voice: str) -> int:
    start = time.monotonic()
    with Heartbeat(say, interval=10.0) as beat:
        beat.step("Importing PyTorch…")
        import torch

        gpu = torch.cuda.is_available()
        say(f"PyTorch {torch.__version__}, {'CUDA GPU: ' + torch.cuda.get_device_name(0) if gpu else 'no CUDA GPU'}.")
        beat.step("Importing NeMo (the slowest step the first time)…")
        import nemo.collections.asr  # noqa: F401

        beat.step("Importing Kokoro…")
        import kokoro  # noqa: F401
        from huggingface_hub import snapshot_download

        for repo, patterns in (
            (diarizer, None),
            (stt, None),
            (tts, ["config.json", "*.pth", f"voices/{voice}.pt"]),
        ):
            beat.step(f"Downloading {repo}…")
            snapshot_download(repo_id=repo, allow_patterns=patterns)
        beat.step("Loading the voice activity detector…")
        from silero_vad import load_silero_vad

        load_silero_vad()
    say(f"Ready in {clock(time.monotonic() - start)}.")
    return 0


def check(stt: str, diarizer: str, tts: str, voice: str) -> dict:
    """What is missing, without importing anything heavy: packages (by name), echo cancellation, models."""

    def has(module: str) -> bool:
        try:
            return importlib.util.find_spec(module) is not None
        except (ImportError, ValueError):
            return False

    models = [
        repo
        for repo, glob in ((diarizer, "*.nemo"), (stt, "*.nemo"), (tts, "*.pth"), (tts, f"voices/{voice}.pt"))
        if not cached(repo, glob)
    ]
    return {
        "packages": [pkg for module, pkg in PACKAGES.items() if not has(module)],
        "aec": has("pywebrtc_audio"),
        "models": sorted(set(models)),
    }


def main(argv) -> int:
    parser = argparse.ArgumentParser(prog="reiner_voice --prefetch")
    parser.add_argument("--prefetch", action="store_true")
    parser.add_argument("--stt", default="nvidia/parakeet-tdt-0.6b-v2")
    parser.add_argument("--diarizer", default="nvidia/diar_streaming_sortformer_4spk-v2.1")
    parser.add_argument("--tts", default="hexgrad/Kokoro-82M")
    parser.add_argument("--voice", default="af_heart")
    parser.add_argument("--check", action="store_true", help="print what is missing as one JSON line")
    args = parser.parse_args(argv)
    if args.check:
        print(json.dumps(check(args.stt, args.diarizer, args.tts, args.voice)), flush=True)
        return 0
    try:
        return prefetch(args.stt, args.diarizer, args.tts, args.voice)
    except Exception as exc:  # report the cause on one line for the installer
        print(f"Prefetch failed: {type(exc).__name__}: {exc}", file=sys.stderr, flush=True)
        return 1
