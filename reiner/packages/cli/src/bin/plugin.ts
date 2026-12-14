/**
 * @file `reiner plugin [list | add <name> | off <name> | on <name>]`: the shell's `/plugin`.
 * @see {@link ../../../../docs/architecture/plugins.md#adding-a-plugin | Plugins: adding a plugin}
 * @see {@link ../../../../docs/architecture/cli-ux.md#entry-points | CLI and TUI: entry points}
 */
import { runPluginCommand } from '../plugin-command.ts';
import { program, status } from './context.ts';

const MARK = { info: '·', success: '✓', error: '✗' } as const;

/** `reiner plugin`. */
export function registerPlugin(): void {
  program
    .command('plugin')
    .description('List the plugins, or add one on demand (reiner plugin add voice)')
    .argument('[action]', 'list, add, off or on', 'list')
    .argument('[name...]', 'a plugin name (voice), or a folder written as a path (./my-plugin)')
    .action(async (action: string, name: string[] = []) => {
      const lines = await runPluginCommand([action, ...name], (label) => {
        if (label) status(label);
      });
      for (const l of lines) (l.kind === 'error' ? console.error : console.log)(`${MARK[l.kind]} ${l.text}`);
      if (lines.some((l) => l.kind === 'error')) process.exitCode = 1;
    });
}
