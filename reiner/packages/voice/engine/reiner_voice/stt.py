"""Speech-to-text with speaker labels: the backend interface and the live NeMo backend.

The live backend runs NVIDIA's streaming Sortformer diariser chunk by chunk on the mic
signal (keeping its speaker cache across chunks, so speaker indices stay stable) and an
English Parakeet TDT model on utterances cut by Silero VAD. Each recognised word takes
the dominant Sortformer speaker over its time span; runs of words by one speaker become
one final segment. Speakers are relabelled S1..Sn in order of first appearance.

Why not the multitalker streaming model directly: NVIDIA's inference path for
`multitalker-parakeet-streaming-0.6b-v1` (`SpeakerTaggedASR` with
`CacheAwareStreamingAudioBuffer`) is written around a file or manifest and NeMo `main`
internals; this backend uses only stable public calls (`process_signal`,
`forward_streaming_step`, `transcribe`). See ../../docs/voice.md#the-engine.

See:
    [Voice mode: the engine](../../docs/voice.md#the-engine)
"""

from __future__ import annotations

import math
import queue
import sys
import threading
from dataclasses import dataclass, field
from typing import Callable, Dict, List, Optional, Sequence

from .models import load_nemo

SAMPLE_RATE = 16000
DIAR_FRAME_SECONDS = 0.08  # Sortformer output frame
FEATURE_HOP = 160  # 10 ms feature frames


@dataclass
class Word:
    text: str
    start: float
    end: float
    speaker: Optional[int] = None


@dataclass
class Segment:
    speaker: str
    text: str
    start: float
    end: float


SegmentSink = Callable[[Segment], None]


class SpeakerLabeller:
    """Maps backend speaker indices to S1..Sn in order of first appearance."""

    def __init__(self, max_speakers: int = 4):
        self.max_speakers = max_speakers
        self._labels: Dict[int, str] = {}

    def label(self, raw: int) -> str:
        if raw not in self._labels:
            if len(self._labels) >= self.max_speakers:
                # More voices than configured: fold into the last label.
                return f"S{self.max_speakers}"
            self._labels[raw] = f"S{len(self._labels) + 1}"
        return self._labels[raw]


def dominant_speaker(
    probs: Sequence[Sequence[float]], first_frame: int, start: float, end: float, frame_seconds: float = DIAR_FRAME_SECONDS
) -> Optional[int]:
    """Speaker with the highest summed activity over [start, end) seconds.

    `probs[i]` holds the speaker probabilities of diariser frame `first_frame + i`.
    Returns None when no frames cover the span.
    """
    lo = max(int(math.floor(start / frame_seconds)) - first_frame, 0)
    hi = min(int(math.ceil(end / frame_seconds)) - first_frame, len(probs))
    if hi <= lo:
        # A very short word: use the nearest frame.
        idx = min(max(int(round(start / frame_seconds)) - first_frame, 0), len(probs) - 1)
        if idx < 0 or not probs:
            return None
        lo, hi = idx, idx + 1
    totals: List[float] = []
    for row in probs[lo:hi]:
        for spk, p in enumerate(row):
            if spk >= len(totals):
                totals.append(0.0)
            totals[spk] += float(p)
    if not totals:
        return None
    return max(range(len(totals)), key=lambda s: totals[s])


def group_words(words: Sequence[Word], gap: float = 1.5) -> List[List[Word]]:
    """Consecutive words by one speaker, split also at long pauses."""
    groups: List[List[Word]] = []
    for word in words:
        if groups and groups[-1][-1].speaker == word.speaker and word.start - groups[-1][-1].end <= gap:
            groups[-1].append(word)
        else:
            groups.append([word])
    return groups


def smooth_speakers(words: List[Word]) -> None:
    """A single word whose speaker differs from both neighbours, who agree, joins them."""
    for i in range(1, len(words) - 1):
        prev, cur, nxt = words[i - 1].speaker, words[i].speaker, words[i + 1].speaker
        if prev == nxt and cur != prev:
            words[i].speaker = prev


def words_to_segments(words: List[Word], labeller: SpeakerLabeller) -> List[Segment]:
    smooth_speakers(words)
    segments = []
    for group in group_words(words):
        text = " ".join(w.text for w in group).strip()
        if not text:
            continue
        raw = group[0].speaker if group[0].speaker is not None else 0
        segments.append(Segment(labeller.label(raw), text, group[0].start, group[-1].end))
    return segments


