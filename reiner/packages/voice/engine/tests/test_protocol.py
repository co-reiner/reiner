"""Pure-Python tests for the voice engine; they need no torch, NeMo, kokoro or audio.

Covers protocol parsing, config defaults, sentence splitting, interruption bookkeeping,
speaker relabelling, self-echo matching, the half-duplex gate and the fake-mode engine
end to end over real stdio. Run from the engine folder:
`python -m unittest discover -s tests` (or `python -m pytest tests`).
See ../../docs/voice.md#the-engine and ../../docs/voice.md#echo-and-interrupting.

See:
    [Voice mode: the engine](../../docs/voice.md#the-engine)
"""

from __future__ import annotations

import io
import json
import os
import subprocess
import sys
import threading
import time
import unittest

ENGINE_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ENGINE_DIR)

from reiner_voice.config import ConfigError, parse_config, resolve_device  # noqa: E402
from reiner_voice.echo import HalfDuplexGate, SelfEchoFilter, echo_score  # noqa: E402
from reiner_voice.engine import Engine  # noqa: E402
from reiner_voice.protocol import EventWriter, ProtocolError, parse_message  # noqa: E402
from reiner_voice.stt import (  # noqa: E402
    SpeakerLabeller,
    Word,
    dominant_speaker,
    words_to_segments,
)
from reiner_voice.tts import (  # noqa: E402
    FakeRenderer,
    SpeechProgress,
    SpeechQueue,
    split_sentences,
    words_played,
)


class FakeClock:
    def __init__(self):
        self.now = 100.0

    def __call__(self):
        return self.now


class Recorder(EventWriter):
    def __init__(self):
        super().__init__(io.StringIO())
        self.events = []
        self.cond = threading.Condition()

    def emit(self, event):
        with self.cond:
            self.events.append(event)
            self.cond.notify_all()

    def wait_for(self, predicate, timeout=5.0):
        deadline = time.monotonic() + timeout
        with self.cond:
            while not predicate(self.events):
                left = deadline - time.monotonic()
                if left <= 0:
                    raise AssertionError(f"timed out; events: {self.events}")
                self.cond.wait(left)

    def types(self):
        return [e["type"] for e in self.events]


class ProtocolTests(unittest.TestCase):
    def test_parses_valid_messages(self):
        self.assertEqual(parse_message('{"type":"stop"}'), {"type": "stop"})
        msg = parse_message('{"type":"speak","id":"s1","text":"Hello."}\n')
        self.assertEqual(msg["id"], "s1")
        self.assertEqual(parse_message('{"type":"start","config":{}}')["type"], "start")

    def test_rejects_bad_messages(self):
        for line in ["", "not json", "[1]", '{"type":"nope"}', '{"type":"speak","text":"x"}',
                     '{"type":"speak","id":"a"}', '{"type":"start","config":3}', '{"type":"inject"}']:
            with self.subTest(line=line), self.assertRaises(ProtocolError):
                parse_message(line)

    def test_writer_emits_one_compact_line_per_event(self):
        out = io.StringIO()
        writer = EventWriter(out)
        writer.segment("S1", "hi … there", 1.234, 2.0)
        writer.interrupted("s1", "key", "a", "b")
        lines = out.getvalue().splitlines()
        self.assertEqual(len(lines), 2)
        self.assertEqual(json.loads(lines[0]), {"type": "segment", "speaker": "S1", "text": "hi … there", "start": 1.23, "end": 2.0})
        self.assertEqual(json.loads(lines[1])["by"], "key")


class ConfigTests(unittest.TestCase):
    def test_defaults(self):
        cfg = parse_config({})
        self.assertEqual(cfg.name, "Assistant")
        self.assertEqual(cfg.tts.voice, "af_heart")
        self.assertEqual(cfg.stt.asr_model, "nvidia/parakeet-tdt-0.6b-v2")
        self.assertFalse(cfg.bargeIn)
        self.assertEqual(cfg.bargeInWords, 3)

    def test_full_config(self):
        cfg = parse_config({
            "name": "Reiner", "boost": ["Reiner", " "], "stt": {"device": "cpu"},
            "tts": {"voice": "bf_emma", "device": "gpu", "speed": 1.2}, "input": "2", "output": "Speakers",
            "bargeIn": True, "bargeInWords": 2, "maxSpeakers": 3,
        })
        self.assertEqual(cfg.boost, ["Reiner"])
        self.assertEqual(cfg.input, 2)
        self.assertEqual(cfg.output, "Speakers")
        self.assertEqual(cfg.tts.lang_code, "b")
        self.assertEqual(cfg.maxSpeakers, 3)

    def test_bad_config(self):
        for raw in [{"stt": {"device": "tpu"}}, {"bargeInWords": 0}, {"maxSpeakers": 9}, {"tts": {"speed": 5}}, []]:
            with self.subTest(raw=raw), self.assertRaises(ConfigError):
                parse_config(raw)

    def test_resolve_device(self):
        self.assertEqual(resolve_device("auto", True), "cuda")
        self.assertEqual(resolve_device("auto", False), "cpu")
        self.assertEqual(resolve_device("gpu", False), "cpu")
        self.assertEqual(resolve_device("cpu", True), "cpu")


