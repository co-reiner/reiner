/**
 * @file Tests what `/voice` refuses to save and what the package ships: a name or a voice the settings would
 * reject, a Python too old for the engine, and compiled Python files kept out of npm.
 * @see {@link ../docs/voice.md#commands | Voice mode: commands}
 * @see {@link ../docs/voice.md#installing | Voice mode: installing}
 */
import { readFile } from 'node:fs/promises';
import type { PluginCommandHost } from '@co-reiner/core';
import { describe, expect, it } from 'vitest';
import { voiceCommand } from '../src/command.ts';
import { readVoiceSettings } from '../src/config.ts';
import { pythonFits } from '../src/install.ts';
import { setup } from './voice-setup.ts';

/** Run `/voice <args>` against the stand-in session; what it printed. */
async function voice(...args: string[]): Promise<string[]> {
  const t = setup();
  const printed: string[] = [];
  const host = {
    print: (e: { text?: string }) => void printed.push(e.text ?? ''),
  } as unknown as PluginCommandHost;
  await voiceCommand.run(t.session, host, args);
  return printed;
}

describe('/voice', () => {
  it('refuses a name or a voice the settings would reject, before saving it', async () => {
    const long = 'N'.repeat(31);
    expect(() => readVoiceSettings({ voice: { name: long } })).toThrow();
    expect(await voice('name', long)).toEqual(['A name is 2 to 30 characters.']);
    expect(await voice('name', 'R')).toEqual(['A name is 2 to 30 characters.']);
    expect(() => readVoiceSettings({ voice: { speaker: 'a' } })).toThrow();
    expect(await voice('speaker', 'a')).toEqual(['Give a Kokoro voice name, e.g. /voice speaker bf_emma.']);
  });
});

describe('the voice engine', () => {
  it('takes only a Python whose tarfile has the data filter', () => {
    for (const v of ['3.12.0', '3.12.7', '3.11.4', '3.11.9', '3.10.12', '3.10.14'])
      expect(pythonFits(v)).toBe(true);
    for (const v of ['3.11.3', '3.10.11', '3.10.0', '3.9.18', '3.13.1', '3.12', 'Python']) {
      expect(pythonFits(v)).toBe(false);
    }
  });

  it('keeps compiled Python files out of the npm package', async () => {
    const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
    // pnpm pack ignores "!" entries under a listed folder, so the engine is listed by its .py files, never
    // as the whole folder (which would ship a local __pycache__).
    expect(pkg.files).toContain('engine/reiner_voice/*.py');
    expect(pkg.files).not.toContain('engine/reiner_voice');
  });
});
