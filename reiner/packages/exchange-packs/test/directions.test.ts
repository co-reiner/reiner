/**
 * @file Tests each direction of the exchange set on its own: a saved state from before reads as it did, an
 * override changes one direction only, and setting a mode clears the overrides.
 * @see {@link ../docs/packs.md#each-direction-on-its-own | File exchange: each direction on its own}
 */
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { exchangeOf, setup } from './support.ts';

describe('each direction on its own', () => {
  it('reads a saved state with only a mode as before, the signature included', async () => {
    const { session } = await setup(1, undefined, { textLimit: 10_000 });
    const transfer = exchangeOf(session);
    const file = path.join(session.paths.modulesDir, 'alpha', 'transfer.json');
    await transfer.setMode('messages');
    expect(JSON.parse(await readFile(file, 'utf8'))).not.toHaveProperty('outbound');
    expect(await transfer.directions()).toEqual({ outbound: 'text', inbound: 'diff', split: false });
    expect(await transfer.sendsText()).toBe(true);
    expect(await transfer.signature()).toMatch(/^messages\|index=/);
  });

  it('changes one direction with an override, and a mode sets both again', async () => {
    const { session } = await setup();
    const transfer = exchangeOf(session);
    await transfer.setMode('download');
    await transfer.setOutbound('text');
    expect(await transfer.directions()).toEqual({ outbound: 'text', inbound: 'download', split: true });
    expect(await transfer.sendsText()).toBe(true);
    // The reply instructions are the download mode's; the files section is the quoted-files one.
    const sections = (await transfer.sections()).map((s) => s.text).join('\n');
    expect(sections).toContain('provide them as a patch file with a download link');
    expect(sections).not.toContain('.zip.docx');
    expect(await transfer.signature()).toMatch(/^text\+download\|/);

    await transfer.setInbound('diff');
    expect(await transfer.directions()).toEqual({ outbound: 'text', inbound: 'diff', split: true });
    await expect(transfer.setInbound('messages')).rejects.toThrow(
      'no way for changes to come back called "messages"',
    );

    await transfer.setMode('diff');
    expect(await transfer.directions()).toEqual({ outbound: 'upload', inbound: 'diff', split: false });
  });

  it('drops an override the harness no longer offers', async () => {
    const { session } = await setup();
    const transfer = exchangeOf(session);
    await transfer.setMode('diff');
    const file = path.join(session.paths.modulesDir, 'alpha', 'transfer.json');
    const saved = JSON.parse(await readFile(file, 'utf8'));
    await writeFile(file, JSON.stringify({ ...saved, inbound: 'onedrive', outbound: 'carrier-pigeon' }));
    expect(await transfer.directions()).toEqual({ outbound: 'upload', inbound: 'diff', split: false });
  });
});