class SentenceTests(unittest.TestCase):
    def test_splits_sentences(self):
        self.assertEqual(
            split_sentences("Hello there. How are you? I'm fine!  Thanks."),
            ["Hello there.", "How are you?", "I'm fine!", "Thanks."],
        )

    def test_keeps_abbreviations_and_decimals(self):
        self.assertEqual(
            split_sentences("Dr. Smith paid 3.5 dollars, e.g. for tea. Then he left."),
            ["Dr. Smith paid 3.5 dollars, e.g. for tea.", "Then he left."],
        )

    def test_newlines_and_long_sentences(self):
        self.assertEqual(split_sentences("Line one\nLine two"), ["Line one", "Line two"])
        long = ", ".join(["word word word word"] * 30) + "."
        parts = split_sentences(long)
        self.assertGreater(len(parts), 1)
        self.assertTrue(all(len(p) <= 240 for p in parts))
        self.assertEqual(" ".join(parts).replace(" ", ""), long.replace(" ", ""))

    def test_empty(self):
        self.assertEqual(split_sentences("   "), [])


class BookkeepingTests(unittest.TestCase):
    TEXT = "First sentence here. Second one is longer than that. Third."

    def test_nothing_played(self):
        p = SpeechProgress(self.TEXT)
        p.cut(0, 0)
        self.assertEqual((p.spoken, p.rest), ("", self.TEXT))

    def test_cut_mid_sentence(self):
        p = SpeechProgress(self.TEXT)
        p.sentence_done(0)
        p.cut(1, 2)
        self.assertEqual(p.spoken, "First sentence here. Second one")
        self.assertEqual(p.rest, "is longer than that. Third.")

    def test_cut_at_sentence_boundary(self):
        p = SpeechProgress(self.TEXT)
        p.sentence_done(0)
        p.sentence_done(1)
        p.cut(2, 0)
        self.assertEqual(p.spoken, "First sentence here. Second one is longer than that.")
        self.assertEqual(p.rest, "Third.")

    def test_words_played(self):
        self.assertEqual(words_played(0.0, 2.0, 4), 0)
        self.assertEqual(words_played(1.0, 2.0, 4), 2)
        self.assertEqual(words_played(3.0, 2.0, 4), 4)
        self.assertEqual(words_played(0.5, 2.0, 4, [0.0, 0.4, 0.9, 1.5]), 2)


class SpeakerTests(unittest.TestCase):
    def test_relabels_in_order_of_first_appearance(self):
        lab = SpeakerLabeller(3)
        self.assertEqual([lab.label(r) for r in [2, 0, 2, 3, 1]], ["S1", "S2", "S1", "S3", "S3"])

    def test_dominant_speaker(self):
        probs = [[0.9, 0.1]] * 10 + [[0.1, 0.9]] * 10  # frames 0..19, 80 ms each
        self.assertEqual(dominant_speaker(probs, 0, 0.0, 0.5), 0)
        self.assertEqual(dominant_speaker(probs, 0, 0.9, 1.5), 1)
        self.assertEqual(dominant_speaker(probs, 5, 1.0, 1.01), 0)  # offset window: frame 12 is probs[7]
        self.assertEqual(dominant_speaker(probs, 5, 1.4, 1.41), 1)  # frame 17 is probs[12]

    def test_words_to_segments(self):
        words = [Word("hi", 0, 0.3, 1), Word("there", 0.3, 0.6, 1), Word("um", 0.6, 0.7, 0),
                 Word("Reiner", 0.7, 1.0, 1), Word("yes", 1.2, 1.4, 0), Word("please", 1.4, 1.8, 0)]
        segs = words_to_segments(words, SpeakerLabeller())
        self.assertEqual([(s.speaker, s.text) for s in segs], [("S1", "hi there um Reiner"), ("S2", "yes please")])
        self.assertEqual((segs[1].start, segs[1].end), (1.2, 1.8))


