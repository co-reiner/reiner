"""Engine configuration: the `config` object of the `start` message, with defaults.

See ../../docs/voice.md#the-engine for the fields. Device preferences are "auto",
"gpu" or "cpu"; `resolve_device` turns one into "cuda" or "cpu" (torch is imported
lazily, so this module imports without it).

See:
    [Voice mode: the engine](../../docs/voice.md#the-engine)
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, List, Optional, Union

DEVICE_PREFS = ("auto", "gpu", "cpu")

# The multitalker model is the intended STT model, but the live engine drives a
# streaming Sortformer diariser plus an offline-capable English ASR model on
# VAD-cut utterances (see stt.py). This maps the configured model to the ASR
# checkpoint the live backend actually loads.
MULTITALKER_FALLBACK_ASR = "nvidia/parakeet-tdt-0.6b-v2"

DeviceRef = Optional[Union[int, str]]


class ConfigError(ValueError):
    """The start config is malformed."""


@dataclass
class SttConfig:
    model: str = "nvidia/multitalker-parakeet-streaming-0.6b-v1"
    diarizer: str = "nvidia/diar_streaming_sortformer_4spk-v2.1"
    device: str = "auto"

    @property
    def asr_model(self) -> str:
        """The ASR checkpoint the live backend loads for this config."""
        if "multitalker" in self.model:
            return MULTITALKER_FALLBACK_ASR
        return self.model


@dataclass
class TtsConfig:
    model: str = "hexgrad/Kokoro-82M"
    voice: str = "af_heart"
    device: str = "auto"
    speed: float = 1.0

    @property
    def lang_code(self) -> str:
        """Kokoro language code: the first letter of the voice ('a' American, 'b' British)."""
        return self.voice[:1] if self.voice else "a"


NOISE_LEVELS = {"off": None, "low": 0, "moderate": 1, "high": 2, "veryhigh": 3}


@dataclass
class NoiseConfig:
    """What counts as speech: noise suppression, the speech detector's threshold, a noise gate, short bits."""

    # WebRTC noise suppression level (0 low .. 3 very high), or None for off.
    suppression: Optional[int] = 1
    # Silero speech probability above which audio counts as speech (higher ignores more).
    vadThreshold: float = 0.5
    # Blocks quieter than this (dBFS, e.g. -50) are silenced before anything else; None for no gate.
    gateDb: Optional[float] = None
    # Segments with fewer words than this are dropped (coughs, "mm").
    minWords: int = 1


@dataclass
class EngineConfig:
    name: str = "Assistant"
    boost: List[str] = field(default_factory=lambda: ["Assistant"])
    stt: SttConfig = field(default_factory=SttConfig)
    tts: TtsConfig = field(default_factory=TtsConfig)
    input: DeviceRef = None
    output: DeviceRef = None
    bargeIn: bool = False
    bargeInWords: int = 3
    maxSpeakers: int = 4
    noise: NoiseConfig = field(default_factory=NoiseConfig)


def parse_noise(raw: Any) -> NoiseConfig:
    """The `noise` block of the start config, with defaults."""
    if raw is None:
        return NoiseConfig()
    if not isinstance(raw, dict):
        raise ConfigError("noise must be an object")
    out = NoiseConfig()
    level = raw.get("suppression", "moderate")
    key = str(level).replace("_", "").replace(" ", "").lower()
    if key not in NOISE_LEVELS:
        raise ConfigError("noise.suppression must be off, low, moderate, high or veryHigh")
    out.suppression = NOISE_LEVELS[key]
    vad = raw.get("vadThreshold", 0.5)
    if isinstance(vad, bool) or not isinstance(vad, (int, float)) or not 0.05 <= vad <= 0.95:
        raise ConfigError("noise.vadThreshold must be a number from 0.05 to 0.95")
    out.vadThreshold = float(vad)
    gate = raw.get("gateDb")
    if gate is not None:
        if isinstance(gate, bool) or not isinstance(gate, (int, float)) or not -90 <= gate <= -10:
            raise ConfigError("noise.gateDb must be a number from -90 to -10, or null")
        out.gateDb = float(gate)
    words = raw.get("minWords", 1)
    if isinstance(words, bool) or not isinstance(words, int) or not 1 <= words <= 10:
        raise ConfigError("noise.minWords must be an integer from 1 to 10")
    out.minWords = words
    return out


