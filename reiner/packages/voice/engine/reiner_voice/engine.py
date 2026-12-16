"""The engine: handles protocol messages and wires mic, STT, TTS and the echo guards together.

Real mode loads the models and opens the audio devices on `start`. Fake mode (`--fake`)
needs neither: `ready` comes back at once, `inject` messages become segments, and
speech is simulated at about 50 ms per word with the same queue and bookkeeping.
See ../../docs/voice.md#the-engine and ../../docs/voice.md#echo-and-interrupting.

See:
    [Voice mode: the engine](../../docs/voice.md#the-engine)
"""

from __future__ import annotations

import sys
import threading
import time
from typing import Any, Dict, Optional

from .config import ConfigError, EngineConfig, cuda_available, parse_config, resolve_device
from .echo import (
    FarEndBuffer,
    HalfDuplexGate,
    SelfEchoFilter,
    normalise_words,
    try_create_aec,
    try_create_noise_filter,
)
from .protocol import EventWriter
from .stt import Segment
from .tts import FakeRenderer, SpeechQueue


def log(text: str) -> None:
    print(f"[engine] {text}", file=sys.stderr, flush=True)


class Engine:
    def __init__(self, events: EventWriter, fake: bool = False):
        self.events = events
        self.fake = fake
        self.cfg: Optional[EngineConfig] = None
        self.loading = False
        self.started = False
        self.paused = False
        self.gate = HalfDuplexGate(hold=0.3)
        self.echo = SelfEchoFilter()
        self.tts: Optional[SpeechQueue] = None
        self._t0 = time.monotonic()
        self._segment_lock = threading.Lock()
        self._stt = None
        self._mic = None
        self._player = None
        self._aec = None
        self._noise = None
        self._pump: Optional[threading.Thread] = None
        self._running = True

    # Dispatch

    def handle(self, msg: Dict[str, Any]) -> bool:
        """Handle one validated message; False means shut down."""
        kind = msg["type"]
        if kind == "shutdown":
            return False
        if kind == "devices":
            self._devices()
            return True
        if kind == "start":
            if self.started or self.loading:
                self.events.error("The engine has already started.", fatal=False)
                return True
            return self._start(msg.get("config") or {})
        if not self.started:
            self.events.error(f"'{kind}' before 'start' was ignored.", fatal=False)
            return True
        if kind == "speak":
            self.tts.speak(msg["id"], msg["text"])
        elif kind == "stop":
            self.tts.stop("key")
        elif kind == "pause":
            self.paused = True
        elif kind == "resume":
            self.paused = False
        elif kind == "inject":
            if not self.fake:
                self.events.error("'inject' only works in fake mode.", fatal=False)
            else:
                self._inject(msg)
        return True

    def _devices(self) -> None:
        from .audio import list_devices

        inputs, outputs = list_devices()
        self.events.devices(inputs, outputs)

    # Segments (from the STT thread, or from `inject` in fake mode)

    def on_segment(self, segment: Segment) -> None:
        with self._segment_lock:
            text = segment.text.strip()
            if self.paused or not text:
                return
            if len(normalise_words(text)) < self.cfg.noise.minWords:
                log(f"dropped short segment: {text!r}")
                return
            if self.echo.is_echo(text):
                log(f"dropped own voice: {text!r}")
                return
            if self.tts is not None and self.tts.busy and self.cfg.bargeIn:
                if len(normalise_words(text)) >= self.cfg.bargeInWords:
                    self.tts.stop("voice")
            self.events.segment(segment.speaker, text, segment.start, segment.end)

    def _inject(self, msg: Dict[str, Any]) -> None:
        now = time.monotonic() - self._t0
        words = max(1, len(normalise_words(msg["text"])))
        start = msg.get("start")
        end = msg.get("end")
        if not isinstance(end, (int, float)) or isinstance(end, bool):
            end = now
        if not isinstance(start, (int, float)) or isinstance(start, bool):
            start = max(0.0, end - 0.3 * words)
        self.on_segment(Segment(msg.get("speaker", "S1"), msg["text"], float(start), float(end)))

    # Start

    def _speech_started(self, text: str) -> None:
        self.gate.speaking_started()
        self.echo.begin(text)

    def _speech_ended(self) -> None:
        self.gate.speaking_stopped()
        self.echo.end()

    def _start(self, raw: Dict[str, Any]) -> bool:
        try:
            self.cfg = parse_config(raw)
        except ConfigError as exc:
            self.events.error(f"Bad config: {exc}", fatal=True)
            return False
        self._t0 = time.monotonic()
        if self.fake:
            self.tts = SpeechQueue(FakeRenderer(), self.events, self._speech_started, self._speech_ended)
            self.started = True
            self.events.ready(
                self.cfg.stt.model, self.cfg.tts.model, self.cfg.tts.voice, {"stt": "cpu", "tts": "cpu"}, False, False
            )
            return True
        self.loading = True
        try:
            self._start_real()
        except Exception as exc:
            log(f"start failed: {type(exc).__name__}: {exc}")
            self.events.error(f"Could not start the voice engine: {exc}", fatal=True)
            self.shutdown()
            return False
        finally:
            self.loading = False
        self.started = True
        return True

    def _with_cpu_fallback(self, what: str, pref: str, build):
        """Build a component on the preferred device, falling back to the CPU if the GPU fails."""
        has_cuda = cuda_available()
        device = resolve_device(pref, has_cuda)
        if pref == "gpu" and not has_cuda:
            self.events.status(f"No CUDA GPU found; running {what} on the CPU.")
        try:
            return build(device), device
        except Exception as exc:
            if device != "cuda":
                raise
            log(f"{what} on the GPU failed: {exc}")
            self.events.status(f"Could not run {what} on the GPU ({exc}); using the CPU.")
            try:
                import torch

                torch.cuda.empty_cache()
            except Exception:
                pass
            return build("cpu"), "cpu"

    def _start_real(self) -> None:
        from .progress import Heartbeat

        # Repeats the current step with the time so far, so a slow first start never looks hung.
        with Heartbeat(self.events.status, interval=10.0) as beat:
            self._start_steps(beat.step)

    def _start_steps(self, status) -> None:
        from .progress import go_offline_if_cached

        cfg = self.cfg
        # Before NeMo and Hugging Face are imported: they read the setting once.
        go_offline_if_cached(
            [(cfg.stt.diarizer, "*.nemo"), (cfg.stt.asr_model, "*.nemo"), (cfg.tts.model, f"voices/{cfg.tts.voice}.pt")]
        )
        from .audio import MicCapture, Player
        from .stt import create_backend
        from .tts import KokoroRenderer

        cfg = self.cfg
        status("Loading PyTorch and NeMo…")
        self._stt, stt_device = self._with_cpu_fallback(
            "speech-to-text", cfg.stt.device, lambda d: create_backend(cfg, d, status)
        )
        far_end = FarEndBuffer()
        self._player = Player(cfg.output, far_end=far_end)
        status("Loading the text-to-speech model…")
        renderer, tts_device = self._with_cpu_fallback(
            "text-to-speech", cfg.tts.device, lambda d: KokoroRenderer(cfg.tts, d, self._player)
        )
        self._aec = try_create_aec(far_end)
        self._noise = try_create_noise_filter(cfg.noise.suppression, cfg.noise.gateDb)
        if cfg.noise.suppression is not None and not (self._noise and self._noise.suppressing):
            status("Noise suppression is not available (pywebrtc-audio missing); listening without it.")
        if self._aec is None:
            log("echo cancellation unavailable (pywebrtc-audio not installed); half-duplex only")
        self.tts = SpeechQueue(renderer, self.events, self._speech_started, self._speech_ended)
        status("Opening the microphone…")
        self._mic = MicCapture(cfg.input)
        self._stt.on_error = self.events.error
        self._stt.start(self.on_segment)
        self._mic.start()
        self._pump = threading.Thread(target=self._pump_audio, name="mic-pump", daemon=True)
        self._pump.start()
        self.events.ready(
            self._stt.name,
            cfg.tts.model,
            cfg.tts.voice,
            {"stt": stt_device, "tts": tts_device},
            self._aec is not None,
            bool(self._stt.boost),
        )

    def _pump_audio(self) -> None:
        import queue

        import numpy as np

        while self._running:
            try:
                block = self._mic.blocks.get(timeout=0.2)
            except queue.Empty:
                continue
            if self._aec is not None:
                block = self._aec.process(block)
                if len(block) == 0:
                    continue
            if self.paused:
                # Paused: the models stay loaded, but nothing is heard.
                continue
            self._meter(block)
            if self._noise is not None:
                block = self._noise.process(block)
                if len(block) == 0:
                    continue
            if not self.cfg.bargeIn and not self.gate.is_open():
                # Half-duplex: keep the timeline, drop the sound.
                block = np.zeros_like(block)
            self._stt.feed(block)

    METER_SECONDS = 0.25

    def _meter(self, block) -> None:
        """Send the loudest level heard over the last quarter second, so Reiner can show it hears."""
        from .echo import gate_level_db

        self._meter_peak = max(getattr(self, "_meter_peak", -120.0), gate_level_db(block))
        now = time.monotonic()
        if now - getattr(self, "_meter_at", 0.0) >= self.METER_SECONDS:
            self.events.level(self._meter_peak)
            self._meter_peak = -120.0
            self._meter_at = now

    # Stop

    def shutdown(self) -> None:
        self._running = False
        for part in (self.tts, self._mic, self._stt, self._player):
            if part is None:
                continue
            try:
                part.close()
            except Exception as exc:
                log(f"close failed: {exc}")
