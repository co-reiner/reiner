"""Entry point: `python -m reiner_voice [--fake]` (or `python reiner_voice/__main__.py`).

Runs the protocol loop: a reader thread parses stdin lines into messages, the main
thread hands them to the Engine, and an EventWriter with a lock writes events to the
real stdout. Everything else that would print to stdout (NeMo, Hugging Face, C
libraries) is redirected to stderr, so stdout carries protocol lines only.
See ../../docs/voice.md#the-engine.

See:
    [Voice mode: the engine](../../docs/voice.md#the-engine)
"""

from __future__ import annotations

import argparse
import io
import os
import queue
import sys
import threading

if __package__ in (None, ""):
    # Run as a file path: make the package importable.
    sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from reiner_voice.engine import Engine  # noqa: E402
from reiner_voice.protocol import EventWriter, ProtocolError, parse_message  # noqa: E402
from reiner_voice.stdin_lines import stdin_lines  # noqa: E402


def protocol_stream() -> io.TextIOWrapper:
    """A private handle on the real stdout; fd 1 and sys.stdout then point at stderr."""
    sys.stdout.flush()
    fd = os.dup(1)
    os.dup2(2, 1)
    sys.stdout = sys.stderr
    return io.TextIOWrapper(os.fdopen(fd, "wb"), encoding="utf-8", newline="\n", write_through=True)


def read_stdin(engine: Engine, events: EventWriter, inbox: "queue.Queue") -> None:
    # Not `for raw in sys.stdin.buffer`: a read left pending on Windows hangs DLL loading elsewhere.
    for raw in stdin_lines():
        line = raw.decode("utf-8", errors="replace")
        if not line.strip():
            continue
        try:
            msg = parse_message(line)
        except ProtocolError as exc:
            events.error(f"Bad message: {exc}", fatal=False)
            continue
        if msg["type"] == "shutdown" and engine.loading:
            # Models are still loading on the main thread; leave now.
            os._exit(0)
        inbox.put(msg)
    if engine.loading:
        os._exit(0)
    inbox.put(None)


def main(argv=None) -> int:
    args_in = sys.argv[1:] if argv is None else argv
    if "--prefetch" in args_in:
        from reiner_voice.prefetch import main as prefetch_main

        return prefetch_main(args_in)
    parser = argparse.ArgumentParser(prog="reiner_voice", description="Reiner voice engine (JSON lines on stdio)")
    parser.add_argument("--fake", action="store_true", help="no audio or models: inject segments, simulate speech")
    args = parser.parse_args(argv)
    # Hugging Face warns on Windows without symlink rights; the cache still works.
    os.environ.setdefault("HF_HUB_DISABLE_SYMLINKS_WARNING", "1")
    try:
        sys.stderr.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass
    events = EventWriter(protocol_stream())
    engine = Engine(events, fake=args.fake)
    inbox: "queue.Queue" = queue.Queue()
    threading.Thread(target=read_stdin, args=(engine, events, inbox), name="stdin", daemon=True).start()
    code = 0
    try:
        while True:
            msg = inbox.get()
            if msg is None:
                break
            try:
                if not engine.handle(msg):
                    code = 0 if msg["type"] == "shutdown" else 1
                    break
            except Exception as exc:
                print(f"[engine] {type(exc).__name__}: {exc}", file=sys.stderr, flush=True)
                events.error(f"{type(exc).__name__}: {exc}", fatal=False)
    except KeyboardInterrupt:
        pass
    finally:
        engine.shutdown()
    return code


if __name__ == "__main__":
    code = main()
    sys.stderr.flush()
    # Daemon threads may sit in native audio or model calls; do not wait for them.
    os._exit(code)
