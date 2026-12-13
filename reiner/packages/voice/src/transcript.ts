/**
 * @file Voice mode's transcript (`/voice transcript on|off`): what the room said and what the model spoke, in
 * a Markdown file in the project's `.reiner/transcripts/`. One file per voice session (from `/voice start` to
 * `/voice stop`); turning it off stops the writing, and on again continues the same file. A pause does not
 * end the session.
 * @see {@link ../docs/voice.md#the-transcript | Voice mode: the transcript}
 */
import { appendFile, mkdir } from 'node:fs/promises';
import path from 'node:path';

export interface Transcript {
  /** Start or stop writing. Returns the file when on. */
  set(on: boolean): string | undefined;
  on(): boolean;
  /** The file this voice session writes to; undefined until it was first turned on. */
  file(): string | undefined;
  /** A line the room said. */
  heard(speaker: string, text: string): void;
  /** What the model spoke aloud. */
  spoke(name: string, text: string): void;
  /** The voice session ended: the transcript is off, and the next `on` starts a new file. */
  end(): void;
}

const two = (n: number) => String(n).padStart(2, '0');
const stamp = (d: Date) =>
  `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}-${two(d.getHours())}${two(d.getMinutes())}${two(d.getSeconds())}`;
const time = (d: Date) => `${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`;
const oneLine = (text: string) => text.replace(/\s*\r?\n\s*/g, ' ').trim();

/** A transcript in `<reinerDir>/transcripts/`; writes go out in order, and a write that fails is dropped. */
export function createTranscript(reinerDir: string, now: () => Date = () => new Date()): Transcript {
  const dir = path.join(reinerDir, 'transcripts');
  let on = false;
  let file: string | undefined;
  let queue: Promise<void> = Promise.resolve();
  const append = (text: string) => {
    const target = file;
    if (!target) return;
    queue = queue
      .then(() => mkdir(dir, { recursive: true }))
      .then(() => appendFile(target, text, 'utf8'))
      .catch(() => {});
  };
  const line = (who: string, text: string) => {
    if (on && text.trim()) append(`**${time(now())} ${who}:** ${oneLine(text)}\n\n`);
  };
  return {
    on: () => on,
    file: () => file,
    set(next) {
      if (next === on) return on ? file : undefined;
      const at = now();
      if (next && !file) {
        file = path.join(dir, `voice-${stamp(at)}.md`);
        append(`# Voice transcript, ${time(at)} ${stamp(at).slice(0, 10)}\n\n`);
      } else append(`_Transcript ${next ? 'on again' : 'off'} at ${time(at)}._\n\n`);
      on = next;
      return on ? file : undefined;
    },
    heard: (speaker, text) => line(speaker, text),
    spoke: (name, text) => line(name, text),
    end() {
      if (on && file) append(`_Voice mode stopped at ${time(now())}._\n`);
      file = undefined;
      on = false;
    },
  };
}
