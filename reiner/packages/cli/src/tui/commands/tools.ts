/**
 * @file `/tools`: every tool the model may call, Reiner's own and the plugins' (MCP servers' included), as a
 * list to tick; what is unticked is turned off for this project (`tools.off`) from the next reply on.
 * @see {@link ../../../../../docs/architecture/cli-ux.md#global-commands | CLI and TUI: global commands}
 * @see {@link ../../../../../docs/architecture/tool-protocol.md#turning-tools-off | Tool protocol: turning tools off}
 */
import { BUILTIN_TOOLS, type PickOption, setConfigValue } from '@co-reiner/core';
import { pluginHost, toolPlugins } from '../plugin-host.ts';
import type { SlashCommand } from './types.ts';

interface Listed {
  options: PickOption[];
  /** The tool each row stands for; undefined for a group's heading. */
  names: (string | undefined)[];
}

/** Reiner's tools, then each plugin's under its id; names turned off but not offered now are kept listed. */
async function listTools(api: Parameters<SlashCommand['run']>[0], off: string[]): Promise<Listed> {
  const listed: Listed = { options: [], names: [] };
  const group = (label: string, tools: { name: string; detail?: string }[]) => {
    if (tools.length === 0) return;
    listed.options.push({ label, detail: `${tools.length} tool${tools.length === 1 ? '' : 's'}` });
    listed.names.push(undefined);
    for (const t of tools) {
      listed.options.push({ label: t.name, indent: 1, ...(t.detail ? { detail: t.detail } : {}) });
      listed.names.push(t.name);
    }
  };
  group('Reiner', BUILTIN_TOOLS);
  const host = pluginHost(api);
  const seen = new Set<string>(BUILTIN_TOOLS.map((t) => t.name));
  // None for a harness that takes no plugin tools: they are not offered to its model.
  for (const p of toolPlugins(api.session)) {
    const names = (await p.session.toolNames(host)).filter((n) => !seen.has(n));
    for (const n of names) seen.add(n);
    group(
      p.plugin.id,
      names.map((name) => ({ name })),
    );
  }
  group(
    'Turned off, not offered now',
    off.filter((n) => !seen.has(n)).map((name) => ({ name })),
  );
  return listed;
}

export const toolsCommand: SlashCommand = {
  name: 'tools',
  scope: 'global',
  description:
    'Tick the tools the model may call (Reiner’s own and the plugins’); unticked ones are turned off',
  async run(api) {
    const off = api.session.config.tools.off;
    const module = api.session.module;
    api.print({
      kind: 'info',
      text: module?.noPluginTools
        ? `${module.displayName} takes no plugin tools (download, MCP): listing Reiner's own only.`
        : 'Listing the tools (this starts the MCP servers if they are not running)…',
    });
    const listed = await listTools(api, off);
    const ticked = listed.names.flatMap((n, i) => (n && !off.includes(n) ? [i] : []));
    const chosen = await api.choose(
      'Tools the model may call (Space ticks, Enter saves):',
      listed.options,
      ticked,
    );
    if (!chosen) return;
    const next = listed.names.filter((n, i): n is string => !!n && !chosen.includes(i));
    // Names this list did not show (a plugin not loaded now) stay as they were.
    const kept = off.filter((n) => !listed.names.includes(n));
    const saved = [...kept, ...next];
    await setConfigValue(api.session.paths.configFile, ['tools', 'off'], saved);
    api.session.config.tools.off = saved;
    api.print({
      kind: 'success',
      text: saved.length
        ? `Saved: turned off ${saved.join(', ')}. Calls to them are refused from the next reply on.`
        : 'Saved: every tool is on.',
    });
  },
};
