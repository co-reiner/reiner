/**
 * @file What the model sees of the MCP tools: the line that tells a chat which ones it may call, looking one up
 * (`reiner__describe_tool`), the y/N before a call, and the call itself. A broken `mcp` block never throws
 * from here: it is reported once, and no tools are offered until it is mended.
 * @see {@link ../../../../docs/architecture/tool-protocol.md#external-tools-mcp | Tool protocol: external tools (MCP)}
 * @see {@link ../../../../docs/architecture/project-config.md#mcp-servers | Project configuration: MCP servers}
 */
import { type PluginHost, type ToolAnswer, toolsOff } from '@co-reiner/core';
import type { McpConfig } from '../config.ts';
import type { McpHub, McpTool } from '../hub.ts';
import { PART_TOOL, partAnswer } from './parts.ts';
import type { McpSession } from './session.ts';
import { longResult } from './upload.ts';

/** The longest tool list sent with argument names; past it the line names the tools only. */
const HINT_BUDGET = 1500;

/** Reiner's own tool for looking up an MCP tool's arguments and description. */
export const DESCRIBE_TOOL = 'reiner__describe_tool';

/** The longest description passed on: it is the server's text, and untrusted. */
const DESCRIPTION_LIMIT = 2000;

/** The most arguments `reiner__describe_tool` lists, and of an argument's allowed values, each cut to a length. */
const ARGS_SHOWN = 50;
const VALUES_SHOWN = 20;
const VALUE_LIMIT = 60;

/** The most of a call's arguments (as JSON) shown in the y/N; past it the question says how much is not shown. */
const ARGUMENTS_SHOWN = 2000;

/** A tool as the model sees it in the line: its name and arguments, optional ones marked `?`. */
const signature = (t: McpTool) =>
  `${t.name}(${t.args.map((a) => (t.required.includes(a) ? a : `${a}?`)).join(', ')})`;

/** The tools offered to the model: the servers' tools, less those the config turns off (`/mcp tools`). */
export function offeredTools(config: McpConfig, hub: McpHub | undefined): McpTool[] {
  return (hub?.tools() ?? []).filter((t) => !config.servers[t.server]?.off.includes(t.tool));
}

/**
 * The config and the offered tools as they are now, or undefined when the `mcp` block is broken (or the
 * servers cannot be started): then the user is told once, through the host, which key is wrong. Never throws,
 * so a typo in the config does not fail every chat turn.
 */
async function checked(
  s: McpSession,
  host: PluginHost,
): Promise<{ config: McpConfig; hub: McpHub | undefined; tools: McpTool[]; off: string[] } | undefined> {
  try {
    const config = await s.config();
    const off = toolsOff(await s.ctx.readConfig());
    const hub = await s.hub(host);
    if (s.invalid.said) {
      // Mended: chats that got no line while it was broken are told about the tools now.
      s.invalid.said = undefined;
      s.told.clear();
    }
    return { config, hub, tools: offeredTools(config, hub), off };
  } catch (e) {
    const text = `${e instanceof Error ? e.message : String(e)}. No MCP tools are offered until it is fixed.`;
    if (s.invalid.said !== text) host.print({ kind: 'error', text });
    s.invalid.said = text;
    return undefined;
  }
}

/**
 * A line that tells the model which MCP tools it may call, added to a prompt once per chat. Names (and
 * argument names, when the config asks): the servers' descriptions are long, and untrusted text.
 */
export async function promptLine(
  s: McpSession,
  chatId: string | undefined,
  host: PluginHost,
): Promise<string> {
  if (chatId && s.told.has(chatId)) return '';
  const now = await checked(s, host);
  if (!now) return '';
  const { config } = now;
  // Tools turned off with /tools are not named; a call to one is refused by the host.
  const tools = now.tools.filter((t) => !now.off.includes(t.name));
  const first = tools[0];
  if (!first) return '';
  const names = tools.map((t) => t.name).join(', ');
  const full = tools.map(signature).join(', ');
  const withArgs = config.toolDetail === 'arguments' && full.length <= HINT_BUDGET;
  const list = withArgs ? `${full} (optional arguments end in ?)` : names;
  return `\n\nMore tools you can call the same way: ${list}. To see what a tool does and its arguments, call {"name":"${DESCRIBE_TOOL}","arguments":{"name":"${first.name}"}}.`;
}

/** The tool names a reply's calls may use: the offered tools, and the lookup tool when there are any. */
export async function toolNames(s: McpSession, host: PluginHost): Promise<string[]> {
  const names = ((await checked(s, host))?.tools ?? []).map((t) => t.name);
  return names.length ? [...names, DESCRIBE_TOOL, PART_TOOL] : [];
}