def _patch_windows_signals() -> None:
    """Some NeMo versions reference signal.SIGKILL at import, which Windows lacks."""
    import signal

    if not hasattr(signal, "SIGKILL"):
        signal.SIGKILL = signal.SIGTERM  # type: ignore[attr-defined]


class SttBackend:
    """Interface: feed 16 kHz mono float32 audio, receive final segments through `sink`."""

    name = "none"
    boost = False

    def start(self, sink: SegmentSink) -> None:  # pragma: no cover - interface
        raise NotImplementedError

    def feed(self, samples) -> None:  # pragma: no cover - interface
        raise NotImplementedError

    def close(self) -> None:  # pragma: no cover - interface
        pass


@dataclass
class _Pending:
    start: float
    end: float
    words: List[Word] = field(default_factory=list)


class SortformerParakeetBackend(SttBackend):
    """Streaming Sortformer for who, Parakeet TDT on VAD-cut utterances for what."""

    # Sortformer "low latency" streaming setting from its model card (80 ms frames):
    # 1.04 s algorithmic latency.
    CHUNK_LEN = 6
    RIGHT_CONTEXT = 7
    LEFT_CONTEXT = 1
    FIFO_LEN = 188
    UPDATE_PERIOD = 144
    SPKCACHE_LEN = 188

    MAX_UTTERANCE = 15.0
    VAD_BLOCK = 512  # Silero VAD at 16 kHz takes 512-sample blocks
    HISTORY_SECONDS = 40.0

    def __init__(self, cfg, device: str, status: Callable[[str], None]):
        import numpy as np
        import torch

        self._np = np
        self._torch = torch
        self._cfg = cfg
        self.device = device
        self._labeller = SpeakerLabeller(cfg.maxSpeakers)
        self._status = status
        self.name = cfg.stt.asr_model
        status("Loading the speaker diarisation model…")
        self._diar = self._load_diarizer(cfg.stt.diarizer)
        status("Loading the speech-to-text model…")
        self._asr = self._load_asr(cfg.stt.asr_model)
        self.boost = self._apply_boost(cfg.boost) if cfg.boost else False
        status("Loading the voice activity detector…")
        from silero_vad import VADIterator, load_silero_vad

        self._vad_model = load_silero_vad()
        self._vad = VADIterator(
            self._vad_model, threshold=cfg.noise.vadThreshold, sampling_rate=SAMPLE_RATE, min_silence_duration_ms=500, speech_pad_ms=150
        )
        self._queue: "queue.Queue" = queue.Queue()
        self._thread: Optional[threading.Thread] = None
        self._sink: Optional[SegmentSink] = None
        self._history = np.zeros(0, dtype=np.float32)
        self._history_base = 0  # absolute sample index of history[0]
        self._total = 0  # samples received
        self._vad_carry = np.zeros(0, dtype=np.float32)
        self._utt_start: Optional[int] = None
        self._pending: List[_Pending] = []
        self._diar_state = None
        self._diar_next = 0  # absolute sample index where the next diariser chunk starts
        self._probs: List[List[float]] = []
        self._probs_first = 0  # diariser frame index of probs[0]
        # Set by the engine: reports a failure to Reiner (message, fatal). Without it, only stderr has it.
        self.on_error: Optional[Callable[[str, bool], None]] = None
        self._last_error = ""

    # Loading

    def _load_diarizer(self, name: str):
        _patch_windows_signals()
        from nemo.collections.asr.models import SortformerEncLabelModel

        model = load_nemo(SortformerEncLabelModel, name, self.device, self._status)
        model.eval()
        mods = model.sortformer_modules
        mods.chunk_len = self.CHUNK_LEN
        mods.chunk_right_context = self.RIGHT_CONTEXT
        mods.chunk_left_context = self.LEFT_CONTEXT
        mods.fifo_len = self.FIFO_LEN
        mods.spkcache_update_period = self.UPDATE_PERIOD
        mods.spkcache_len = self.SPKCACHE_LEN
        mods._check_streaming_parameters()
        if hasattr(model, "streaming_mode"):
            model.streaming_mode = True  # no whole-file peak normalisation in process_signal
        self._subsampling = int(getattr(mods, "subsampling_factor", 8))
        self._n_spk = int(getattr(mods, "n_spk", 4))
        return model

    def _load_asr(self, name: str):
        from nemo.collections.asr.models import ASRModel

        model = load_nemo(ASRModel, name, self.device, self._status)
        model.eval()
        _no_cuda_graphs(model)
        return model

    def _apply_boost(self, phrases: List[str]) -> bool:
        """GPU-PB phrase boosting for greedy TDT/RNNT decoding; False when unsupported."""
        import copy

        from omegaconf import open_dict

        import importlib.util

        # NeMo's phrase boosting runs as a triton kernel on the GPU, and triton does not exist for Windows:
        # turned on without it, every transcription fails. Reiner still matches the name in the text.
        if importlib.util.find_spec("triton") is None:
            print("[stt] phrase boosting skipped: triton is not installed", file=sys.stderr, flush=True)
            return False
        original = copy.deepcopy(self._asr.cfg.decoding)
        try:
            decoding = copy.deepcopy(self._asr.cfg.decoding)
            with open_dict(decoding):
                decoding.strategy = "greedy_batch"
                decoding.greedy.loop_labels = True
                decoding.greedy.boosting_tree = {
                    "key_phrases_list": list(phrases),
                    "context_score": 1.0,
                    "depth_scaling": 2.0,
                }
                decoding.greedy.boosting_tree_alpha = 0.5
            self._asr.change_decoding_strategy(decoding)
            # Turning it on can succeed and the first transcription still fail: try one before keeping it.
            probe = self._np.zeros(SAMPLE_RATE, dtype=self._np.float32)
            with self._torch.inference_mode():
                self._asr.transcribe([probe], batch_size=1, timestamps=True, verbose=False)
            return True
        except Exception as exc:
            print(f"[stt] phrase boosting unavailable: {exc}", file=sys.stderr, flush=True)
            try:
                self._asr.change_decoding_strategy(original)
            except Exception:
                pass
            return False

    # Running

    def start(self, sink: SegmentSink) -> None:
        self._sink = sink
        self._diar_state = self._diar.sortformer_modules.init_streaming_state(
            batch_size=1, async_streaming=getattr(self._diar, "async_streaming", False), device=self._diar.device
        )
        self._thread = threading.Thread(target=self._run, name="stt", daemon=True)
        self._thread.start()

    def feed(self, samples) -> None:
        self._queue.put(samples)

    def close(self) -> None:
        self._queue.put(None)
        if self._thread is not None:
            self._thread.join(timeout=2.0)

    def _run(self) -> None:
        while True:
            block = self._queue.get()
            if block is None:
                return
            try:
                self._process(block)
                self._last_error = ""
            except Exception as exc:
                print(f"[stt] {type(exc).__name__}: {exc}", file=sys.stderr, flush=True)
                if not self._report(exc):
                    return

    def _report(self, exc: Exception) -> bool:
        """Tell Reiner about a failure, once per run of the same one; False when listening cannot go on."""
        text = str(exc).splitlines()[0] if str(exc) else type(exc).__name__
        # A CUDA error leaves the GPU context broken: every later call fails the same way.
        fatal = "CUDA error" in text or type(exc).__name__ == "AcceleratorError"
        if fatal:
            message = (
                f"Speech-to-text failed on the GPU ({text}). Voice mode stopped: /voice start again, "
                "or /voice device cpu if it keeps happening."
            )
        else:
            message = f"Speech-to-text failed: {text}"
        if self.on_error is not None and (fatal or text != self._last_error):
            self.on_error(message, fatal)
        self._last_error = text
        return not fatal

    def _process(self, block) -> None:
        np = self._np
        self._history = np.concatenate([self._history, block])
        self._total += len(block)
        self._run_vad(block)
        self._run_diarizer()
        self._flush_pending()
        keep = int(self.HISTORY_SECONDS * SAMPLE_RATE)
        if len(self._history) > keep:
            cut = len(self._history) - keep
            self._history = self._history[cut:]
            self._history_base += cut

    def _slice(self, start: int, end: int):
        lo = max(start - self._history_base, 0)
        return self._history[lo : max(end - self._history_base, lo)]

    def _run_vad(self, block) -> None:
        np = self._np
        torch = self._torch
        data = np.concatenate([self._vad_carry, block])
        whole = (len(data) // self.VAD_BLOCK) * self.VAD_BLOCK
        self._vad_carry = data[whole:]
        for i in range(0, whole, self.VAD_BLOCK):
            event = self._vad(torch.from_numpy(data[i : i + self.VAD_BLOCK].copy()))
            if event and "start" in event:
                self._utt_start = int(event["start"])
            if event and "end" in event and self._utt_start is not None:
                self._utterance(self._utt_start, int(event["end"]))
                self._utt_start = None
        if self._utt_start is not None and (self._total - self._utt_start) / SAMPLE_RATE > self.MAX_UTTERANCE:
            self._utterance(self._utt_start, self._total)
            self._utt_start = self._total

    def _utterance(self, start: int, end: int) -> None:
        audio = self._slice(start, end)
        if len(audio) < SAMPLE_RATE * 0.2:
            return
        words = self._transcribe(audio, start / SAMPLE_RATE)
        if words:
            self._pending.append(_Pending(start / SAMPLE_RATE, end / SAMPLE_RATE, words))

    def _transcribe(self, audio, offset: float) -> List[Word]:
        torch = self._torch
        with torch.inference_mode():
            try:
                out = self._asr.transcribe([audio], batch_size=1, timestamps=True, verbose=False)
            except TypeError:
                out = self._asr.transcribe([audio], batch_size=1, timestamps=True)
        if isinstance(out, tuple):
            out = out[0]
        if not out:
            return []
        hyp = out[0]
        stamps = (getattr(hyp, "timestamp", None) or {}).get("word") or []
        words = [
            Word(str(s.get("word", "")).strip(), offset + float(s["start"]), offset + float(s["end"]))
            for s in stamps
            if str(s.get("word", "")).strip()
        ]
        if not words:
            text = (getattr(hyp, "text", "") or "").strip()
            if text:
                duration = len(audio) / SAMPLE_RATE
                words = [Word(text, offset, offset + duration)]
        return words

    def _run_diarizer(self) -> None:
        torch = self._torch
        chunk = self.CHUNK_LEN * self._subsampling * FEATURE_HOP
        left = self.LEFT_CONTEXT * self._subsampling * FEATURE_HOP
        right = self.RIGHT_CONTEXT * self._subsampling * FEATURE_HOP
        while self._diar_next + chunk + right <= self._total:
            start = self._diar_next
            win_start = max(start - left, self._history_base)
            audio = self._slice(win_start, start + chunk + right)
            left_frames = (start - win_start) // FEATURE_HOP
            n_frames = len(audio) // FEATURE_HOP
            signal = torch.from_numpy(audio.copy()).unsqueeze(0).to(self._diar.device)
            length = torch.tensor([len(audio)], device=self._diar.device)
            with torch.inference_mode():
                feats, _ = self._diar.process_signal(audio_signal=signal, audio_signal_length=length)
                feats = feats[:, :, :n_frames]
                feats_t = feats.transpose(1, 2)  # (B, T, D), as streaming_feat_loader yields
                empty = torch.zeros((1, 0, self._n_spk), device=self._diar.device)
                self._diar_state, preds = self._diar.forward_streaming_step(
                    processed_signal=feats_t,
                    processed_signal_length=torch.tensor([n_frames], device=self._diar.device),
                    streaming_state=self._diar_state,
                    total_preds=empty,
                    left_offset=left_frames,
                    right_offset=n_frames - left_frames - chunk // FEATURE_HOP,
                )
            self._probs.extend(preds[0].float().cpu().tolist())
            self._diar_next += chunk
        keep_frames = int(self.HISTORY_SECONDS / DIAR_FRAME_SECONDS)
        if len(self._probs) > keep_frames:
            drop = len(self._probs) - keep_frames
            del self._probs[:drop]
            self._probs_first += drop

    def _flush_pending(self) -> None:
        covered = (self._probs_first + len(self._probs)) * DIAR_FRAME_SECONDS
        while self._pending and self._pending[0].end <= covered:
            item = self._pending.pop(0)
            for word in item.words:
                word.speaker = dominant_speaker(self._probs, self._probs_first, word.start, word.end)
            if self._sink is not None:
                for segment in words_to_segments(item.words, self._labeller):
                    self._sink(segment)


def _no_cuda_graphs(model) -> None:
    """Greedy decoding without CUDA graphs: with them, a later transcription on Windows hit an illegal memory
    access that broke the GPU for the rest of the session. Short utterances lose nothing measurable."""
    import copy

    from omegaconf import open_dict

    try:
        decoding = copy.deepcopy(model.cfg.decoding)
        with open_dict(decoding):
            decoding.greedy.use_cuda_graph_decoder = False
        model.change_decoding_strategy(decoding)
        with open_dict(model.cfg):
            model.cfg.decoding = decoding
    except Exception as exc:
        print(f"[stt] could not turn off CUDA graph decoding: {exc}", file=sys.stderr, flush=True)


def create_backend(cfg, device: str, status: Callable[[str], None]) -> SttBackend:
    return SortformerParakeetBackend(cfg, device, status)
