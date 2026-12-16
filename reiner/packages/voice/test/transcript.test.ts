/**
 * @file Tests the voice transcript: written only while on, one file per voice session, a new one after a stop.
 * @see {@link ../docs/voice.md#the-transcript | Voice mode: the transcript}
 */
import { mkdtemp, readdir, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createTranscript } from '../src/transcript.ts';

const settle = () => new Promise((r) => setTimeout(r, 50));

describe('voice transcript', () => {
  it('writes only while on, keeps one file per voice session, and starts a new one after a stop', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'reiner-transcript-'));
    let t = new Date(2026, 11, 1, 10, 0, 0).getTime();
    const now = () => {
      t += 1000;
      return new Date(t);
    };
    const tr = createTranscript(dir, now);

    tr.heard('S1', 'not written: it is off');
    const file = tr.set(true);
    expect(file).toBe(path.join(dir, 'transcripts', 'voice-2026-12-01-100001.md'));
    tr.heard('S1', 'Reiner, can you\nhear me?');
    tr.spoke('Reiner', 'Yes.');
    tr.set(false);
    tr.heard('S2', 'not written: off again');
    expect(tr.set(true)).toBe(file);
    tr.heard('S2', 'back on');
    tr.end();
    expect(tr.on()).toBe(false);
    await settle();

    const text = await readFile(file as string, 'utf8');
    expect(text).toContain('**10:00:02 S1:** Reiner, can you hear me?');
    expect(text).toContain('**10:00:03 Reiner:** Yes.');
    expect(text).toContain('_Transcript off at 10:00:04._');
    expect(text).toContain('_Transcript on again at 10:00:05._');
    expect(text).toContain('S2:** back on');
    expect(text).not.toContain('not written');
    expect(text).toContain('_Voice mode stopped at');

    expect(tr.set(true)).not.toBe(file);
    await settle();
    expect(await readdir(path.join(dir, 'transcripts'))).toHaveLength(2);
  });
});
