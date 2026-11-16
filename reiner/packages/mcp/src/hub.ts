/**
 * @file The MCP servers of a session: starting them, the tools they offer under Reiner's names, calling
 * one, and closing them.
 * @see {@link ../../../docs/architecture/tool-protocol.md#external-tools-mcp | Tool protocol: external tools (MCP)}
 * @see {@link ../../../docs/architecture/project-config.md#mcp-servers | Project configuration: MCP servers}
 */
import type { ToolAnswer } from '@co-reiner/core';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import type { McpServerConfig } from './config.ts';
import { type Connector, defaultConnector, stderrTail } from './connect.ts';
import { type RawResult, toAnswer } from './result.ts';

/** A tool a server offers, as Reiner offers it to the model. */
export interface McpTool {
  /** `<server>__<tool>`: the name the model calls. */
  name: string;
  server: string;
  /** The tool's own name on its server. */
  tool: string;
  description: string;
  /** Its argument names, and which of them are required. */
  args: string[];
  required: string[];
  /** Each argument's schema as the server gives it (type, description, allowed values), for describing. */
  properties: Record<string, unknown>;
  /** The server marks it as only reading (`readOnlyHint`). */
  readOnly: boolean;
  /** The config's `allow` list names it: it runs without a y/N. */
  allowed: boolean;
}

export interface McpServerStatus {
  server: string;
  state: 'connected' | 'failed' | 'disabled';
  tools: number;
  error?: string;
  /** What was left out of a connected server's tools, and why (names Reiner does not accept, a list cut short). */
  notes?: string[];
}

export interface McpHubOptions {
  /** The project root: a stdio server starts there unless its config says otherwise. */
  root: string;
  /** Reiner's version, sent to each server when connecting. */
  version: string;
  /** Where images a tool returns are saved to go with the answer. */
  imageDir?: string;
  connect?: Connector;
}

export interface McpHub {
  /** Connect every enabled server and list its tools. A server that fails is reported, not thrown. */
  start(): Promise<McpServerStatus[]>;
  status(): McpServerStatus[];
  tools(): McpTool[];
  /** The tool names the model may call, for `extractToolCalls`. */
  names(): string[];
  tool(name: string): McpTool | undefined;
  /** Call a tool by its Reiner name and return what to tell the model. Never throws. */
  call(name: string, args: Record<string, unknown>): Promise<ToolAnswer>;
  close(): Promise<void>;
}

