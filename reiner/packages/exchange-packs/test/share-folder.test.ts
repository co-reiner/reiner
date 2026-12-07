/**
 * @file Tests `share_folder`: one folder's shareable files in a pack after a yes (ignored files left out), the
 * one-off question where packs are not uploaded, a no pointing at the other tools, the pack limits, and a
 * folder outside the project.
 * @see {@link ../docs/packs.md#pack-tools | File exchange: pack tools}
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { extractToolCalls } from '@co-reiner/core';
import { describe, expect, it } from 'vitest';
import { exchangeOf, nl, setup } from './support.ts';

const askFolder = (args: Record<string, unknown>) =>
  extractToolCalls(
    ['```reiner-tool', JSON.stringify({ name: 'share_folder', arguments: args }), '```'].join(nl),
  );

async function project(messages = false) {
  const t = await setup(1, undefined, messages ? { textLimit: 10_000 } : undefined);
  await mkdir(path.join(t.root, 'src', 'ui'), { recursive: true });
  await writeFile(path.join(t.root, 'src', 'a.ts'), 'a');
  await writeFile(path.join(t.root, 'src', 'ui', 'b.tsx'), 'b');
  await writeFile(path.join(t.root, 'src', '.env'), 'SECRET=1');
  await writeFile(path.join(t.root, 'README.md'), 'r');
  await writeFile(path.join(t.root, '.gitignore'), 'src/.env\n');
  const asked: string[] = [];
  const run = (args: Record<string, unknown>, yes = true) =>
    exchangeOf(t.session).runTools(askFolder(args), 'chat-1', {
      confirm: async (q) => {
        asked.push(q);
        return yes;
      },
    });
  return { ...t, run, asked };
}

describe('share_folder', () => {
  it('packs one folder after a yes, leaving out what git ignores', async () => {
    const t = await project();
    const result = await t.run({ path: 'src', reason: 'the UI' });
    expect(t.asked).toEqual([
      'Alpha Harness asks for the folder src (2 files) (the UI). Pack and upload it?',
    ]);
    expect(result.prepared.pack?.files.sort()).toEqual(['src/a.ts', 'src/ui/b.tsx']);
    expect(result.prepared.attachments).toHaveLength(1);
    expect(result.prepared.prompt).toContain(
      'a pack with the folder src (2 files), paths relative to the project root.',
    );
  });

  it('where packs are not uploaded, asks to upload this one, and on a no points at the other tools', async () => {
    const t = await project(true);
    const result = await t.run({ path: './src/ui/' }, false);
    expect(t.asked[0]).toBe(
      'Alpha Harness asks for the folder src/ui (1 file). Packs are not uploaded in this project (files go quoted in messages). Upload this folder once as a pack?',
    );
    expect(result.prepared.pack).toBeUndefined();
    expect(result.prepared.prompt).toContain(
      'the user declined to upload the folder src/ui; nothing attached. Find what you need with list_folders, list_files, glob and grep, then ask for those files with share_files.',
    );
  });

  it('uploads the folder once where packs are not uploaded, after a yes', async () => {
    const t = await project(true);
    const result = await t.run({ path: 'src' });
    expect(result.prepared.pack?.files).toContain('src/a.ts');
    expect(result.prepared.attachments).toHaveLength(1);
  });

  it('keeps to the pack limits, and refuses a folder outside the project or with nothing to share', async () => {
    const t = await project();
    const config = JSON.parse((await readFile(t.session.paths.configFile, 'utf8').catch(() => '')) || '{}');
    config.harnesses = { alpha: { packMaxFiles: 1 } };
    await writeFile(t.session.paths.configFile, JSON.stringify(config));
    expect((await t.run({ path: 'src' })).prepared.prompt).toContain(
      'not packed: the folder src has 2 files, more than the 1 a pack may hold.',
    );
    expect((await t.run({ path: '../outside' })).prepared.prompt).toContain(
      'not shared: Use a folder inside the project, relative to its root: ../outside',
    );
    expect((await t.run({ path: 'nothing-here' })).prepared.prompt).toContain(
      'not shared: no folder nothing-here',
    );
    expect(t.asked).toEqual([]);
  });
});
