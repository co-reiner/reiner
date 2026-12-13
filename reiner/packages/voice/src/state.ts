/**
 * @file Voice mode's states and its badge on the status line, with a level meter that shows whether the
 * microphone hears anything.
 * @see {@link ../docs/voice.md#using-it | Voice mode: using it}
 */

/** Off; loading the models; listening; speaking (Esc stops it). */
export type VoiceState = 'off' | 'loading' | 'listening' | 'speaking';

/** The microphone's latest level: loudest dBFS over the last moment, and when it came. */
export interface Level {
  db: number;
  at: number;
}

/** Louder than this counts as someone talking near the microphone. */
export const HEARING_DB = -45;
/** A level older than this is stale (the engine stopped sending): no meter. */
const STALE_MS = 2000;
const BARS = ['▁', '▂', '▃', '▄', '▅', '▆', '▇'];

/** A meter from silence (-70 dBFS) to loud (-10): one block character, or none for silence. */
export function meter(db: number): string {
  const i = Math.round(((db + 70) / 60) * (BARS.length - 1));
  return i < 0 ? '' : (BARS[Math.min(i, BARS.length - 1)] ?? '');
}

/** A progress line cut to fit the status line, keeping its end (the time so far) in view. */
function short(text: string): string {
  if (text.length <= 70) return text;
  const tail = /\s\([^)]*\)$/.exec(text)?.[0] ?? '';
  return `${text.slice(0, 69 - tail.length).trimEnd()}…${tail}`;
}

export interface BadgeInput {
  state: VoiceState;
  name: string;
  progress?: string | undefined;
  paused?: boolean;
  level?: Level | undefined;
  now?: number;
}

/** The status line's few words, or nothing while off. */
export function badge(b: BadgeInput): { text: string; warn?: boolean } | undefined {
  if (b.state === 'off') return undefined;
  // While loading, the engine's latest step and its time so far ("Loading NeMo… (1:20)").
  if (b.state === 'loading') return { text: b.progress ? `voice: ${short(b.progress)}` : 'voice: loading' };
  if (b.state === 'speaking') return { text: 'voice: speaking (Esc stops)' };
  if (b.paused) return { text: 'voice: paused (/voice resume)' };
  const level = b.level && (b.now ?? Date.now()) - b.level.at < STALE_MS ? b.level : undefined;
  if (!level) return { text: `🎙 listening for ${b.name}` };
  const hearing = level.db > HEARING_DB;
  return {
    text: `🎙 ${hearing ? 'hearing' : 'listening for'} ${hearing ? '' : `${b.name} `}${meter(level.db)}`.trimEnd(),
  };
}
