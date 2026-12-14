/**
 * @file `/plugin [list | add <name> | off <name> | on <name>]`: list the plugins, or add one on demand.
 * @see {@link ../../../../../docs/architecture/plugins.md#adding-a-plugin | Plugins: adding a plugin}
 * @see {@link ../../../../../docs/architecture/cli-ux.md#global-commands | CLI and TUI: global commands}
 */
import { PLUGIN_USAGE, runPluginCommand } from '../../plugin-command.ts';
import type { SlashCommand } from './types.ts';

export const pluginCommand: SlashCommand = {
  name: 'plugin',
  scope: 'global',
  args: PLUGIN_USAGE.replace(/^plugin /, ''),
  description: 'List the plugins, or add one on demand (e.g. /plugin add voice)',
  choices: () => [
    { value: 'list', detail: 'the plugins in this run and the added ones' },
    { value: 'add', detail: 'add a plugin from npm, or a folder written as a path (./my-plugin)' },
    { value: 'off', detail: 'stop loading an added plugin' },
    { value: 'on', detail: 'load an added plugin again' },
  ],
  async run(api, args) {
    for (const line of await runPluginCommand(args, api.busy)) api.print(line);
  },
};
