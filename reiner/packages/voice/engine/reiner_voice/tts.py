"""Text-to-speech: sentence splitting, the speech queue and interruption bookkeeping, Kokoro.

Text is spoken sentence by sentence so playback starts after the first sentence is
synthesised and an interruption point is known per sentence, and per word where the
renderer gives word timings (Kokoro does, through its token timestamps). The queue
emits speaking / spoken / interrupted events. See ../../docs/voice.md#the-engine and
../../docs/voice.md#echo-and-interrupting.

See:
    [Voice mode: the engine](../../docs/voice.md#the-engine)
"""

from __future__ import annotations

import re
import sys
import threading
import time
from collections import deque
from concurrent.futures import Future, ThreadPoolExecutor
from dataclasses import dataclass
from typing import Any, Callable, Deque, List, Optional, Tuple

Span = Tuple[int, int]

# Words that end in a full stop without ending a sentence.
_ABBREVIATIONS = {
    "mr", "mrs", "ms", "dr", "prof", "sr", "jr", "st", "vs", "etc", "e.g", "i.e", "eg", "ie",
    "no", "fig", "approx", "dept", "inc", "ltd", "co", "mt", "ave", "rd",
}
_BOUNDARY = re.compile(r"[.!?…]+[\"')\]”’]*(?=\s)|\n+")
_WORD_SPAN = re.compile(r"\S+")
MAX_SENTENCE_CHARS = 240


def _split_long(text: str, start: int, end: int) -> List[Span]:
    """Split an over-long sentence at clause punctuation, else at spaces."""
    spans: List[Span] = []
    while end - start > MAX_SENTENCE_CHARS:
        window = text[start : start + MAX_SENTENCE_CHARS]
        cut = max(window.rfind(p) for p in (";", ":", ",", " –", " —"))
        if cut < MAX_SENTENCE_CHARS // 3:
            cut = window.rfind(" ")
        if cut <= 0:
            cut = MAX_SENTENCE_CHARS - 1
        spans.append((start, start + cut + 1))
        start += cut + 1
    spans.append((start, end))
    return spans


def sentence_spans(text: str) -> List[Span]:
    """Character spans of the sentences in `text`, trimmed of surrounding whitespace."""
    raw: List[Span] = []
    pos = 0
    for match in _BOUNDARY.finditer(text):
        end = match.end()
        if match.group().startswith((".",)) and not match.group().startswith(".."):
            before = text[pos:match.start()].split()
            last = before[-1].lower().rstrip(".") if before else ""
            if last in _ABBREVIATIONS or (len(last) == 1 and last.isalpha()):
                continue
        raw.append((pos, end))
        pos = end
    raw.append((pos, len(text)))
    spans: List[Span] = []
    for start, end in raw:
        while start < end and text[start].isspace():
            start += 1
        while end > start and text[end - 1].isspace():
            end -= 1
        if end > start:
            spans.extend(_split_long(text, start, end))
    return spans


def split_sentences(text: str) -> List[str]:
    return [text[s:e].strip() for s, e in sentence_spans(text) if text[s:e].strip()]


class SpeechProgress:
    """Tracks how much of one speak item has been played, to report spoken / rest."""

    def __init__(self, text: str):
        self.text = text
        self.spans = sentence_spans(text)
        self.sentences = [text[s:e] for s, e in self.spans]
        self._offset = 0  # characters of `text` fully played

    def word_count(self, index: int) -> int:
        return len(_WORD_SPAN.findall(self.sentences[index]))

    def sentence_done(self, index: int) -> None:
        self._offset = self.spans[index][1]

    def cut(self, index: int, words_played: int) -> None:
        """Playback stopped inside sentence `index` after `words_played` words."""
        start, _ = self.spans[index]
        words = list(_WORD_SPAN.finditer(self.sentences[index]))
        if words_played <= 0 or not words:
            self._offset = start
        else:
            self._offset = start + words[min(words_played, len(words)) - 1].end()

    @property
    def spoken(self) -> str:
        return self.text[: self._offset].strip()

    @property
    def rest(self) -> str:
        return self.text[self._offset :].strip()


def words_played(played: float, duration: float, n_words: int, word_starts: Optional[List[float]] = None) -> int:
    """How many words of a clip were (at least partly) heard after `played` seconds."""
    if played <= 0 or n_words <= 0:
        return 0
    if played >= duration:
        return n_words
    if word_starts:
        return min(n_words, sum(1 for t in word_starts if t < played))
    return min(n_words, int(n_words * played / max(duration, 1e-6)))


@dataclass
class Clip:
    """One rendered sentence."""

    duration: float
    audio: Any = None  # float32 numpy array, or None in fake mode
    sample_rate: int = 24000
    word_starts: Optional[List[float]] = None


class FakeRenderer:
    """Renders nothing and 'plays' by sleeping about 50 ms per word (fake mode)."""

    def __init__(self, seconds_per_word: float = 0.05):
        self.seconds_per_word = seconds_per_word

    def render(self, sentence: str) -> Clip:
        n = len(_WORD_SPAN.findall(sentence))
        return Clip(duration=n * self.seconds_per_word, word_starts=[i * self.seconds_per_word for i in range(n)])

    def play(self, clip: Clip, cancel: threading.Event) -> Tuple[float, bool]:
        started = time.monotonic()
        while True:
            played = time.monotonic() - started
            if played >= clip.duration:
                return clip.duration, True
            if cancel.wait(min(0.01, clip.duration - played)):
                return time.monotonic() - started, False