class EchoTests(unittest.TestCase):
    def test_echo_score(self):
        self.assertEqual(echo_score("Hello, there!", "hello there friend"), 1.0)
        self.assertLess(echo_score("what is the weather", "hello there friend"), 0.3)

    def test_self_echo_filter(self):
        clock = FakeClock()
        f = SelfEchoFilter(clock=clock)
        f.begin("The meeting starts at ten tomorrow morning.")
        self.assertTrue(f.is_echo("meeting starts at ten tomorrow"))
        self.assertFalse(f.is_echo("Reiner stop talking please"))
        self.assertTrue(f.is_echo("morning"))  # short, exact, while speaking
        f.end()
        self.assertFalse(f.is_echo("morning"))  # short phrases are only dropped while speaking
        self.assertTrue(f.is_echo("starts at ten tomorrow morning"))
        clock.now += 10
        self.assertFalse(f.is_echo("starts at ten tomorrow morning"))

    def test_half_duplex_gate(self):
        clock = FakeClock()
        gate = HalfDuplexGate(hold=0.3, clock=clock)
        self.assertTrue(gate.is_open())
        gate.speaking_started()
        self.assertFalse(gate.is_open())
        clock.now += 5
        self.assertFalse(gate.is_open())
        gate.speaking_stopped()
        self.assertFalse(gate.is_open())
        clock.now += 0.29
        self.assertFalse(gate.is_open())
        clock.now += 0.02
        self.assertTrue(gate.is_open())


class QueueTests(unittest.TestCase):
    def make(self, per_word=0.02):
        rec = Recorder()
        q = SpeechQueue(FakeRenderer(per_word), rec, lambda text: None, lambda: None)
        return rec, q

    def test_plays_in_order(self):
        rec, q = self.make()
        q.speak("a", "One two.")
        q.speak("b", "Three.")
        rec.wait_for(lambda ev: any(e == {"type": "spoken", "id": "b"} for e in ev))
        self.assertEqual(rec.types(), ["speaking", "spoken", "speaking", "spoken"])
        q.close()

    def test_stop_reports_current_then_dropped(self):
        rec, q = self.make(per_word=0.05)
        text = "One two three four five six. Seven eight nine ten."
        q.speak("a", text)
        q.speak("b", "Queued item.")
        rec.wait_for(lambda ev: ev and ev[0]["type"] == "speaking")
        time.sleep(0.12)
        q.stop("key")
        types = rec.types()
        self.assertEqual(types, ["speaking", "interrupted", "interrupted"])
        cut = rec.events[1]
        self.assertEqual(cut["id"], "a")
        self.assertTrue(cut["spoken"])
        self.assertEqual((cut["spoken"] + " " + cut["rest"]).split(), text.split())
        self.assertEqual(rec.events[2], {"type": "interrupted", "id": "b", "by": "key", "spoken": "", "rest": "Queued item."})
        q.close()


def engine_with(raw_config, fake=True):
    rec = Recorder()
    engine = Engine(rec, fake=fake)
    engine.handle({"type": "start", "config": raw_config})
    return rec, engine


