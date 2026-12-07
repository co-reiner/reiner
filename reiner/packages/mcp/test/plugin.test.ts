/**
 * @file Tests for the MCP plugin's tools as the model sees them: the prompt line, the lookup tool, turned-off
 * tools, and the y/N before a call.
 * @see {@link ../../../docs/architecture/tool-protocol.md#external-tools-mcp | Tool protocol: external tools (MCP)}
 */
import type { PluginContext, PluginHost, ToolAnswer } from '@co-reiner/core';
import { describe, expect, it } from 'vitest';
import type { McpConfig } from '../src/config.ts';
import type { McpHub, McpTool } from '../src/hub.ts';
import { keptResults } from '../src/plugin/parts.ts';
import type { McpSession } from '../src/plugin/session.ts';
import { callTool, promptLine, toolNames } from '../src/plugin/tools.ts';

const tool = (name: string, extra: Partial<McpTool> = {}): McpTool => ({
  name: `figma__${name}`,
  server: 'figma',
  tool: name,
  description: 'Reads a node.',
  args: ['nodeId', 'clientLanguages'],
  required: ['nodeId'],
  properties: {
    nodeId: { type: 'string', description: 'The node, as 1:2' },
    clientLanguages: { type: 'string', enum: ['ts', 'js'] },
  },
  readOnly: true,
  allowed: false,
  ...extra,
});

/** A hub with three Figma-like tools that records its calls. */
function fakeHub(calls: string[]): McpHub {
  const tools = [
    tool('get_metadata', { allowed: true }),
    tool('get_screenshot'),
    tool('add_map', { readOnly: false }),
  ];
  return {
    start: async () => [],
    status: () => [{ server: 'figma', state: 'connected', tools: tools.length }],
    tools: () => tools,
    names: () => tools.map((t) => t.name),
    tool: (name) => tools.find((t) => t.name === name),
    call: async (name, args): Promise<ToolAnswer> => {
      calls.push(`${name} ${JSON.stringify(args)}`);
      return { lines: ['done'], summary: `${name}: 4 characters.` };
    },
    close: async () => {},
  };
}

/** The plugin's session over the fake hub, and a host that answers y/N from `answers`. */
function setup(
  answers: boolean[],
  toolDetail: 'names' | 'arguments' = 'names',
  off: string[] = [],
  /** Tools turned off with /tools (`tools.off`). */
  toolsOff: string[] = [],
) {
  const calls: string[] = [];
  const asked: string[] = [];
  const printed: string[] = [];
  const hub = fakeHub(calls);
  const config = { toolDetail, servers: { figma: { enabled: true, off } } } as unknown as McpConfig;
  const s = {
    ctx: { readConfig: async () => ({ tools: { off: toolsOff } }) } as unknown as PluginContext,
    results: keptResults(),
    config: async () => config,
    hub: async () => hub,
    started: () => hub,
    told: new Set<string>(),
    approved: new Set<string>(),
    invalid: {},
  } as unknown as McpSession;
  const host: PluginHost = {
    harnessName: 'Copilot',
    print: (entry) => printed.push(`${entry.kind}: ${'text' in entry ? entry.text : ''}`),
    busy: () => {},
    confirm: async (question) => {
      asked.push(question);
      return answers.shift() ?? false;
    },
  };
  return { s, host, calls, asked, printed };
}

