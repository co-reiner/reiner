/**
 * @file Voice mode's log, one file a day in the project's `.reiner/logs/` (`voice-YYYY-MM-DD.log`): every
 * line the room said, each message sent to the model, the engine's progress and errors, and the engine's
 * own output, so a session that did not work can be looked at afterwards.
 * @see {@link ../docs/voice.md#the-log | Voice mode: the log}
 */
import { appendFile, mkdir } from 'node:fs/promises';
import path from 'node:path';

export interface VoiceLog {
  /** Add a line: when, what kind (`heard`, `sent`, `status`, `engine`…) and the text. */
  write(kind: string, text: string): void;
  /** The file today's lines go to. */
  file(): string;
}

const two = (n: number) => String(n).padStart(2, '0');
const day = (d: Date) => `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
const time = (d: Date) => `${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`;

/** A log in `<reinerDir>/logs/`; writes go out in order, and a write that fails is dropped. */
export function createVoiceLog(reinerDir: string, now: () => Date = () => new Date()): VoiceLog {
  const dir = path.join(reinerDir, 'logs');
  let queue: Promise<void> = mkdir(dir, { recursive: true }).then(
    () => {},
    () => {},
  );
  const file = () => path.join(dir, `voice-${day(now())}.log`);
  return {
    file,
    write(kind, text) {
      const at = now();
      // Multi-line text (a message to the model) is indented under its first line.
      const body = text.replace(/\r?\n/g, '\n    ');
      const line = `${time(at)} ${kind.padEnd(7)} ${body}\n`;
      const target = path.join(dir, `voice-${day(at)}.log`);
      queue = queue.then(() => appendFile(target, line, 'utf8')).catch(() => {});
    },
  };
}
