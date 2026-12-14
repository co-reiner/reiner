/**
 * @file Tests the harness's "exclude" setting outside search: excluded files stay out of a whole pack and of
 * its change snapshot, a share_files call for one is refused with the reason, and share_folder leaves them out.
 * @see {@link ../docs/packs.md#pack-tools | File exchange: pack tools}
 */
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { extractToolCalls } from '@co-reiner/core';
import { describe, expect, it } from 'vitest';
import { exchangeOf, nl, setup } from './support.ts';

const call = (name: string, args: Record<string, unknown>) =>
  extractToolCalls(['```reiner-tool', JSON.stringify({ name, arguments: args }), '```'].join(nl));

async function project(messages = false) {
  const t = await setup(1, undefined, messages ? { textLimit: 10_000 } : undefined);
  for (const f of ['src/a.ts', 'a/b/c/secret.txt', 'a/b/c/deep/more.txt', 'a/b/keep.txt']) {
    await mkdir(path.dirname(path.join(t.root, f)), { recursive: true });
    await writeFile(path.join(t.root, f), f);
  }
  await writeFile(
    t.session.paths.configFile,
    JSON.stringify({ harnesses: { alpha: { exclude: ['a/b/c/'] } } }),
  );
  return t;
}

describe('exclude outside search', () => {
  it('keeps excluded files out of a whole pack', async () => {
    const t = await project();
    const transfer = exchangeOf(t.session);
    const pack = await transfer.pack();
    expect(pack.files.sort()).toEqual(['a/b/keep.txt', 'src/a.ts']);
  });

  it('refuses an excluded file asked for by name, with the reason', async () => {
    const t = await project(true);
    const result = await exchangeOf(t.session).runTools(
      call('share_files', { paths: ['a/b/c/secret.txt', 'src/a.ts'] }),
      'chat-1',
    );
    // Inside the JSON answer the setting's quotes are escaped.
    expect(result.prepared.prompt).toContain(
      'Refused: a/b/c/secret.txt (left out by the \\"exclude\\" setting)',
    );
    expect(result.prepared.prompt).not.toContain('File a/b/c/secret.txt:');
  });

  it('leaves excluded files out of share_folder', async () => {
    const t = await project();
    const result = await exchangeOf(t.session).runTools(call('share_folder', { path: 'a' }), 'chat-1', {
      confirm: async () => true,
    });
    expect(result.prepared.pack?.files).toEqual(['a/b/keep.txt']);
  });
});
