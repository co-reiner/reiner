/**
 * @file Tests plugins added on demand: a local folder is registered and loaded, can be turned off and on,
 * and one that does not load is reported and skipped instead of stopping Reiner.
 * @see {@link ../../../docs/architecture/plugins.md#adding-a-plugin | Plugins: adding a plugin}
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { runPluginCommand } from '../src/plugin-command.ts';
import {
  addPlugin,
  exportTarget,
  isPathSpec,
  loadAdded,
  packageFor,
  readAdded,
  setPluginEnabled,
} from '../src/plugin-store.ts';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

const temp = () => {
  const d = mkdtempSync(path.join(os.tmpdir(), 'reiner-plugins-'));
  dirs.push(d);
  return d;
};

/** A plugin package in a folder, exporting `plugin` (or something else when `broken`). */
function pluginFolder(name: string, broken = false, unscoped = false): string {
  const dir = path.join(temp(), name);
  mkdirSync(dir);
  writeFileSync(
    path.join(dir, 'package.json'),
    JSON.stringify({
      name: unscoped ? name : `@test/${name}`,
      type: 'module',
      exports: { '.': './index.js' },
    }),
  );
  writeFileSync(
    path.join(dir, 'index.js'),
    broken ? 'export const nothing = 1;\n' : `export const plugin = { id: '${name}', start: () => ({}) };\n`,
  );
  return dir;
}

describe('plugins added on demand', () => {
  it('names Reiner plugins by their short name', () => {
    expect(packageFor('voice')).toBe('@co-reiner/voice');
    expect(packageFor('@someone/thing')).toBe('@someone/thing');
  });

  it('registers a folder as it is, loads it, and turns it off and on', async () => {
    const store = temp();
    expect(await addPlugin(pluginFolder('echo'), store)).toBe('@test/echo');
    expect(await readAdded(store)).toMatchObject([{ package: '@test/echo', enabled: true }]);
    const loaded = await loadAdded(() => {}, store);
    expect(loaded.map((p) => p.id)).toEqual(['echo']);
    expect(await setPluginEnabled('@test/echo', false, store)).toBe('@test/echo');
    expect(await loadAdded(() => {}, store)).toEqual([]);
    expect(await setPluginEnabled('@test/missing', true, store)).toBeUndefined();
  });

  it('turns a folder plugin with an unscoped name off and on by that name', async () => {
    const store = temp();
    expect(await addPlugin(pluginFolder('my-plugin', false, true), store)).toBe('my-plugin');
    expect(await setPluginEnabled('my-plugin', false, store)).toBe('my-plugin');
    expect(await readAdded(store)).toMatchObject([{ package: 'my-plugin', enabled: false }]);
    expect(await setPluginEnabled('my-plugin', true, store)).toBe('my-plugin');
  });

  it('reports a plugin that does not load and goes on without it', async () => {
    const store = temp();
    await addPlugin(pluginFolder('broken', true), store);
    await addPlugin(pluginFolder('fine'), store);
    const warnings: string[] = [];
    const loaded = await loadAdded((w) => warnings.push(w), store);
    expect(loaded.map((p) => p.id)).toEqual(['fine']);
    expect(warnings[0]).toContain('@test/broken did not load: it exports no plugin');
  });

  it('takes a bare or scoped name for a package, and only a path for a folder', async () => {
    for (const name of ['voice', '@co-reiner/voice', '@someone/thing']) expect(isPathSpec(name)).toBe(false);
    for (const p of ['./voice', '../x', '~/x', '/opt/x', 'C:\\My Projects\\x', 'plugins/voice', '.']) {
      expect(isPathSpec(p)).toBe(true);
    }
    await expect(addPlugin(path.join(temp(), 'missing'), temp())).rejects.toThrow('is not a folder');
  });

  it('finds the entry file under nested export conditions', () => {
    expect(exportTarget('./a.js')).toBe('./a.js');
    expect(exportTarget({ import: { types: './a.d.ts', default: './a.js' }, require: './a.cjs' })).toBe(
      './a.js',
    );
    expect(exportTarget({ require: './a.cjs', default: { node: './n.js' } })).toBe('./n.js');
    expect(exportTarget({ require: './a.cjs' })).toBeUndefined();
  });

  it('takes the rest of the line as the folder to add, quotes stripped', async () => {
    const folder = path.join(temp(), 'my plugin');
    const lines = await runPluginCommand(['add', ...`"${folder}"`.split(' ')], () => {});
    expect(lines[0]?.text).toContain(`${folder} is not a folder.`);
  });

  it('refuses a name that is neither a package name nor a folder', async () => {
    await expect(addPlugin('not a name; rm', temp())).rejects.toThrow('is not a plugin name or a folder');
  });
});
