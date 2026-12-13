"""JSON-lines protocol between the Node plugin and the engine.

Parses and validates the messages Node sends on stdin and writes engine events to
stdout, one JSON object per line, flushed, under a lock so threads never interleave.
See ../../docs/voice.md#the-engine for every message.

See:
    [Voice mode: the engine](../../docs/voice.md#the-engine)
"""

from __future__ import annotations

import json
import threading
from typing import Any, Dict, IO, List, Optional

INBOUND_TYPES = (
    "start",
    "speak",
    "stop",
    "pause",
    "resume",
    "devices",
    "shutdown",
    "inject",  # fake mode only
)


class ProtocolError(ValueError):
    """A line from Node is not a valid message."""


def parse_message(line: str) -> Dict[str, Any]:
    """Parse one stdin line into a validated message dict.

    Raises ProtocolError with a message fit for an `error` event.
    """
    text = line.strip()
    if not text:
        raise ProtocolError("empty line")
    try:
        msg = json.loads(text)
    except json.JSONDecodeError as exc:
        raise ProtocolError(f"not JSON: {exc.msg}") from None
    if not isinstance(msg, dict):
        raise ProtocolError("message must be a JSON object")
    kind = msg.get("type")
    if kind not in INBOUND_TYPES:
        raise ProtocolError(f"unknown message type: {kind!r}")
    if kind == "start":
        cfg = msg.get("config", {})
        if cfg is not None and not isinstance(cfg, dict):
            raise ProtocolError("start.config must be an object")
    elif kind == "speak":
        if not isinstance(msg.get("id"), str) or not msg["id"]:
            raise ProtocolError("speak.id must be a non-empty string")
        if not isinstance(msg.get("text"), str):
            raise ProtocolError("speak.text must be a string")
    elif kind == "inject":
        if not isinstance(msg.get("text"), str):
            raise ProtocolError("inject.text must be a string")
        speaker = msg.get("speaker", "S1")
        if not isinstance(speaker, str) or not speaker:
            raise ProtocolError("inject.speaker must be a non-empty string")
    return msg


class EventWriter:
    """Writes protocol events as single JSON lines to a text stream, thread-safely."""

    def __init__(self, stream: IO[str]):
        self._stream = stream
        self._lock = threading.Lock()
        self._closed = False

    def emit(self, event: Dict[str, Any]) -> None:
        line = json.dumps(event, ensure_ascii=False, separators=(",", ":"))
        with self._lock:
            if self._closed:
                return
            try:
                self._stream.write(line + "\n")
                self._stream.flush()
            except (BrokenPipeError, OSError, ValueError):
                # Node went away; nothing more to say.
                self._closed = True

    # Convenience builders, so the event shapes live in one place.

    def status(self, text: str) -> None:
        self.emit({"type": "status", "text": text})

    def error(self, message: str, fatal: bool = False) -> None:
        self.emit({"type": "error", "message": message, "fatal": fatal})

    def segment(self, speaker: str, text: str, start: float, end: float) -> None:
        self.emit(
            {
                "type": "segment",
                "speaker": speaker,
                "text": text,
                "start": round(float(start), 2),
                "end": round(float(end), 2),
            }
        )

    def level(self, db: float) -> None:
        """The microphone's loudest level (dBFS) over the last moment, for the meter."""
        self.emit({"type": "level", "db": round(db, 1)})

    def speaking(self, item_id: str) -> None:
        self.emit({"type": "speaking", "id": item_id})

    def spoken(self, item_id: str) -> None:
        self.emit({"type": "spoken", "id": item_id})

    def interrupted(self, item_id: str, by: str, spoken: str, rest: str) -> None:
        self.emit({"type": "interrupted", "id": item_id, "by": by, "spoken": spoken, "rest": rest})

    def devices(self, inputs: List[Dict[str, Any]], outputs: List[Dict[str, Any]]) -> None:
        self.emit({"type": "devices", "input": inputs, "output": outputs})

    def ready(
        self,
        stt: str,
        tts: str,
        voice: str,
        device: Dict[str, str],
        aec: bool,
        boost: bool,
        extra: Optional[Dict[str, Any]] = None,
    ) -> None:
        event: Dict[str, Any] = {
            "type": "ready",
            "stt": stt,
            "tts": tts,
            "voice": voice,
            "device": device,
            "aec": aec,
            "boost": boost,
        }
        if extra:
            event.update(extra)
        self.emit(event)
