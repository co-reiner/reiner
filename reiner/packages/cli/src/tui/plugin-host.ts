/**
 * @file The plugins in a chat turn: their lines for the prompt, the tool names they answer, and passing a call
 * to the plugin that owns the tool. The CLI knows plugins only through the contract in core.
 * @see {@link ../../../../docs/architecture/plugins.md | Plugins}
 */
import type { PluginHost, ToolAnswer } from '@co-reiner/core';
import type { ChecksApi } from './checks.ts';

/** What a plugin may ask of the TUI while a turn runs. */
export function pluginHost(api: ChecksApi): PluginHost {
  return {
    harnessName: api.session.harness?.displayName ?? 'The model',
    print: api.print,
    busy: api.busy,
    confirm: api.confirm,
    ...(api.confirmAlways ? { confirmAlways: api.confirmAlways } : {}),
    // Files go with a tool answer only when the harness's exchange takes uploads now.
    canAttach: async () => (await api.session.module?.exchange?.uploads?.()) ?? false,
  };
}

/**
 * The plugins whose tools the active harness's model may be told of and call: none for a harness that takes
 * no plugin tools (`HarnessModule.noPluginTools`), so nothing a plugin writes reaches its model.
 */
export const toolPlugins = (session: ChecksApi['session']): ChecksApi['session']['plugins'] =>
  session.module?.noPluginTools ? [] : session.plugins;

/** The plugins' lines for one prompt, and a way to say they went. */
export interface PluginLines {
  text: string;
  /** The prompt went to this chat: tells each plugin whose line was in it, and no other. */
  sent(chatId: string | undefined): void;
}

/** What every plugin adds to the next prompt in this chat, in the order the plugins were handed in. */
export async function pluginLines(api: ChecksApi, chatId: string | undefined): Promise<PluginLines> {
  const host = pluginHost(api);
  let text = '';
  const told: ChecksApi['session']['plugins'] = [];
  for (const p of toolPlugins(api.session)) {
    const line = await p.session.promptLine(chatId, host);
    if (line) told.push(p);
    text += line;
  }
  return { text, sent: (id) => told.forEach((p) => void p.session.promptSent(id)) };
}

export interface PluginTools {
  /** Every tool name a plugin answers, for reading a reply's calls. */
  names: string[];
  /** Pass a call to the plugin that owns the tool. */
  call(name: string, args: Record<string, unknown>): Promise<ToolAnswer>;
  /** True when the owning plugin says a call to this tool needs no answer message. */
  quiet(name: string): boolean;
}

/** The plugins' tools for this turn; the first plugin to name a tool owns it. */
export async function pluginTools(api: ChecksApi): Promise<PluginTools> {
  const host = pluginHost(api);
  const owners = new Map<string, (typeof api.session.plugins)[number]>();
  for (const p of toolPlugins(api.session)) {
    for (const name of await p.session.toolNames(host)) if (!owners.has(name)) owners.set(name, p);
  }
  return {
    names: [...owners.keys()],
    call: async (name, args) => {
      const owner = owners.get(name);
      if (!owner) return { lines: [`${name} is not available.`], summary: `${name}: not available.` };
      return owner.session.call(name, args, host);
    },
    quiet: (name) => owners.get(name)?.session.quiet?.(name) === true,
  };
}
