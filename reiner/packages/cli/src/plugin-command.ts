/**
 * @file What `/plugin` and `reiner plugin` do, shared by the TUI and the shell: list the plugins, add one on
 * demand, turn an added one off or on again.
 * @see {@link ../../../docs/architecture/plugins.md#adding-a-plugin | Plugins: adding a plugin}
 */

import { addPlugin, packageFor, readAdded, setPluginEnabled, storeDir } from './plugin-store.ts';
import { installedPlugins } from './plugins.ts';

export const PLUGIN_USAGE = 'plugin [list | add <name or ./folder> | off <name> | on <name>]';

/** One line of output, as an info, success or error line. */
export interface PluginLine {
  kind: 'info' | 'success' | 'error';
  text: string;
}

/** The lines `/plugin` with no arguments shows. */
async function list(): Promise<PluginLine[]> {
  const running = installedPlugins().map((p) => p.id);
  const added = await readAdded().catch(() => []);
  const lines: PluginLine[] = [
    { kind: 'info', text: `Plugins in this run: ${running.length ? running.join(', ') : 'none'}.` },
  ];
  for (const p of added) {
    const where = p.folder ? ` (from ${p.folder})` : '';
    lines.push({ kind: 'info', text: `Added: ${p.package}${where}${p.enabled ? '' : ' · off'}` });
  }
  lines.push({
    kind: 'info',
    text: `Add one with /plugin add <name>, e.g. /plugin add voice (into ${storeDir()}); a folder is written as a path (./my-plugin).`,
  });
  return lines;
}

/**
 * Run `plugin <args>`. `busy` shows what takes a while (npm). A change takes effect when Reiner starts next,
 * which the lines say.
 */
export async function runPluginCommand(
  args: string[],
  busy: (label: string | null) => void,
): Promise<PluginLine[]> {
  const [action = 'list', ...rest] = args;
  if (action === 'list') return list();
  // A folder's path may hold spaces (`add C:\My Projects\my-plugin`) and may be quoted: `add` takes the
  // rest of the line as one argument.
  const name = action === 'add' ? rest.join(' ').replace(/^(["'])(.*)\1$/, '$2') : rest[0];
  if (!name || !['add', 'off', 'on'].includes(action))
    return [{ kind: 'error', text: `Usage: ${PLUGIN_USAGE}` }];
  if (action === 'add') {
    busy(`Adding ${name}…`);
    try {
      const pkg = await addPlugin(name);
      return [{ kind: 'success', text: `Added ${pkg}. Restart Reiner to load it (/exit, then reiner).` }];
    } catch (error) {
      return [{ kind: 'error', text: error instanceof Error ? error.message : String(error) }];
    } finally {
      busy(null);
    }
  }
  const on = action === 'on';
  if (!(await setPluginEnabled(name, on))) {
    return [{ kind: 'error', text: `${packageFor(name)} was not added with /plugin add.` }];
  }
  return [
    {
      kind: 'success',
      text: `${packageFor(name)} is ${on ? 'on' : 'off (still installed)'}. Restart Reiner for it to take effect.`,
    },
  ];
}
