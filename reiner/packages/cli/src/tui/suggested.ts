/**
 * @file Tool calls a reply only suggests: blocks that look like calls but are not taken as calls, because
 * the reply also says other things (Copilot's page loses the `reiner-tool` tag, and a question offering
 * alternatives is not a call). They are offered to the user as a tick list, and only what is ticked runs.
 * @see {@link ../../../../docs/architecture/tool-protocol.md#call-format-built | Tool protocol: call format}
 */
import {
  BUILTIN_TOOLS,
  extractToolCalls,
  hasToolCalls,
  type ParsedTools,
  type PickOption,
  suggestedCallBlocks,
} from '@co-reiner/core';
import type { CommandApi } from './commands.ts';
import { withoutOff } from './tools-off.ts';

/** A suggested call: its block as written, and its name and arguments. */
interface Suggested {
  block: string;
  name: string;
  args: unknown;
}

/** The suggested calls to tools Reiner or a plugin answers; anything else is just an example. */
function suggestions(markdown: string, external: readonly string[]): Suggested[] {
  const known = new Set<string>([...BUILTIN_TOOLS.map((t) => t.name), ...external]);
  return suggestedCallBlocks(markdown).flatMap((block) => {
    const o = JSON.parse(block) as { name: string; arguments: unknown };
    return known.has(o.name) ? [{ block, name: o.name, args: o.arguments }] : [];
  });
}

/**
 * When a reply makes no call but suggests some, ask the user which to run. One suggestion starts ticked;
 * several start unticked, since they are usually alternatives. Returns the ticked ones as calls, or
 * undefined when there is nothing to run.
 */
export async function chooseSuggested(
  api: Pick<CommandApi, 'choose' | 'print'>,
  markdown: string,
  external: readonly string[],
  harness: string,
): Promise<ParsedTools | undefined> {
  const found = suggestions(markdown, external);
  if (found.length === 0) return undefined;
  const options: PickOption[] = found.map((s) => ({
    label: s.name,
    detail: JSON.stringify(s.args ?? {}).slice(0, 120),
  }));
  const one = found.length === 1;
  const chosen = await api.choose(
    `${harness} suggested ${one ? 'a tool call' : `${found.length} tool calls`} but did not make ${one ? 'it' : 'them'}. Run ${one ? 'it' : 'the ticked ones'}?`,
    options,
    one ? [0] : [],
  );
  const picked = (chosen ?? []).map((i) => found[i]).filter((s): s is Suggested => !!s);
  if (picked.length === 0) return undefined;
  api.print({ kind: 'info', text: `Running what you ticked: ${picked.map((s) => s.name).join(', ')}.` });
  const markdownOfCalls = picked.map((s) => ['```reiner-tool', s.block, '```'].join('\n')).join('\n\n');
  return extractToolCalls(markdownOfCalls, external);
}

/**
 * The calls a reply makes, as the chat loop answers them: the ones it made, or, when it made none, the
 * suggested ones the user ticks; calls to tools turned off with /tools are answered with an error.
 */
export async function replyCalls(
  api: Pick<CommandApi, 'choose' | 'print' | 'session'>,
  markdown: string,
  external: readonly string[],
  harness: string,
): Promise<ParsedTools> {
  const made = extractToolCalls(markdown, external);
  const asked = hasToolCalls(made)
    ? made
    : ((await chooseSuggested(api, markdown, external, harness)) ?? made);
  return withoutOff(asked, api.session.config.tools.off);
}
