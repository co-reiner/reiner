/**
 * @file Tests applying a diff that does not fit as it is: a file with CRLF line ends and a patch with LF, and a
 * patch whose outer context line was made up (a model's `// pad`), each applied with a note saying how; and a
 * patch whose removed lines are wrong, which still fails and changes nothing.
 * @see {@link ../../../docs/architecture/file-exchange.md#applying-changes | File exchange: applying changes}
 */
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { applyDiff } from '../src/transfer/apply.ts';

const nl = '\n';
const README = [
  '# Tool',
  '',
  '## Included rules',
  '',
  '- `LEX-SCS-001`: malformed YAML.',
  '- `LEX-SCS-002`: duplicate names.',
  '',
  '## Usage',
  '',
];

async function project(text: string): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), 'reiner-retry-'));
  execFileSync('git', ['init', '-q'], { cwd: root, windowsHide: true });
  execFileSync('git', ['config', 'core.autocrlf', 'false'], { cwd: root, windowsHide: true });
  await writeFile(path.join(root, 'README.md'), text);
  return root;
}

const patch = (context: string[]) =>
  [
    'diff --git a/README.md b/README.md',
    '--- a/README.md',
    '+++ b/README.md',
    '@@ -2,6 +2,6 @@',
    ...context,
    '-- `LEX-SCS-001`: malformed YAML.',
    '-- `LEX-SCS-002`: duplicate names.',
    '+- `SCS-YAML`: malformed YAML.',
    '+- `SCS-NAMES`: duplicate names.',
    ' ',
    ' ## Usage',
    '',
  ].join(nl);

describe('applying a diff that does not fit as it is', () => {
  it('fits a CRLF file with an LF patch, ignoring whitespace in context', async () => {
    const root = await project(README.join('\r\n'));
    const notes: string[] = [];
    await applyDiff(
      root,
      patch(['', ' ## Included rules', ' ']),
      async () => {},
      (n) => notes.push(n),
    );
    expect(await readFile(path.join(root, 'README.md'), 'utf8')).toContain('`SCS-YAML`');
    expect(notes).toEqual([
      'Applied ignoring whitespace in its context lines (line endings or spaces differed).',
    ]);
  });

  it('fits a patch whose outer context line was made up, with relaxed context', async () => {
    const root = await project(README.join(nl));
    const notes: string[] = [];
    await applyDiff(
      root,
      patch([' // pad', ' ## Included rules', ' ']),
      async () => {},
      (n) => notes.push(n),
    );
    expect(await readFile(path.join(root, 'README.md'), 'utf8')).toContain('`SCS-NAMES`');
    expect(notes[0]).toMatch(/^Applied with relaxed context/);
  });

  it('applies a patch that fits as it is without a note', async () => {
    const root = await project(README.join(nl));
    const notes: string[] = [];
    await applyDiff(
      root,
      patch(['', ' ## Included rules', ' ']),
      async () => {},
      (n) => notes.push(n),
    );
    expect(notes).toEqual([]);
  });

  it('still fails, changing nothing, when the lines it removes are not in the file', async () => {
    const text = README.join(nl).replace('malformed YAML', 'broken YAML');
    const root = await project(text);
    await expect(applyDiff(root, patch(['', ' ## Included rules', ' ']), async () => {})).rejects.toThrow(
      /patch does not apply|patch failed/,
    );
    expect(await readFile(path.join(root, 'README.md'), 'utf8')).toBe(text);
  });
});