describe('MCP tools offered to the model', () => {
  it('tells a chat once which tools it may call, by name, and how to look one up', async () => {
    const { s, host } = setup([]);
    const line = await promptLine(s, 'chat1', host);
    expect(line).toContain('figma__get_metadata, figma__get_screenshot, figma__add_map.');
    expect(line).toContain('{"name":"reiner__describe_tool","arguments":{"name":"figma__get_metadata"}}');
    s.told.add('chat1');
    expect(await promptLine(s, 'chat1', host)).toBe('');
    expect(await promptLine(s, 'chat2', host)).not.toBe('');
    expect(await toolNames(s, host)).toContain('reiner__describe_tool');
  });

  it('leaves out the tools turned off with /mcp tools, and never calls them', async () => {
    const { s, host, calls } = setup([], 'names', ['get_screenshot']);
    const line = await promptLine(s, 'c', host);
    expect(line).toContain('figma__get_metadata, figma__add_map.');
    expect(await toolNames(s, host)).not.toContain('figma__get_screenshot');
    const answer = await callTool(s, 'figma__get_screenshot', {}, host);
    expect(answer.lines).toEqual(['figma__get_screenshot is not available.']);
    expect(calls).toEqual([]);
  });

  it('leaves a tool turned off with /tools out of the line, and still knows its name', async () => {
    const { s, host } = setup([], 'names', [], ['figma__add_map']);
    expect(await promptLine(s, 'c', host)).toContain('figma__get_metadata, figma__get_screenshot.');
    // Still read as a call, so the host can tell the model it is turned off.
    expect(await toolNames(s, host)).toContain('figma__add_map');
  });

  it('names the arguments too when the config asks for them', async () => {
    const { s, host } = setup([], 'arguments');
    expect(await promptLine(s, 'c', host)).toContain('figma__get_metadata(nodeId, clientLanguages?)');
  });

  it('describes a tool without asking: what it does and its arguments', async () => {
    const { s, host, asked, calls } = setup([]);
    const answer = await callTool(s, 'reiner__describe_tool', { name: 'figma__add_map' }, host);
    expect(answer.lines).toEqual([
      'figma__add_map: Reads a node.',
      'Arguments:',
      '- nodeId (required): string. The node, as 1:2',
      '- clientLanguages: string (one of "ts", "js")',
    ]);
    expect(asked).toEqual([]);
    expect(calls).toEqual([]);
    const missing = await callTool(s, 'reiner__describe_tool', { name: 'nope' }, host);
    expect(missing.lines[0]).toMatch(/^There is no tool named "nope"\. Available: figma__get_metadata/);
  });
});

describe('MCP tool lookups and calls', () => {
  it('bounds the allowed values and the arguments a lookup lists', async () => {
    const { s, host } = setup([]);
    const hub = await s.hub(host);
    const big = hub?.tool('figma__add_map');
    if (!big) throw new Error('no tool');
    big.args = Array.from({ length: 60 }, (_, i) => `a${i}`);
    big.properties = {
      a0: { type: 'string', enum: Array.from({ length: 25 }, (_, i) => `v${i}`.padEnd(100, 'x')) },
    };
    const lines = (await callTool(s, 'reiner__describe_tool', { name: 'figma__add_map' }, host)).lines;
    expect(lines).toHaveLength(2 + 50 + 1);
    expect(lines.at(-1)).toBe('… and 10 more arguments.');
    expect(lines[2]).toMatch(/^- a0: string \(one of "v0x{57}…, .*, and 5 more\)$/);
    expect(lines[2]?.length).toBeLessThan(1500);
  });

  it('shows long arguments in the question, and says how many characters it leaves out', async () => {
    const { s, host, asked } = setup([true, true]);
    await callTool(s, 'figma__add_map', { text: 'x'.repeat(1500) }, host);
    expect(asked[0]).toContain(`with {"text":"${'x'.repeat(1500)}"}. It may change`);
    await callTool(s, 'figma__add_map', { text: 'y'.repeat(5000) }, host);
    expect(asked[1]).toContain(
      `with {"text":"${'y'.repeat(1991)}… (3,011 more characters are not shown). It may`,
    );
  });

  it('runs an allowed read-only tool without asking', async () => {
    const { s, host, calls, asked } = setup([]);
    const answer = await callTool(s, 'figma__get_metadata', { nodeId: '1:2' }, host);
    expect(asked).toEqual([]);
    expect(calls).toEqual(['figma__get_metadata {"nodeId":"1:2"}']);
    expect(answer.summary).toBe('Copilot called figma__get_metadata: 4 characters.');
  });

  it('asks once a session for a read-only tool, and every time for one that may change things', async () => {
    const { s, host, calls, asked } = setup([true, true, false]);
    await callTool(s, 'figma__get_screenshot', {}, host);
    await callTool(s, 'figma__get_screenshot', {}, host);
    expect(asked).toEqual(['Copilot asks to call get_screenshot on the MCP server figma. Allow?']);
    await callTool(s, 'figma__add_map', { nodeId: '1' }, host);
    const declined = await callTool(s, 'figma__add_map', { nodeId: '1' }, host);
    expect(asked.slice(1)).toEqual([
      'Copilot asks to call add_map on the MCP server figma with {"nodeId":"1"}. It may change things on that server. Allow?',
      'Copilot asks to call add_map on the MCP server figma with {"nodeId":"1"}. It may change things on that server. Allow?',
    ]);
    expect(declined.lines[0]).toMatch(/^the user declined/);
    expect(calls).toHaveLength(3);
  });
});
