/**
 * @file The MCP settings `reiner init` and `/mcp init` write into the project's config, each with a comment:
 * the prompt line's detail, as in effect, and an empty `servers` block with an example in its comment.
 * @see {@link ../../../../docs/architecture/project-config.md#mcp-servers | Project configuration: MCP servers}
 */
import type { ConfigDefault } from '@co-reiner/core';
import { mcpConfig } from '../config.ts';

const SERVERS_COMMENT = [
  'MCP servers whose tools the model may call, by name (letters, digits and "-"). For example:',
  '"atlassian": { "command": "npx", "args": ["-y", "mcp-remote", "https://mcp.atlassian.com/v2/mcp"] },',
  '"docs": { "url": "https://example.com/mcp" }',
  'Each may also have "env", "cwd", "enabled", "allow", "off" and "timeoutSeconds" (see the docs).',
].join('\n');

/**
 * The settings to write. `toolDetail` takes the value in effect (global over default); `servers` is always
 * an empty block, since the global config's servers already apply and copying them would pin them here.
 */
export function mcpDefaults(config: Record<string, unknown>): ConfigDefault[] {
  let toolDetail: string = 'names';
  try {
    toolDetail = mcpConfig(config).toolDetail;
  } catch {
    // A broken block elsewhere: the default is still right to write.
  }
  return [
    {
      key: 'toolDetail',
      value: toolDetail,
      comment: 'What the prompt says about each MCP tool: names | arguments (/mcp detail).',
    },
    { key: 'servers', value: {}, comment: SERVERS_COMMENT },
  ];
}