class FakeEngineTests(unittest.TestCase):
    def test_ready_and_inject(self):
        rec, engine = engine_with({})
        self.assertEqual(rec.events[0]["type"], "ready")
        self.assertEqual(rec.events[0]["device"], {"stt": "cpu", "tts": "cpu"})
        engine.handle({"type": "inject", "speaker": "S2", "text": "Hello Reiner"})
        self.assertEqual(rec.events[1]["type"], "segment")
        self.assertEqual(rec.events[1]["speaker"], "S2")
        engine.handle({"type": "pause"})
        engine.handle({"type": "inject", "speaker": "S1", "text": "ignored"})
        engine.handle({"type": "resume"})
        self.assertEqual(len(rec.events), 2)
        engine.shutdown()

    def test_barge_in(self):
        rec, engine = engine_with({"bargeIn": True, "bargeInWords": 3})
        engine.handle({"type": "speak", "id": "s1", "text": "This is a fairly long answer that keeps going for a while."})
        rec.wait_for(lambda ev: any(e["type"] == "speaking" for e in ev))
        engine.handle({"type": "inject", "speaker": "S1", "text": "fairly long answer that keeps"})  # own voice
        engine.handle({"type": "inject", "speaker": "S1", "text": "ok"})  # too short to interrupt
        engine.handle({"type": "inject", "speaker": "S2", "text": "Reiner stop right there"})
        types = rec.types()
        self.assertEqual(types, ["ready", "speaking", "segment", "interrupted", "segment"])
        self.assertEqual(rec.events[3]["by"], "voice")
        self.assertEqual(rec.events[4]["text"], "Reiner stop right there")
        engine.shutdown()

    def test_no_barge_in_by_default(self):
        rec, engine = engine_with({})
        engine.handle({"type": "speak", "id": "s1", "text": "Short reply here."})
        rec.wait_for(lambda ev: any(e["type"] == "speaking" for e in ev))
        engine.handle({"type": "inject", "speaker": "S2", "text": "Reiner stop right there"})
        rec.wait_for(lambda ev: any(e["type"] == "spoken" for e in ev))
        self.assertNotIn("interrupted", rec.types())
        engine.shutdown()

    def test_messages_before_start(self):
        rec = Recorder()
        engine = Engine(rec, fake=True)
        engine.handle({"type": "speak", "id": "x", "text": "hi"})
        self.assertEqual(rec.events[0]["type"], "error")
        self.assertFalse(rec.events[0]["fatal"])


class StdioTests(unittest.TestCase):
    def test_fake_process_round_trip(self):
        proc = subprocess.Popen(
            [sys.executable, "-m", "reiner_voice", "--fake"],
            cwd=ENGINE_DIR, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
        )
        msgs = [
            {"type": "start", "config": {"bargeIn": False}},
            {"type": "inject", "speaker": "S1", "text": "hello there"},
            {"type": "speak", "id": "s1", "text": "Hi. How can I help?"},
        ]
        for m in msgs:
            proc.stdin.write((json.dumps(m) + "\n").encode())
        proc.stdin.write(b"garbage\n")
        proc.stdin.flush()
        events = []
        deadline = time.monotonic() + 10
        while time.monotonic() < deadline:
            line = proc.stdout.readline()
            if not line:
                break
            events.append(json.loads(line))
            if events[-1].get("type") == "spoken":
                break
        proc.stdin.write(b'{"type":"shutdown"}\n')
        proc.stdin.flush()
        self.assertEqual(proc.wait(timeout=10), 0)
        proc.stdin.close()
        proc.stdout.close()
        proc.stderr.close()
        # The reader thread reports bad lines at once, so the error's position may vary.
        types = [e["type"] for e in events if e["type"] != "error"]
        self.assertEqual(types, ["ready", "segment", "speaking", "spoken"])
        self.assertTrue(any(e["type"] == "error" and not e["fatal"] for e in events))


if __name__ == "__main__":
    unittest.main()


class NoiseConfigTests(unittest.TestCase):
    def test_defaults_and_levels(self):
        from reiner_voice.config import parse_config

        cfg = parse_config({})
        self.assertEqual((cfg.noise.suppression, cfg.noise.vadThreshold, cfg.noise.gateDb, cfg.noise.minWords), (1, 0.5, None, 1))
        cfg = parse_config({"noise": {"suppression": "veryHigh", "vadThreshold": 0.7, "gateDb": -50, "minWords": 2}})
        self.assertEqual((cfg.noise.suppression, cfg.noise.vadThreshold, cfg.noise.gateDb, cfg.noise.minWords), (3, 0.7, -50.0, 2))
        self.assertIsNone(parse_config({"noise": {"suppression": "off"}}).noise.suppression)

    def test_rejects_bad_values(self):
        from reiner_voice.config import ConfigError, parse_config

        for bad in ({"suppression": "loud"}, {"vadThreshold": 1.5}, {"gateDb": 0}, {"minWords": 0}):
            with self.assertRaises(ConfigError):
                parse_config({"noise": bad})

    def test_gate_silences_quiet_frames(self):
        try:
            import numpy as np
        except ImportError:
            self.skipTest("numpy not installed")
        from reiner_voice.echo import NoiseFilter

        f = NoiseFilter(None, -40.0)
        quiet = np.full(160, 0.001, dtype=np.float32)  # about -60 dBFS
        loud = np.full(160, 0.1, dtype=np.float32)  # -20 dBFS
        out = f.process(np.concatenate([quiet, loud]))
        self.assertTrue(np.all(out[:160] == 0))
        self.assertTrue(np.allclose(out[160:], 0.1))
