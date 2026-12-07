/**
 * @file Tests the limits on a whole-project pack (`share_project`): over `packMaxFiles` or `packMaxMB` nothing
 * is packed or asked, and the model is pointed at the listing tools that are on; within them it packs.
 * @see {@link ../docs/packs.md#pack-tools | File exchange: pack tools}
 */
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { extractToolCalls } from '@co-reiner/core';
import { describe, expect, it } from 'vitest';
import { exchangeOf, nl, setup } from './support.ts';

const askProject = extractToolCalls(
  ['```reiner-tool', '{"name":"share_project","arguments":{}}', '```'].join(nl),
);

/** Set the harness's settings in the project's config. */
async function settings(configFile: string, values: Record<string, unknown>): Promise<void> {
  const text = await readFile(configFile, 'utf8').catch(() => '');
  const config = text ? JSON.parse(text) : {};
  config.harnesses = { alpha: { ...(config.harnesses?.alpha ?? {}), ...values } };
  await writeFile(configFile, JSON.stringify(config));
}

describe('limits on a whole-project pack', () => {
  it('refuses a project over packMaxFiles without asking, and points at the listing tools', async () => {
    const { session, root } = await setup();
    for (const f of ['a.txt', 'b.txt', 'c.txt']) await writeFile(path.join(root, f), f);
    await settings(session.paths.configFile, { packMaxFiles: 2 });
    const asked: string[] = [];
    const result = await exchangeOf(session).runTools(askProject, 'chat-1', {
      confirm: async (q) => {
        asked.push(q);
        return true;
      },
    });
    expect(asked).toEqual([]);
    expect(result.prepared.pack).toBeUndefined();
    expect(result.prepared.prompt).toContain(
      'not packed: the project has 3 files, more than the 2 a pack may hold. Find what you need with list_folders and list_files, then ask for those files with share_files.',
    );
    expect(result.summary.join(' ')).toContain('Raise "packMaxFiles"');
  });

  it('refuses a project over packMaxMB', async () => {
    const { session, root } = await setup();
    await writeFile(path.join(root, 'big.bin'), Buffer.alloc(700 * 1024));
    await settings(session.paths.configFile, { packMaxMB: 0.5 });
    const result = await exchangeOf(session).runTools(askProject, 'chat-1', { confirm: async () => true });
    expect(result.prepared.prompt).toContain('more than 0.5 MB of files, the most a pack may hold');
    expect(result.summary.join(' ')).toContain('Raise "packMaxMB"');
  });

  it('packs a project within the limits', async () => {
    const { session, root } = await setup();
    await writeFile(path.join(root, 'a.txt'), 'A');
    await settings(session.paths.configFile, { packMaxFiles: 10, packMaxMB: 1 });
    const result = await exchangeOf(session).runTools(askProject, 'chat-1', { confirm: async () => true });
    expect(result.prepared.pack?.files).toContain('a.txt');
  });
});
