/**
 * @file Plugins added on demand (`/plugin add voice`, `reiner plugin add voice`): installed from npm into
 * Reiner's own folder in the user's home, or a local folder (an argument written as a path) registered as
 * it is, and loaded at start next to the ones the bundle hands in.
 * @see {@link ../../../docs/architecture/plugins.md#adding-a-plugin | Plugins: adding a plugin}
 */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { ReinerPlugin } from '@co-reiner/core';

/** One added plugin: an npm package installed under the store, or a folder used where it is. */
export interface AddedPlugin {
  /** The package name (`@co-reiner/voice`). */
  package: string;
  /** A local folder (development); absent for one installed from npm. */
  folder?: string;
  /** False after `/plugin off`: kept, not loaded. */
  enabled: boolean;
}

/** Where added plugins live: `~/.reiner/plugins/` (its own `package.json` and `node_modules/`). */
export const storeDir = (home: string = os.homedir()): string => path.join(home, '.reiner', 'plugins');
const registryFile = (dir: string) => path.join(dir, 'plugins.json');

/** A name such as `voice` means Reiner's own package `@co-reiner/voice`. */
const NPM_NAME = /^(@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/;
export const packageFor = (name: string): string => (name.includes('/') ? name : `@co-reiner/${name}`);

export async function readAdded(dir: string = storeDir()): Promise<AddedPlugin[]> {
  const text = await readFile(registryFile(dir), 'utf8').catch(() => '');
  if (!text) return [];
  const parsed = JSON.parse(text) as { plugins?: AddedPlugin[] };
  return parsed.plugins ?? [];
}

async function saveAdded(dir: string, plugins: AddedPlugin[]): Promise<void> {
  await mkdir(dir, { recursive: true });
  await writeFile(registryFile(dir), `${JSON.stringify({ plugins }, null, 2)}\n`);
}

/** Run npm in the store, showing nothing of its output unless it fails. */
function npm(dir: string, args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    // npm is a .cmd script on Windows, which Node only starts through a shell; the arguments are checked
    // names, so nothing in them reaches the shell as syntax.
    const child = spawn(process.platform === 'win32' ? 'npm.cmd' : 'npm', args, {
      cwd: dir,
      shell: process.platform === 'win32',
      windowsHide: true,
    });
    let err = '';
    child.stderr.on('data', (c: Buffer) => {
      err = (err + c.toString()).slice(-2000);
    });
    child.on('error', reject);
    child.on('close', (code) =>
      code === 0
        ? resolve()
        : reject(new Error(`npm failed (${code}): ${err.trim().split('\n').slice(-3).join(' ')}`)),
    );
  });
}

/** A folder's package name, or undefined when it is not a package. */
async function folderPackage(folder: string): Promise<string | undefined> {
  const text = await readFile(path.join(folder, 'package.json'), 'utf8').catch(() => '');
  return text ? (JSON.parse(text) as { name?: string }).name : undefined;
}

/**
 * True when the argument is written as a path: it starts with `.`, `~`, `/`, `\` or a drive letter, or it
 * holds a path separator and is not a scoped name (`@scope/name`). A bare or scoped name is never a
 * folder, so `voice` means the npm package even when a folder of that name is in the current one.
 */
export const isPathSpec = (spec: string): boolean =>
  /^(\.|~|[\\/]|[a-zA-Z]:)/.test(spec) || (/[\\/]/.test(spec) && !spec.startsWith('@'));

/** A path as typed, with a leading `~` standing for the user's home. */
const resolveFolder = (spec: string): string =>
  path.resolve(/^~(?=$|[\\/])/.test(spec) ? path.join(os.homedir(), spec.slice(1)) : spec);

/**
 * Add a plugin: an argument written as a path (`isPathSpec`) is a local folder, registered as it is;
 * anything else is an npm package (`voice` meaning `@co-reiner/voice`) installed into the store. Returns
 * the package name.
 */
