/**
 * @file Tests the MCP settings written into a project's config (`reiner init`, `/mcp init`): the detail in
 * effect, an empty servers block with an example in its comment, and servers already there left alone.
 * @see {@link ../../../docs/architecture/project-config.md#mcp-servers | Project configuration: MCP servers}
 */
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { addConfigDefaults } from '@co-reiner/core';
import { describe, expect, it } from 'vitest';
import { mcpDefaults } from '../src/plugin/defaults.ts';
import { mcpPlugin } from '../src/plugin/plugin.ts';

/** The file's data: its comments are whole lines, so dropping them leaves JSON. */
const parse = (text: string) => JSON.parse(text.replace(/^\s*\/\/.*$/gm, ''));

describe('MCP settings in the project config', () => {
  it('writes the detail in effect and an empty servers block, with an example in comments', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'reiner-mcp-'));
    const file = path.join(dir, 'config.jsonc');
    const { block, settings } = mcpPlugin.defaults?.({ mcp: { toolDetail: 'arguments' } }) ?? {
      block: '',
      settings: [],
    };
    expect(block).toBe('mcp');
    expect(await addConfigDefaults(file, [block], settings)).toEqual(['toolDetail', 'servers']);
    const text = await readFile(file, 'utf8');
    expect(text).toContain('// What the prompt says about each MCP tool');
    expect(text).toContain('    // "atlassian": { "command": "npx"');
    expect(parse(text)).toEqual({ mcp: { toolDetail: 'arguments', servers: {} } });
  });

  it('leaves servers a project already has as they are', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'reiner-mcp-'));
    const file = path.join(dir, 'config.jsonc');
    await writeFile(
      file,
      '{\n  "mcp": {\n    "servers": { "figma": { "url": "http://127.0.0.1:3845/mcp" } }\n  }\n}\n',
    );
    expect(await addConfigDefaults(file, ['mcp'], mcpDefaults({}))).toEqual(['toolDetail']);
    expect(parse(await readFile(file, 'utf8'))).toEqual({
      mcp: { servers: { figma: { url: 'http://127.0.0.1:3845/mcp' } }, toolDetail: 'names' },
    });
  });
});
