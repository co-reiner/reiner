"""Audio input and output through `sounddevice` (PortAudio): device listing, mic capture, playback.

Capture delivers 16 kHz mono float32 blocks to a queue (resampling when the device
cannot open at 16 kHz). Playback writes in 50 ms blocks so it can stop within a block
when interrupted, and copies what it plays (at 16 kHz) into the AEC far-end buffer.
See ../../docs/voice.md#the-engine and ../../docs/voice.md#echo-and-interrupting.

See:
    [Voice mode: the engine](../../docs/voice.md#the-engine)
"""

from __future__ import annotations

import queue
import sys
import threading
from typing import Any, Dict, List, Optional, Tuple, Union

RATE = 16000
DeviceRef = Optional[Union[int, str]]


def resample(samples, src_rate: int, dst_rate: int):
    """Linear resampling; good enough for speech recognition and the AEC reference."""
    import numpy as np

    if src_rate == dst_rate or len(samples) == 0:
        return samples.astype(np.float32, copy=False)
    n_out = int(round(len(samples) * dst_rate / src_rate))
    x_old = np.arange(len(samples), dtype=np.float64)
    x_new = np.linspace(0, len(samples) - 1, n_out)
    return np.interp(x_new, x_old, samples).astype(np.float32)


def list_devices() -> Tuple[List[Dict[str, Any]], List[Dict[str, Any]]]:
    """Input and output devices of the default host API, flagged with the defaults.

    Returns two empty lists when sounddevice or PortAudio is unavailable.
    """
    try:
        import sounddevice as sd
    except Exception:
        return [], []
    try:
        devices = sd.query_devices()
        default_in, default_out = sd.default.device
        hostapi = sd.default.hostapi
    except Exception:
        return [], []
    inputs: List[Dict[str, Any]] = []
    outputs: List[Dict[str, Any]] = []
    for index, dev in enumerate(devices):
        if hostapi is not None and hostapi >= 0 and dev.get("hostapi") != hostapi:
            continue
        if dev.get("max_input_channels", 0) > 0:
            inputs.append({"index": index, "name": dev["name"], "default": index == default_in})
        if dev.get("max_output_channels", 0) > 0:
            outputs.append({"index": index, "name": dev["name"], "default": index == default_out})
    return inputs, outputs


def resolve_device(ref: DeviceRef, kind: str) -> Optional[int]:
    """Device index for a configured name or index (None = the system default)."""
    if ref is None:
        return None
    import sounddevice as sd

    devices = sd.query_devices()
    channels = "max_input_channels" if kind == "input" else "max_output_channels"
    if isinstance(ref, int):
        if 0 <= ref < len(devices) and devices[ref].get(channels, 0) > 0:
            return ref
        raise ValueError(f"No {kind} device with index {ref}")
    wanted = ref.lower()
    candidates = [i for i, d in enumerate(devices) if d.get(channels, 0) > 0]
    for i in candidates:
        if devices[i]["name"].lower() == wanted:
            return i
    for i in candidates:
        if wanted in devices[i]["name"].lower():
            return i
    raise ValueError(f"No {kind} device named {ref!r}")


class MicCapture:
    """Opens the mic and puts 16 kHz mono float32 blocks on `self.blocks`."""

    def __init__(self, device: DeviceRef = None, block_seconds: float = 0.03):
        self.blocks: "queue.Queue" = queue.Queue(maxsize=2000)
        self._device = resolve_device(device, "input")
        self._block_seconds = block_seconds
        self._stream = None
        self._rate = RATE
        self.dropped = 0

    def _callback(self, indata, frames, time_info, status) -> None:  # PortAudio thread
        if status:
            print(f"[audio] input status: {status}", file=sys.stderr, flush=True)
        mono = indata[:, 0].copy()
        if self._rate != RATE:
            mono = resample(mono, self._rate, RATE)
        try:
            self.blocks.put_nowait(mono)
        except queue.Full:
            self.dropped += 1

    def start(self) -> None:
        import sounddevice as sd

        try:
            self._open(sd, RATE)
        except Exception:
            info = sd.query_devices(self._device, "input")
            native = int(info["default_samplerate"])
            print(f"[audio] mic cannot open at 16 kHz, using {native} Hz and resampling", file=sys.stderr, flush=True)
            self._open(sd, native)

    def _open(self, sd, rate: int) -> None:
        self._rate = rate
        self._stream = sd.InputStream(
            samplerate=rate,
            channels=1,
            dtype="float32",
            blocksize=int(rate * self._block_seconds),
            device=self._device,
            callback=self._callback,
        )
        self._stream.start()

    def close(self) -> None:
        if self._stream is not None:
            try:
                self._stream.stop()
                self._stream.close()
            except Exception:
                pass
            self._stream = None


class Player:
    """Plays float32 mono clips on one long-lived output stream, interruptibly."""

    BLOCK_SECONDS = 0.05

    def __init__(self, device: DeviceRef = None, rate: int = 24000, far_end=None):
        self._device = resolve_device(device, "output")
        self._rate = rate
        self._far_end = far_end
        self._stream = None
        self._lock = threading.Lock()

    def _ensure_stream(self):
        import sounddevice as sd

        if self._stream is None:
            self._stream = sd.OutputStream(samplerate=self._rate, channels=1, dtype="float32", device=self._device)
            self._stream.start()
        return self._stream

    def play(self, audio, rate: int, cancel: threading.Event) -> Tuple[float, bool]:
        """Play `audio`; returns (seconds played, completed). Stops early when `cancel` is set."""
        import numpy as np

        if rate != self._rate:
            audio = resample(audio, rate, self._rate)
        block = int(self._rate * self.BLOCK_SECONDS)
        written = 0
        with self._lock:
            stream = self._ensure_stream()
            for start in range(0, len(audio), block):
                if cancel.is_set():
                    break
                chunk = np.ascontiguousarray(audio[start : start + block], dtype=np.float32)
                if self._far_end is not None:
                    self._far_end.push(resample(chunk, self._rate, RATE))
                stream.write(chunk.reshape(-1, 1))
                written += len(chunk)
            completed = written >= len(audio)
            latency = float(getattr(stream, "latency", 0.0) or 0.0)
            if not completed:
                # Drop what is still buffered so the voice stops now, then reopen lazily.
                try:
                    stream.abort()
                    stream.close()
                except Exception:
                    pass
                self._stream = None
                if self._far_end is not None:
                    self._far_end.clear()
        played = written / self._rate
        if not completed:
            played = max(0.0, played - latency)
        return played, completed

    def close(self) -> None:
        with self._lock:
            if self._stream is not None:
                try:
                    self._stream.stop()
                    self._stream.close()
                except Exception:
                    pass
                self._stream = None
