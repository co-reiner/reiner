/**
 * @file Tests the MCP plugin's session against a server in memory: a restart of the servers forgets the
 * read-only tools the user agreed to, and a broken `mcp` block is reported once instead of failing every turn.
 * @see {@link ../../../docs/architecture/tool-protocol.md#external-tools-mcp | Tool protocol: external tools (MCP)}
 * @see {@link ../../../docs/architecture/project-config.md#mcp-servers | Project configuration: MCP servers}
 */

import type { PluginContext, PluginHost } from '@co-reiner/core';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { afterEach, describe, expect, it } from 'vitest';
import { type Connector, type McpSession, startMcpSession } from '../src/index.ts';

/** A server with one read-only tool. */
const connect: Connector = async () => {
  const server = new Server({ name: 'fake', version: '1.0.0' }, { capabilities: { tools: {} } });
  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: [
      { name: 'read', inputSchema: { type: 'object', properties: {} }, annotations: { readOnlyHint: true } },
    ],
  }));
  server.setRequestHandler(CallToolRequestSchema, async () => ({ content: [{ type: 'text', text: 'ok' }] }));
  const [client, theirs] = InMemoryTransport.createLinkedPair();
  await server.connect(theirs);
  return client;
};

let session: McpSession | undefined;
afterEach(async () => {
  await session?.close();
  session = undefined;
});

/** A session over a config that can be changed, and a host that says yes and records what it showed. */
function setup(mcp: unknown) {
  const config = { mcp };
  const asked: string[] = [];
  const printed: string[] = [];
  const ctx = {
    projectRoot: '.',
    reinerDir: '.reiner',
    configFile: 'config.jsonc',
    version: '0',
    readConfig: async () => ({ ...config }),
  } as PluginContext;
  const host: PluginHost = {
    harnessName: 'Copilot',
    print: (entry) => printed.push(`${entry.kind}: ${'text' in entry ? entry.text : ''}`),
    busy: () => {},
    confirm: async (question) => {
      asked.push(question);
      return true;
    },
  };
  session = startMcpSession(ctx, { connect });
  return { s: session, host, asked, printed, config };
}

const servers = { servers: { files: { url: 'http://127.0.0.1:3845/mcp' } } };

describe('the MCP session', () => {
  it('asks again for a read-only tool after the servers are restarted', async () => {
    const { s, host, asked } = setup(servers);
    await s.call('files__read', {}, host);
    await s.call('files__read', {}, host);
    expect(asked).toHaveLength(1);
    await s.reload();
    expect(s.approved.size).toBe(0);
    await s.call('files__read', {}, host);
    expect(asked).toHaveLength(2);
  });

  it('offers no tools and says once which key is wrong when the mcp block is broken', async () => {
    const { s, host, printed, config } = setup({
      servers: { my_files: { url: 'http://127.0.0.1:3845/mcp' } },
    });
    expect(await s.promptLine('c1', host)).toBe('');
    s.promptSent('c1');
    expect(await s.toolNames(host)).toEqual([]);
    expect((await s.call('files__read', {}, host)).lines).toEqual(['files__read is not available.']);
    expect(printed).toHaveLength(1);
    expect(printed[0]).toMatch(
      /^error: The "mcp" block in \.reiner\/config\.jsonc is not valid: servers\.my_files: .*No MCP tools are offered until it is fixed\.$/,
    );
    // Mended: the tools are offered, and the chat that got no line is told.
    config.mcp = servers;
    expect(await s.toolNames(host)).toContain('files__read');
    expect(await s.promptLine('c1', host)).toContain('files__read');
    expect(printed).toHaveLength(1);
  });
});
