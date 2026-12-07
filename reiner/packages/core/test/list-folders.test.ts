/**
 * @file Tests `list_folders`: folders from the project root or a start folder, one level or deeper, with file
 * counts, never a folder git ignores, and a start folder outside the project refused.
 * @see {@link ../../../docs/architecture/tool-protocol.md#tool-set | Tool protocol: tool set}
 */
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { extractToolCalls } from '../src/tools/protocol.ts';
import { answerSearchCall, type SearchCall } from '../src/tools/run.ts';

const dirs: string[] = [];
afterEach(async () => {
  for (const d of dirs.splice(0))
    await rm(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

async function project(): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), 'reiner-folders-'));
  dirs.push(root);
  execFileSync('git', ['init', '-q'], { cwd: root, windowsHide: true });
  for (const f of [
    'README.md',
    'src/a.ts',
    'src/b.ts',
    'src/ui/c.tsx',
    'src/ui/forms/d.tsx',
    'docs/x.md',
    'build/out.js',
  ]) {
    await mkdir(path.dirname(path.join(root, f)), { recursive: true });
    await writeFile(path.join(root, f), 'x');
  }
  await writeFile(path.join(root, '.gitignore'), 'build/\n');
  return root;
}

const call = (args: Record<string, unknown>) => {
  const block = ['```reiner-tool', JSON.stringify({ name: 'list_folders', arguments: args }), '```'].join(
    '\n',
  );
  return extractToolCalls(block).calls[0] as SearchCall;
};
const list = async (root: string, args: Record<string, unknown>) =>
  (await answerSearchCall(root, call(args), {}, 'Copilot')).lines.join('\n');

describe('list_folders', () => {
  it('lists the folders one level below the project root by default, never an ignored one', async () => {
    const root = await project();
    expect(await list(root, {})).toBe(
      '2 folders under the project root, depth 1: the project root itself holds 2 files.\ndocs/ (1 file)\nsrc/ (4 files)',
    );
  });

  it('starts in a folder and goes deeper when asked', async () => {
    const root = await project();
    expect(await list(root, { path: 'src', depth: 2 })).toBe(
      '2 folders under src, depth 2: src itself holds 2 files.\nsrc/ui/ (2 files)\nsrc/ui/forms/ (1 file)',
    );
    expect(await list(root, { path: './src/ui/', depth: '1' })).toBe(
      '1 folder under src/ui, depth 1: src/ui itself holds 1 file.\nsrc/ui/forms/ (1 file)',
    );
  });

  it('says so for a folder with no files or none below, and refuses one outside the project', async () => {
    const root = await project();
    expect(await list(root, { path: 'build' })).toBe('No folder build with files in the project.');
    expect(await list(root, { path: 'docs' })).toBe('No folders under docs. docs itself holds 1 file.');
    expect(await list(root, { path: '../elsewhere' })).toBe(
      'Use a folder inside the project, relative to its root: ../elsewhere',
    );
  });
});
