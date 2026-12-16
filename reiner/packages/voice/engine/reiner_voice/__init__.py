"""Reiner voice engine: local speech-to-text with speaker labels and text-to-speech.

The Node plugin `@co-reiner/voice` spawns this package as a child process and talks
JSON lines over stdin/stdout. See ../../docs/voice.md#the-engine for the protocol and
../../docs/voice.md#echo-and-interrupting for how the engine avoids hearing itself.

Heavy libraries (torch, NeMo, kokoro, sounddevice) are imported lazily inside the
functions that need them, so the pure-Python parts import and test without them.

See:
    [Voice mode: the engine](../../docs/voice.md#the-engine)
"""

__version__ = "0.0.2"
