/**
 * @file Tests writing a plugin's default settings into a config file: missing ones go in with a comment, the
 * user's values and comments stay, an object setting gets only its missing keys, and a second run adds nothing.
 * @see {@link ../../../docs/architecture/project-config.md#plugin-defaults | Project configuration: plugin defaults}
 */
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parse } from 'jsonc-parser';
import { afterEach, describe, expect, it } from 'vitest';
import { addConfigDefaults } from '../src/config-defaults.ts';

const DEFAULTS = [
  { key: 'name', value: 'Assistant', comment: 'What the room calls the model.' },
  { key: 'captions', value: { on: false, lines: 1 }, comment: 'Captions above the prompt.' },
  { key: 'follow', value: true, comment: 'Follow along.' },
];

const dirs: string[] = [];
afterEach(async () => {
  for (const d of dirs.splice(0))
    await rm(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

describe('addConfigDefaults', () => {
  it('adds what is missing with comments and keeps what the user set', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'reiner-defaults-'));
    dirs.push(dir);
    const file = path.join(dir, 'config.jsonc');
    await writeFile(
      file,
      '// my project\n{\n  "browser": { "headless": false },\n  "voice": {\n    // mine\n    "captions": { "on": true }\n  }\n}\n',
    );
    const added = await addConfigDefaults(file, ['voice'], DEFAULTS);
    expect(added).toEqual(['name', 'captions.lines', 'follow']);
    const text = await readFile(file, 'utf8');
    expect(text).toContain('// my project');
    expect(text).toContain('// mine');
    expect(text).toMatch(/\n {4}\/\/ What the room calls the model\.\n {4}"name": "Assistant"/);
    expect(text).toMatch(/\n {4}\/\/ Follow along\.\n {4}"follow": true/);
    expect(parse(text)).toEqual({
      browser: { headless: false },
      voice: { captions: { on: true, lines: 1 }, name: 'Assistant', follow: true },
    });
    expect(await addConfigDefaults(file, ['voice'], DEFAULTS)).toEqual([]);
  });

  it('creates the file and the block when there are none', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'reiner-defaults-'));
    dirs.push(dir);
    const file = path.join(dir, '.reiner', 'config.jsonc');
    expect(await addConfigDefaults(file, ['voice'], DEFAULTS)).toEqual(['name', 'captions', 'follow']);
    expect(parse(await readFile(file, 'utf8'))).toEqual({
      voice: { name: 'Assistant', captions: { on: false, lines: 1 }, follow: true },
    });
  });
});