class KokoroRenderer:
    """Kokoro-82M through `kokoro.KPipeline`, played with the shared audio Player."""

    def __init__(self, cfg, device: str, player):
        from kokoro import KPipeline  # heavy, lazy

        self._cfg = cfg
        self._player = player
        repo = cfg.model if "/" in cfg.model else "hexgrad/Kokoro-82M"
        self._pipeline = KPipeline(lang_code=cfg.lang_code, repo_id=repo, device=device)
        # Load the voice now, so the first sentence is not slowed by a download.
        self._pipeline.load_voice(cfg.voice)

    def render(self, sentence: str) -> Clip:
        import numpy as np

        parts = []
        starts: List[float] = []
        offset = 0.0
        for result in self._pipeline(sentence, voice=self._cfg.voice, speed=self._cfg.speed, split_pattern=None):
            audio = result.audio
            if audio is None:
                continue
            audio = audio.detach().cpu().numpy() if hasattr(audio, "detach") else np.asarray(audio)
            audio = audio.astype(np.float32).reshape(-1)
            for token in result.tokens or []:
                ts = getattr(token, "start_ts", None)
                if ts is not None and any(ch.isalnum() for ch in (token.text or "")):
                    starts.append(offset + float(ts))
            parts.append(audio)
            offset += len(audio) / 24000.0
        audio = np.concatenate(parts) if parts else np.zeros(0, dtype=np.float32)
        return Clip(duration=len(audio) / 24000.0, audio=audio, sample_rate=24000, word_starts=starts or None)

    def play(self, clip: Clip, cancel: threading.Event) -> Tuple[float, bool]:
        if clip.audio is None or len(clip.audio) == 0:
            return 0.0, True
        return self._player.play(clip.audio, clip.sample_rate, cancel)


@dataclass
class SpeakItem:
    id: str
    text: str
    cancelled_by: Optional[str] = None


class SpeechQueue:
    """Plays speak items in order on a worker thread and reports what happened.

    `stop(by)` is synchronous: when it returns, the `interrupted` events for the item
    being played and every dropped one have been emitted, so a caller can emit the
    barge-in segment right after and keep the order Node expects.
    """

    def __init__(self, renderer, events, on_start: Callable[[str], None], on_end: Callable[[], None]):
        self._renderer = renderer
        self._events = events
        self._on_start = on_start
        self._on_end = on_end
        self._cond = threading.Condition()
        self._pending: Deque[SpeakItem] = deque()
        self._current: Optional[SpeakItem] = None
        self._cancel = threading.Event()
        self._closed = False
        self._render_pool = ThreadPoolExecutor(max_workers=1, thread_name_prefix="tts-render")
        self._thread = threading.Thread(target=self._run, name="tts-queue", daemon=True)
        self._thread.start()

    @property
    def busy(self) -> bool:
        with self._cond:
            return self._current is not None or bool(self._pending)

    def speak(self, item_id: str, text: str) -> None:
        with self._cond:
            self._pending.append(SpeakItem(item_id, text))
            self._cond.notify_all()

    def stop(self, by: str = "key", timeout: float = 3.0) -> None:
        with self._cond:
            dropped = list(self._pending)
            self._pending.clear()
            current = self._current
            if current is not None:
                current.cancelled_by = by
                self._cancel.set()
            if current is not None:
                self._cond.wait_for(lambda: self._current is not current, timeout)
        for item in dropped:
            self._events.interrupted(item.id, by, "", item.text.strip())

    def close(self) -> None:
        self.stop("key", timeout=1.0)
        with self._cond:
            self._closed = True
            self._cond.notify_all()
        self._render_pool.shutdown(wait=False)

    def _next(self) -> Optional[SpeakItem]:
        with self._cond:
            while not self._pending and not self._closed:
                self._cond.wait()
            if self._closed:
                return None
            item = self._pending.popleft()
            self._current = item
            self._cancel.clear()
            return item

    def _run(self) -> None:
        while True:
            item = self._next()
            if item is None:
                return
            try:
                self._play_item(item)
            except Exception as exc:  # keep the queue alive
                print(f"[tts] {type(exc).__name__}: {exc}", file=sys.stderr, flush=True)
                self._events.error(f"Speech failed: {exc}", fatal=False)
                if item.cancelled_by is None:
                    self._events.interrupted(item.id, "key", "", item.text.strip())
            finally:
                with self._cond:
                    self._current = None
                    self._cond.notify_all()

    def _play_item(self, item: SpeakItem) -> None:
        progress = SpeechProgress(item.text)
        self._events.speaking(item.id)
        self._on_start(item.text)
        try:
            cut = self._play_sentences(progress)
        finally:
            self._on_end()
        if item.cancelled_by is not None or cut:
            self._events.interrupted(item.id, item.cancelled_by or "key", progress.spoken, progress.rest)
        else:
            self._events.spoken(item.id)

    def _play_sentences(self, progress: SpeechProgress) -> bool:
        """Play every sentence; True when playback was cut short."""
        sentences = progress.sentences
        if not sentences:
            return False
        upcoming: Future = self._render_pool.submit(self._renderer.render, sentences[0])
        for index in range(len(sentences)):
            clip = upcoming.result()
            if index + 1 < len(sentences):
                upcoming = self._render_pool.submit(self._renderer.render, sentences[index + 1])
            if self._cancel.is_set():
                progress.cut(index, 0)
                return True
            played, completed = self._renderer.play(clip, self._cancel)
            if not completed:
                n = progress.word_count(index)
                progress.cut(index, words_played(played, clip.duration, n, clip.word_starts))
                return True
            progress.sentence_done(index)
        return False