export async function addPlugin(spec: string, dir: string = storeDir()): Promise<string> {
  const plugins = await readAdded(dir);
  let entry: AddedPlugin;
  if (isPathSpec(spec.trim())) {
    const folder = resolveFolder(spec.trim());
    if (!existsSync(folder) || !(await stat(folder)).isDirectory()) {
      throw new Error(`${folder} is not a folder.`);
    }
    const name = await folderPackage(folder);
    if (!name) throw new Error(`${folder} has no package.json with a name.`);
    entry = { package: name, folder, enabled: true };
  } else {
    const name = packageFor(spec.trim());
    if (!NPM_NAME.test(name)) throw new Error(`"${spec}" is not a plugin name or a folder.`);
    await mkdir(dir, { recursive: true });
    if (!existsSync(path.join(dir, 'package.json'))) {
      await writeFile(path.join(dir, 'package.json'), '{ "private": true, "type": "module" }\n');
    }
    await npm(dir, ['install', '--no-fund', '--no-audit', name]);
    entry = { package: name, enabled: true };
  }
  await saveAdded(dir, [...plugins.filter((p) => p.package !== entry.package), entry]);
  return entry.package;
}

/** Turn an added plugin on or off; it stays installed. Its name as registered, or undefined when none was added. */
export async function setPluginEnabled(
  spec: string,
  enabled: boolean,
  dir: string = storeDir(),
): Promise<string | undefined> {
  const plugins = await readAdded(dir);
  // The name as registered first: a folder plugin keeps its own name (`my-plugin`), which the shorthand
  // would turn into `@co-reiner/my-plugin`.
  const exact = spec.trim();
  const found =
    plugins.find((p) => p.package === exact) ?? plugins.find((p) => p.package === packageFor(exact));
  if (!found) return undefined;
  found.enabled = enabled;
  await saveAdded(dir, plugins);
  return found.package;
}

/** The export conditions an `import` from Node matches. */
const CONDITIONS = ['import', 'node', 'default'];

/**
 * The file an `exports` target leads to for an `import`: a string, or the first matching condition, in
 * the order the package wrote them, however deep the conditions nest. Undefined when none matches.
 */
export function exportTarget(target: unknown): string | undefined {
  if (typeof target === 'string') return target;
  if (!target || typeof target !== 'object') return undefined;
  const entries = Array.isArray(target)
    ? target.map((t) => ['default', t] as const)
    : Object.entries(target as Record<string, unknown>);
  for (const [condition, value] of entries) {
    const file = CONDITIONS.includes(condition) ? exportTarget(value) : undefined;
    if (file) return file;
  }
  return undefined;
}

/** The file a package's `import` starts from. */
async function entryOf(root: string): Promise<string> {
  const pkg = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8')) as {
    main?: string;
    exports?: unknown;
  };
  const exported = pkg.exports as Record<string, unknown> | string | undefined;
  // `exports` is the "." entry itself when it is a string or holds conditions and no subpaths.
  const dot = exported && typeof exported === 'object' && '.' in exported ? exported['.'] : exported;
  return path.join(root, exportTarget(dot) ?? pkg.main ?? 'index.js');
}

/**
 * Load the added plugins that are on. A plugin that does not load is reported through `warn` and skipped,
 * so a broken add-on never stops Reiner from starting.
 */
export async function loadAdded(
  warn: (text: string) => void,
  dir: string = storeDir(),
): Promise<ReinerPlugin[]> {
  const loaded: ReinerPlugin[] = [];
  for (const p of await readAdded(dir).catch(() => [])) {
    if (!p.enabled) continue;
    try {
      const root = p.folder ?? path.join(dir, 'node_modules', ...p.package.split('/'));
      const mod = (await import(pathToFileURL(await entryOf(root)).href)) as {
        default?: ReinerPlugin;
        plugin?: ReinerPlugin;
      };
      const plugin = mod.plugin ?? mod.default;
      if (!plugin?.id || typeof plugin.start !== 'function') throw new Error('it exports no plugin');
      loaded.push(plugin);
    } catch (error) {
      warn(`The plugin ${p.package} did not load: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return loaded;
}
