/**
 * @file Tests `list_files`: a small project listed whole; a large one never cut short, but answered with how
 * many pages there are and how to get them, each page saying which it is and how to get the next.
 * @see {@link ../../../docs/architecture/tool-protocol.md#tool-set | Tool protocol: tool set}
 */
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { extractToolCalls } from '../src/tools/protocol.ts';
import { answerSearchCall, type SearchCall } from '../src/tools/run.ts';
import { LIST_LIMIT } from '../src/transfer/share.ts';

const dirs: string[] = [];
afterEach(async () => {
  for (const d of dirs.splice(0))
    await rm(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

async function project(files: number): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), 'reiner-list-'));
  dirs.push(root);
  execFileSync('git', ['init', '-q'], { cwd: root, windowsHide: true });
  await Promise.all(
    Array.from({ length: files }, (_, i) =>
      writeFile(path.join(root, `f${String(i).padStart(4, '0')}.txt`), 'x'),
    ),
  );
  return root;
}

const listCall = (args: Record<string, unknown>) => {
  const block = ['```reiner-tool', JSON.stringify({ name: 'list_files', arguments: args }), '```'].join('\n');
  return extractToolCalls(block).calls[0] as SearchCall;
};

describe('list_files', () => {
  it('lists a small project whole', async () => {
    const root = await project(3);
    const answer = await answerSearchCall(root, listCall({}), {}, 'Copilot');
    expect(answer.lines).toEqual(['The files of my project (3): f0000.txt, f0001.txt, f0002.txt.']);
  });

  it('answers a large project with its pages, and gives each page with the way to the next', async () => {
    const root = await project(LIST_LIMIT * 2 + 5);
    const overview = (await answerSearchCall(root, listCall({}), {}, 'Copilot')).lines[0] ?? '';
    expect(overview).toBe(
      'My project has 805 files, too many to list in one answer. Get the list in 3 pages of 400 with list_files: {"name":"list_files","arguments":{"page":1}} for the first, up to page 3. To find particular files, glob is quicker.',
    );
    const first = (await answerSearchCall(root, listCall({ page: 1 }), {}, 'Copilot')).lines[0] ?? '';
    expect(first).toMatch(/^The files of my project, page 1 of 3 \(files 1–400 of 805\): f0000\.txt, /);
    expect(first).toMatch(/f0399\.txt\. Next: \{"name":"list_files","arguments":\{"page":2\}\}\.$/);
    // A page given as text is read as a number.
    const last = (await answerSearchCall(root, listCall({ page: '3' }), {}, 'Copilot')).lines[0] ?? '';
    expect(last).toBe(
      'The files of my project, page 3 of 3 (files 801–805 of 805): f0800.txt, f0801.txt, f0802.txt, f0803.txt, f0804.txt. This is the last page.',
    );
    // A tool the user turned off is never pointed at.
    const noGlob = (await answerSearchCall(root, listCall({}), {}, 'Copilot', ['glob'])).lines[0] ?? '';
    expect(noGlob).toContain('Get the list in 3 pages');
    expect(noGlob).not.toContain('glob');
    const noList = (await answerSearchCall(root, listCall({}), {}, 'Copilot', ['list_files'])).lines[0] ?? '';
    expect(noList).toBe(
      'My project has 805 files, too many to list in one answer. To find particular files, glob is quicker.',
    );
    const beyond = (await answerSearchCall(root, listCall({ page: 4 }), {}, 'Copilot')).lines[0];
    expect(beyond).toBe("My project's file list has 3 pages; there is no page 4.");
  }, 60_000);
});
