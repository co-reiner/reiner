/**
 * @file Tests narrowing a search to a glob's fixed start: which folder or file git is asked for, and that the
 * answers are the same as searching the whole project (a name with no "/" still matches in any folder).
 * @see {@link ../../../docs/architecture/file-exchange.md#tools | File exchange: tools}
 */
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { globStart } from '../src/tools/glob.ts';
import { globFiles, grepFiles } from '../src/tools/search.ts';

describe('a glob fixed start', () => {
  it('is the folder before the first wildcard, the path itself without one, and nothing for a bare name', () => {
    expect(globStart('src/**/*.ts')).toBe('src');
    expect(globStart('./tools/scs-governance/package.json')).toBe('tools/scs-governance/package.json');
    expect(globStart('fixtures/')).toBe('fixtures');
    expect(globStart('src\\ui\\*.tsx')).toBe('src/ui');
    expect(globStart('*.ts')).toBe('');
    expect(globStart('**/x.ts')).toBe('');
    expect(globStart('package.json')).toBe('');
  });
});

describe('searching under a glob fixed start', () => {
  async function project(): Promise<string> {
    const root = await mkdtemp(path.join(os.tmpdir(), 'reiner-start-'));
    execFileSync('git', ['init', '-q'], { cwd: root, windowsHide: true });
    for (const f of ['package.json', 'tools/scs-governance/package.json', 'src/a.ts', 'src/ui/b.ts']) {
      await mkdir(path.dirname(path.join(root, f)), { recursive: true });
      await writeFile(path.join(root, f), '{\n  "name": "x"\n}\n');
    }
    return root;
  }

  it('finds an untracked file by its path, and a bare name in every folder', async () => {
    const root = await project();
    const one = await grepFiles(root, '\\S', { glob: 'tools/scs-governance/package.json' });
    expect(one.files).toBe(1);
    expect(one.total).toBe(3);
    expect(one.stopped).toBeUndefined();
    expect((await globFiles(root, 'package.json')).files.sort()).toEqual([
      'package.json',
      'tools/scs-governance/package.json',
    ]);
    expect((await globFiles(root, 'src/**/*.ts')).files.sort()).toEqual(['src/a.ts', 'src/ui/b.ts']);
    expect((await globFiles(root, '../outside/*')).files).toEqual([]);
    // Globs ignore case, and so does the narrowed listing.
    expect((await globFiles(root, 'SRC/**/*.ts')).files.sort()).toEqual(['src/a.ts', 'src/ui/b.ts']);
    expect((await grepFiles(root, 'name', { glob: 'TOOLS/scs-governance/PACKAGE.json' })).files).toBe(1);
  });
});