/** An argument's allowed values as the model reads them: the first few, each cut to a length. */
function allowedValues(values: unknown[]): string {
  const shown = values.slice(0, VALUES_SHOWN).map((v) => {
    const json = JSON.stringify(v) ?? 'null';
    return json.length > VALUE_LIMIT ? `${json.slice(0, VALUE_LIMIT)}…` : json;
  });
  const more = values.length - shown.length;
  return ` (one of ${shown.join(', ')}${more > 0 ? `, and ${more} more` : ''})`;
}

/** One argument as the model reads it: name, whether required, type, allowed values, description. */
function argumentLine(tool: McpTool, name: string): string {
  const p = (tool.properties[name] ?? {}) as { type?: unknown; description?: unknown; enum?: unknown };
  const type = typeof p.type === 'string' ? `: ${p.type.slice(0, VALUE_LIMIT)}` : '';
  const values = Array.isArray(p.enum) ? allowedValues(p.enum) : '';
  const about = typeof p.description === 'string' ? `. ${p.description.slice(0, 300)}` : '';
  return `- ${name}${tool.required.includes(name) ? ' (required)' : ''}${type}${values}${about}`;
}

/** Answer `reiner__describe_tool`: what a tool does and its arguments, as its server describes them. */
function describeTool(tools: McpTool[], args: Record<string, unknown>, who: string): ToolAnswer {
  const name = typeof args.name === 'string' ? args.name : '';
  const tool = tools.find((t) => t.name === name);
  if (!tool) {
    return {
      lines: [`There is no tool named "${name}". Available: ${tools.map((t) => t.name).join(', ')}.`],
      summary: `${who} looked up "${name}", which is not a tool here.`,
    };
  }
  const about = tool.description.slice(0, DESCRIPTION_LIMIT) || '(no description)';
  const lines = [`${tool.name}: ${about}`, tool.args.length ? 'Arguments:' : 'No arguments.'];
  lines.push(...tool.args.slice(0, ARGS_SHOWN).map((a) => argumentLine(tool, a)));
  if (tool.args.length > ARGS_SHOWN) lines.push(`… and ${tool.args.length - ARGS_SHOWN} more arguments.`);
  return { lines, summary: `${who} looked up ${tool.name}.` };
}

/**
 * The arguments as shown in a question: all of them up to a couple of thousand characters, so the user sees
 * what is sent; past that the question says plainly how many characters it does not show.
 */
const shown = (args: Record<string, unknown>) => {
  const json = JSON.stringify(args);
  if (json === '{}') return '';
  const hidden = json.length - ARGUMENTS_SHOWN;
  return hidden > 0
    ? ` with ${json.slice(0, ARGUMENTS_SHOWN)}… (${hidden.toLocaleString('en-AU')} more characters are not shown)`
    : ` with ${json}`;
};

/**
 * Should the user be asked first? A tool the server does not mark read-only, every time. A read-only one
 * the first time this session and again after the servers are restarted, unless the config's `allow` names it.
 */
const mustAsk = (s: McpSession, tool: McpTool) =>
  !tool.readOnly || !(tool.allowed || s.approved.has(tool.name));

const notAvailable = (name: string, who: string): ToolAnswer => ({
  lines: [`${name} is not available.`],
  summary: `${who} asked for ${name}, which is not available.`,
});

/** The model called an MCP tool: ask when needed, call it, and return what to tell the model. */
export async function callTool(
  s: McpSession,
  name: string,
  args: Record<string, unknown>,
  host: PluginHost,
): Promise<ToolAnswer> {
  const who = host.harnessName;
  const now = await checked(s, host);
  const hub = now?.hub;
  if (!now || !hub) return notAvailable(name, who);
  const offered = now.tools;
  // Looking a tool up only reads what the server listed: nothing to ask about.
  if (name === DESCRIBE_TOOL) return describeTool(offered, args, who);
  // The rest of a long result Reiner already has: nothing is called.
  if (name === PART_TOOL) return partAnswer(s.results, args, who);
  const tool = offered.find((t) => t.name === name);
  // Unknown, or turned off with /mcp tools: never called.
  if (!tool) return notAvailable(name, who);
  if (mustAsk(s, tool)) {
    host.busy(null);
    const writes = tool.readOnly ? '' : ' It may change things on that server.';
    const yes = await host.confirm(
      `${who} asks to call ${tool.tool} on the MCP server ${tool.server}${shown(args)}.${writes} Allow?`,
    );
    if (!yes) {
      return {
        lines: ['the user declined to run it. Continue without it, or ask the user.'],
        summary: `${who} asked to call ${name}. Not run.`,
      };
    }
    if (tool.readOnly) s.approved.add(tool.name);
  }
  host.busy(`Calling ${tool.tool} on ${tool.server}…`);
  // A long result goes up as a file when the user wants that and the harness takes uploads; else in parts.
  const answer = await longResult(s, name, await hub.call(name, args), host);
  return { ...answer, summary: `${who} called ${answer.summary}` };
}
