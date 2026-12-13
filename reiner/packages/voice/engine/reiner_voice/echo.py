"""Keeping the engine from hearing itself: half-duplex gate, self-text matching, optional AEC.

Three layers, see ../../docs/voice.md#echo-and-interrupting:

1. HalfDuplexGate: the mic is ignored while TTS plays and for 300 ms after, unless
   barge-in is on.
2. SelfEchoFilter: a final segment whose words closely match what the engine is saying
   (or said a moment ago) is its own voice coming back, so it is dropped.
3. Aec: WebRTC AEC3 from the optional `pywebrtc-audio` package, used when it imports;
   it subtracts the speaker signal from the mic signal.

See:
    [Voice mode: echo and interrupting](../../docs/voice.md#echo-and-interrupting)
"""

from __future__ import annotations

import difflib
import re
import threading
import time
from collections import deque
from typing import Callable, Deque, List, Optional, Tuple

Clock = Callable[[], float]

_WORD = re.compile(r"[a-z0-9']+")


def normalise_words(text: str) -> List[str]:
    """Lower-case words without punctuation, for loose text comparison."""
    return _WORD.findall(text.lower().replace("’", "'"))


def echo_score(heard: str, spoken: str) -> float:
    """Share of the heard words that appear, in order, in the spoken text (0..1)."""
    heard_words = normalise_words(heard)
    spoken_words = normalise_words(spoken)
    if not heard_words or not spoken_words:
        return 0.0
    matcher = difflib.SequenceMatcher(a=heard_words, b=spoken_words, autojunk=False)
    matched = sum(block.size for block in matcher.get_matching_blocks())
    return matched / len(heard_words)


class HalfDuplexGate:
    """Closed while the engine speaks and for `hold` seconds after it stops."""

    def __init__(self, hold: float = 0.3, clock: Clock = time.monotonic):
        self.hold = hold
        self._clock = clock
        self._lock = threading.Lock()
        self._speaking = 0
        self._stopped_at = float("-inf")

    def speaking_started(self) -> None:
        with self._lock:
            self._speaking += 1

    def speaking_stopped(self) -> None:
        with self._lock:
            self._speaking = max(0, self._speaking - 1)
            if self._speaking == 0:
                self._stopped_at = self._clock()

    @property
    def speaking(self) -> bool:
        with self._lock:
            return self._speaking > 0

    def is_open(self, now: Optional[float] = None) -> bool:
        """True when mic input should be used."""
        if now is None:
            now = self._clock()
        with self._lock:
            if self._speaking > 0:
                return False
            return now >= self._stopped_at + self.hold


class SelfEchoFilter:
    """Remembers what the engine is saying and recently said, to drop it when heard back."""

    def __init__(self, threshold: float = 0.6, memory: float = 5.0, clock: Clock = time.monotonic):
        self.threshold = threshold
        self.memory = memory
        self._clock = clock
        self._lock = threading.Lock()
        self._current: Optional[str] = None
        self._recent: Deque[Tuple[float, str]] = deque()

    def begin(self, text: str) -> None:
        with self._lock:
            self._current = text

    def end(self) -> None:
        with self._lock:
            if self._current:
                self._recent.append((self._clock(), self._current))
            self._current = None

    def _texts(self) -> List[str]:
        now = self._clock()
        while self._recent and now - self._recent[0][0] > self.memory:
            self._recent.popleft()
        texts = [t for _, t in self._recent]
        if self._current:
            texts.append(self._current)
        return texts

    def is_echo(self, heard: str) -> bool:
        """True when `heard` is most likely the engine's own voice.

        Short phrases (under three words) such as "yes" are only dropped while the
        engine is speaking and every word matches, so a person answering right after
        the engine is not mistaken for it.
        """
        words = normalise_words(heard)
        if not words:
            return False
        with self._lock:
            if len(words) < 3:
                return bool(self._current) and echo_score(heard, self._current) >= 1.0
            texts = self._texts()
        return any(echo_score(heard, t) >= self.threshold for t in texts)


