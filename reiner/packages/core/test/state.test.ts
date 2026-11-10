/**
 * @file Tests for a module's JSON state files: writes of one file that overlap do not share a draft.
 * @see {@link ../../../docs/architecture/project-config.md#layout | Project configuration: layout}
 */
import { mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { readState, writeState } from '../src/index.ts';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

describe('writeState', () => {
  it('keeps overlapping writes of one file apart, and leaves no draft behind', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'reiner-state-'));
    dirs.push(dir);
    const writes = Array.from({ length: 20 }, (_, n) => writeState(dir, 'transfer', { n }));
    const failed = (await Promise.allSettled(writes)).filter((r) => r.status === 'rejected');
    // With one shared draft, the second move found no file (ENOENT). Windows may still refuse a move
    // over a file that is being replaced at that moment, which is another matter.
    expect(failed.map((r) => (r.reason as NodeJS.ErrnoException).code)).not.toContain('ENOENT');
    expect((await readState<{ n: number }>(dir, 'transfer'))?.n).toBeTypeOf('number');
    expect(readdirSync(dir)).toEqual(['transfer.json']);
  });

  it('removes its draft when the write cannot be finished', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'reiner-state-'));
    dirs.push(dir);
    // A folder where the file should be: the draft is written, and cannot be moved over it.
    mkdirSync(path.join(dir, 'bad.json'));
    await expect(writeState(dir, 'bad', { n: 1 })).rejects.toThrow();
    expect(readdirSync(dir)).toEqual(['bad.json']);
  });
});