def _device_pref(value: Any, where: str) -> str:
    if value is None:
        return "auto"
    if not isinstance(value, str) or value.lower() not in DEVICE_PREFS:
        raise ConfigError(f"{where}.device must be one of auto, gpu, cpu")
    return value.lower()


def _device_ref(value: Any, where: str) -> DeviceRef:
    if value is None or (isinstance(value, str) and value.strip() == ""):
        return None
    if isinstance(value, bool) or not isinstance(value, (int, str)):
        raise ConfigError(f"{where} must be a device name, an index or null")
    if isinstance(value, str) and value.strip().isdigit():
        return int(value.strip())
    return value


def parse_config(raw: Any) -> EngineConfig:
    """Build an EngineConfig from the start message's `config`, filling in defaults."""
    if raw is None:
        raw = {}
    if not isinstance(raw, dict):
        raise ConfigError("config must be an object")
    cfg = EngineConfig()
    if raw.get("name") is not None:
        if not isinstance(raw["name"], str):
            raise ConfigError("name must be a string")
        cfg.name = raw["name"]
    if "boost" in raw:
        boost = raw["boost"] or []
        if not isinstance(boost, list) or not all(isinstance(b, str) for b in boost):
            raise ConfigError("boost must be a list of strings")
        cfg.boost = [b.strip() for b in boost if b.strip()]
    stt = raw.get("stt") or {}
    if not isinstance(stt, dict):
        raise ConfigError("stt must be an object")
    cfg.stt = SttConfig(
        model=str(stt.get("model") or SttConfig.model),
        diarizer=str(stt.get("diarizer") or SttConfig.diarizer),
        device=_device_pref(stt.get("device"), "stt"),
    )
    tts = raw.get("tts") or {}
    if not isinstance(tts, dict):
        raise ConfigError("tts must be an object")
    speed = tts.get("speed", 1.0)
    if isinstance(speed, bool) or not isinstance(speed, (int, float)) or not 0.5 <= speed <= 2.0:
        raise ConfigError("tts.speed must be a number between 0.5 and 2.0")
    cfg.tts = TtsConfig(
        model=str(tts.get("model") or TtsConfig.model),
        voice=str(tts.get("voice") or TtsConfig.voice),
        device=_device_pref(tts.get("device"), "tts"),
        speed=float(speed),
    )
    cfg.input = _device_ref(raw.get("input"), "input")
    cfg.output = _device_ref(raw.get("output"), "output")
    cfg.bargeIn = bool(raw.get("bargeIn", False))
    words = raw.get("bargeInWords", 3)
    if isinstance(words, bool) or not isinstance(words, int) or words < 1:
        raise ConfigError("bargeInWords must be a positive integer")
    cfg.bargeInWords = words
    spk = raw.get("maxSpeakers", 4)
    if isinstance(spk, bool) or not isinstance(spk, int) or not 1 <= spk <= 4:
        raise ConfigError("maxSpeakers must be an integer from 1 to 4")
    cfg.maxSpeakers = spk
    cfg.noise = parse_noise(raw.get("noise"))
    return cfg


def cuda_available() -> bool:
    try:
        import torch  # noqa: WPS433 (lazy on purpose)
    except Exception:
        return False
    try:
        return bool(torch.cuda.is_available())
    except Exception:
        return False


def resolve_device(pref: str, has_cuda: Optional[bool] = None) -> str:
    """Map "auto" | "gpu" | "cpu" to "cuda" or "cpu".

    "gpu" without CUDA falls back to "cpu" (the caller reports it in a status line).
    """
    if has_cuda is None:
        has_cuda = cuda_available()
    if pref == "cpu":
        return "cpu"
    return "cuda" if has_cuda else "cpu"