class FarEndBuffer:
    """What the speaker played, at 16 kHz, for the AEC's far-end input."""

    def __init__(self, max_seconds: float = 2.0, rate: int = 16000):
        self._max = int(max_seconds * rate)
        self._lock = threading.Lock()
        self._chunks: Deque = deque()
        self._size = 0

    def push(self, samples) -> None:
        with self._lock:
            self._chunks.append(samples)
            self._size += len(samples)
            while self._size > self._max and self._chunks:
                self._size -= len(self._chunks.popleft())

    def pop(self, n: int):
        """Take n samples (float32), padding with silence when the speaker is idle."""
        import numpy as np

        out = np.zeros(n, dtype=np.float32)
        filled = 0
        with self._lock:
            while filled < n and self._chunks:
                chunk = self._chunks[0]
                take = min(n - filled, len(chunk))
                out[filled : filled + take] = chunk[:take]
                filled += take
                if take == len(chunk):
                    self._chunks.popleft()
                else:
                    self._chunks[0] = chunk[take:]
                self._size -= take
        return out

    def clear(self) -> None:
        with self._lock:
            self._chunks.clear()
            self._size = 0


class Aec:
    """WebRTC AEC3 on 10 ms frames at 16 kHz, when `pywebrtc-audio` is installed."""

    FRAME = 160

    def __init__(self, far_end: FarEndBuffer, stream_delay_ms: int = 0):
        from pywebrtc_audio import EchoCanceller  # optional dependency

        import numpy as np

        self._np = np
        self._aec = EchoCanceller(sample_rate=16000, num_channels=1, stream_delay_ms=stream_delay_ms)
        self._far = far_end
        self._carry = np.zeros(0, dtype=np.float32)

    def process(self, near):
        """Cancel echo in a block of mic samples; returns whole 10 ms frames processed so far."""
        np = self._np
        data = np.concatenate([self._carry, near.astype(np.float32, copy=False)])
        whole = (len(data) // self.FRAME) * self.FRAME
        self._carry = data[whole:]
        if whole == 0:
            return data[:0]
        out = np.empty(whole, dtype=np.float32)
        for i in range(0, whole, self.FRAME):
            frame = data[i : i + self.FRAME]
            far = self._far.pop(self.FRAME)
            out[i : i + self.FRAME] = self._aec.process(frame, far)
        return out


class NoiseFilter:
    """WebRTC noise suppression on 10 ms frames, and a noise gate, before speech-to-text."""

    FRAME = 160

    def __init__(self, level: Optional[int], gate_db: Optional[float]):
        import numpy as np

        self._np = np
        self._ns = None
        if level is not None:
            from pywebrtc_audio import NoiseSuppressor  # optional dependency

            self._ns = NoiseSuppressor(sample_rate=16000, num_channels=1, level=level)
        self._gate = None if gate_db is None else 10 ** (gate_db / 20)
        self._carry = np.zeros(0, dtype=np.float32)

    @property
    def suppressing(self) -> bool:
        return self._ns is not None

    def process(self, block):
        """Filter a block of mic samples; returns the whole 10 ms frames filtered so far."""
        np = self._np
        data = np.concatenate([self._carry, block.astype(np.float32, copy=False)])
        whole = (len(data) // self.FRAME) * self.FRAME
        self._carry = data[whole:]
        out = data[:whole].copy()
        for i in range(0, whole, self.FRAME):
            frame = out[i : i + self.FRAME]
            if self._gate is not None and float(np.sqrt(np.mean(frame * frame))) < self._gate:
                out[i : i + self.FRAME] = 0.0
                continue
            if self._ns is not None:
                out[i : i + self.FRAME] = self._ns.process(frame)
        return out


def gate_level_db(samples) -> float:
    """The level of a block in dBFS (for choosing a gate), -120 for silence."""
    import math

    import numpy as np

    rms = float(np.sqrt(np.mean(np.square(samples.astype(np.float32))))) if len(samples) else 0.0
    return 20 * math.log10(rms) if rms > 1e-6 else -120.0


def try_create_noise_filter(level: Optional[int], gate_db: Optional[float]) -> Optional["NoiseFilter"]:
    """A NoiseFilter, a gate-only one when suppression is unavailable, or None when neither is wanted."""
    if level is None and gate_db is None:
        return None
    try:
        return NoiseFilter(level, gate_db)
    except Exception:
        return NoiseFilter(None, gate_db) if gate_db is not None else None


def try_create_aec(far_end: FarEndBuffer) -> Optional[Aec]:
    """An Aec, or None when the optional package is missing or fails to start."""
    try:
        return Aec(far_end)
    except Exception:
        return None