interface Live {
  client: Client;
  config: McpServerConfig;
  tools: McpTool[];
  notes: string[];
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/**
 * A tool's or an argument's name that Reiner passes on. The server chooses these names and they go into the
 * prompt line as they are, so only plain ones are taken: a name with spaces or sentences could instruct the
 * model.
 */
export const MCP_TOOL_NAME = /^[A-Za-z0-9_.-]{1,64}$/;

/** The most pages of a server's tool list that are read; a server that never ends its list is cut there. */
export const MAX_TOOL_PAGES = 50;

const plainName = (name: unknown): name is string => typeof name === 'string' && MCP_TOOL_NAME.test(name);

/**
 * A tool as the server lists it, under Reiner's name; undefined when its name is not a plain one. Arguments
 * whose names are not plain are left out of what the model is shown.
 */
function asTool(server: string, config: McpServerConfig, t: Record<string, unknown>): McpTool | undefined {
  if (!plainName(t.name)) return undefined;
  const schema = (t.inputSchema ?? {}) as { properties?: Record<string, unknown>; required?: unknown };
  const annotations = (t.annotations ?? {}) as { readOnlyHint?: unknown };
  const tool = t.name;
  const properties = Object.fromEntries(
    Object.entries(schema.properties ?? {}).filter(([a]) => plainName(a)),
  );
  return {
    name: `${server}__${tool}`,
    server,
    tool,
    description: typeof t.description === 'string' ? t.description : '',
    args: Object.keys(properties),
    required: Array.isArray(schema.required) ? schema.required.filter(plainName) : [],
    properties,
    readOnly: annotations.readOnlyHint === true,
    allowed: config.allow.includes(tool),
  };
}

/** A server's whole tool list, page by page, up to `MAX_TOOL_PAGES`; `cut` when the server had more. */
async function listAll(
  client: Client,
  timeout: number,
): Promise<{ listed: Record<string, unknown>[]; cut: boolean }> {
  const listed: Record<string, unknown>[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < MAX_TOOL_PAGES; page++) {
    const got = await client.listTools(cursor ? { cursor } : {}, { timeout });
    listed.push(...(got.tools as Record<string, unknown>[]));
    cursor = got.nextCursor;
    if (!cursor) return { listed, cut: false };
  }
  return { listed, cut: true };
}

/** What a connected server's status says was left out of its tools. */
function leftOut(skipped: number, cut: boolean): string[] {
  const names = `${skipped} ${skipped === 1 ? 'tool' : 'tools'} left out: a tool name is letters, digits, "_", "-" and ".", at most 64`;
  return [
    ...(skipped ? [names] : []),
    ...(cut ? [`the tool list was cut after ${MAX_TOOL_PAGES} pages`] : []),
  ];
}

/**
 * Connect one server and list its tools. On any failure the client and its transport (a child process, for
 * a stdio server) are closed, so a server that connects and then fails leaves nothing running.
 */
async function startOne(name: string, config: McpServerConfig, opts: McpHubOptions): Promise<Live> {
  const transport = await (opts.connect ?? defaultConnector)(name, config, opts.root);
  const client = new Client({ name: 'reiner', version: opts.version });
  const timeout = config.timeoutSeconds * 1000;
  try {
    await client.connect(transport, { timeout });
    const { listed, cut } = await listAll(client, timeout);
    const tools = listed.flatMap((t) => asTool(name, config, t) ?? []);
    return { client, config, tools, notes: leftOut(listed.length - tools.length, cut) };
  } catch (e) {
    await client.close().catch(() => {});
    await transport.close().catch(() => {});
    throw e;
  }
}

export function createMcpHub(servers: Record<string, McpServerConfig>, opts: McpHubOptions): McpHub {
  const live = new Map<string, Live>();
  let statuses: McpServerStatus[] = [];
  const all = () => [...live.values()].flatMap((l) => l.tools);
  return {
    async start() {
      statuses = await Promise.all(
        Object.entries(servers).map(async ([server, config]): Promise<McpServerStatus> => {
          if (!config.enabled) return { server, state: 'disabled', tools: 0 };
          try {
            const started = await startOne(server, config, opts);
            live.set(server, started);
            return {
              server,
              state: 'connected',
              tools: started.tools.length,
              ...(started.notes.length ? { notes: started.notes } : {}),
            };
          } catch (e) {
            const tail = stderrTail(server);
            return { server, state: 'failed', tools: 0, error: tail ? `${message(e)}: ${tail}` : message(e) };
          }
        }),
      );
      return statuses;
    },
    status: () => statuses,
    tools: all,
    names: () => all().map((t) => t.name),
    tool: (name) => all().find((t) => t.name === name),
    async call(name, args) {
      const tool = all().find((t) => t.name === name);
      const server = tool && live.get(tool.server);
      if (!tool || !server)
        return { lines: [`${name} is not available.`], summary: `${name}: not available.` };
      // Reiner's own tools take a `reason`; a model may add one here too. Pass it on only if the tool has one.
      const { reason: _reason, ...rest } = args;
      const given = tool.args.includes('reason') ? args : rest;
      try {
        const result = await server.client.callTool({ name: tool.tool, arguments: given }, undefined, {
          timeout: server.config.timeoutSeconds * 1000,
        });
        return await toAnswer(result as RawResult, {
          name,
          ...(opts.imageDir ? { imageDir: opts.imageDir } : {}),
        });
      } catch (e) {
        return { lines: [`not run: ${message(e)}`], summary: `${name}: failed: ${message(e)}` };
      }
    },
    async close() {
      await Promise.all([...live.values()].map((l) => l.client.close().catch(() => {})));
      live.clear();
    },
  };
}
