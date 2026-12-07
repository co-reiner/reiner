/**
 * @file Tests stopping a pack with Esc: packing ends between files with `Stopped` and writes nothing, and a
 * tool run's stop check reaches the pack `share_project` makes.
 * @see {@link ../docs/packs.md#pack-tools | File exchange: pack tools}
 */
import { existsSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { extractToolCalls, Stopped } from '@co-reiner/core';
import { describe, expect, it } from 'vitest';
import { packProject } from '../src/pack.ts';
import { exchangeOf, nl, setup } from './support.ts';

describe('stopping a pack', () => {
  it('ends between files and writes no pack', async () => {
    const { root } = await setup();
    for (const f of ['a.txt', 'b.txt', 'c.txt']) await writeFile(path.join(root, f), f);
    const outDir = path.join(root, '.reiner', 'outgoing');
    let checks = 0;
    // Stops once a file has been read.
    const stopped = () => ++checks > 2;
    await expect(packProject({ root, outDir, index: false, stopped })).rejects.toBeInstanceOf(Stopped);
    expect(existsSync(path.join(outDir, `${path.basename(root)}.zip.docx`))).toBe(false);
  });

  it('stops the pack share_project makes when the user pressed Esc', async () => {
    const { session, root } = await setup();
    await writeFile(path.join(root, 'a.txt'), 'A');
    const call = extractToolCalls(
      ['```reiner-tool', '{"name":"share_project","arguments":{}}', '```'].join(nl),
    );
    await expect(
      exchangeOf(session).runTools(call, 'chat-1', { confirm: async () => true, stopped: () => true }),
    ).rejects.toBeInstanceOf(Stopped);
  });
});
