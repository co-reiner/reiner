/**
 * @file The conversation heard since the last message to the model, and when it is due: at once when
 * someone calls the model by name, otherwise (when following along) once enough has gathered and the room
 * pauses. What is heard while the model answers is marked, so the next message says so.
 * @see {@link ../docs/voice.md#when-the-conversation-goes-to-the-model | Voice mode: when the conversation goes to the model}
 */
import type { VoiceSettings } from './config.ts';
import { callsName } from './name.ts';
import type { CutOff, Segment } from './prompts.ts';

/** Fewer words than this are not worth a message of their own when following along. */
const MIN_WORDS = 8;
/** After a long silence, a short request (a name the speech model missed) is still worth sending. */
const MIN_WORDS_AFTER_SILENCE = 3;

/** What goes in one message: `quiet` when it went because the room fell silent, not because of the name. */
export interface Taken {
  segments: Segment[];
  addressed: boolean;
  quiet?: boolean;
  cutOff?: CutOff;
}

export interface Conversation {
  /** A final segment came in; `answering` while a turn runs. True when it calls the model by name. */
  add(segment: Segment, answering: boolean, now: number): boolean;
  /** A spoken answer was cut off; it goes with the next message. */
  cutOff(c: CutOff): void;
  /** Whether a message should go now. */
  due(now: number): boolean;
  /** Hand over what has gathered and start again. */
  take(): Taken;
  /** Put back what `take` gave, when it could not be sent after all. */
  restore(taken: Taken): void;
  /** Listening started now: a segment's `end` (seconds since then) gives when its speech ended. */
  begin(now: number): void;
  /** Forget everything (listening stopped). */
  clear(): void;
  pending(): number;
}

/** The longest a line arrives after its speech ended (the silence that ends it, labels, transcription). */
const MAX_LAG_MS = 2000;

/**
 * When a segment's speech ended, on the wall clock: listening's start plus the segment's end, never later
 * than its arrival, nor earlier than the longest lag allows (the engine's clock stops while paused).
 */
function speechEnded(segment: Segment, origin: number | undefined, now: number): number {
  if (origin === undefined) return now;
  return Math.min(now, Math.max(origin + segment.end * 1000, now - MAX_LAG_MS));
}

export function createConversation(settings: () => VoiceSettings): Conversation {
  let segments: Segment[] = [];
  let addressed = false;
  let quiet = false;
  let cut: CutOff | undefined;
  let first = 0;
  /** When the last speech heard ended (wall clock). */
  let last = 0;
  let origin: number | undefined;
  const words = () => segments.reduce((n, s) => n + s.text.split(/\s+/).filter(Boolean).length, 0);
  return {
    add(segment, answering, now) {
      if (!segment.text.trim()) return false;
      const { name, aliases } = settings();
      const calls = callsName(segment.text, name, aliases);
      if (segments.length === 0) first = now;
      last = speechEnded(segment, origin, now);
      segments.push(answering ? { ...segment, whileAnswering: true } : segment);
      if (calls) addressed = true;
      return calls;
    },
    cutOff(c) {
      cut = c;
    },
    due(now) {
      if (segments.length === 0) return false;
      // Called by name: go at the speaker's first pause, so "Reiner," and the request after it go together.
      const s = settings();
      // A gap in speaking this long, counted from when the last line's speech ended, counts as a pause.
      const paused = now - last >= s.pauseSeconds * 1000;
      if (addressed) return paused;
      if (!s.follow) return false;
      // A long silence: the room may be waiting for an answer (often a name the speech model missed).
      quiet = now - last >= s.followSilenceSeconds * 1000 && words() >= MIN_WORDS_AFTER_SILENCE;
      if (quiet) return true;
      return now - first >= s.followSeconds * 1000 && paused && words() >= MIN_WORDS;
    },
    take() {
      const taken: Taken = {
        segments,
        addressed,
        ...(quiet && !addressed ? { quiet: true } : {}),
        ...(cut ? { cutOff: cut } : {}),
      };
      quiet = false;
      segments = [];
      addressed = false;
      cut = undefined;
      return taken;
    },
    restore(taken) {
      segments = [...taken.segments, ...segments];
      addressed ||= taken.addressed;
      cut ??= taken.cutOff;
    },
    begin(now) {
      origin = now;
    },
    clear() {
      segments = [];
      addressed = false;
      cut = undefined;
    },
    pending: () => segments.length,
  };
}
