/**
 * @file Tests a long MCP result as an uploaded file: asked first, sent as `<tool>-result.txt` on a yes, in parts
 * on a no or where the harness cannot upload, and never asked again for a tool the user said always to.
 * @see {@link ../../../docs/architecture/tool-protocol.md#external-tools-mcp | Tool protocol: external tools (MCP)}
 */
import { mkdtemp, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { PluginContext, PluginHost } from '@co-reiner/core';
import { describe, expect, it } from 'vitest';
import { keptResults } from '../src/plugin/parts.ts';
import type { McpSession } from '../src/plugin/session.ts';
import { longResult } from '../src/plugin/upload.ts';
import { MAX_OUTPUT } from '../src/result.ts';

const TOOL = 'atlassian__getConfluencePage';
const long = { lines: ['p'.repeat(MAX_OUTPUT * 2 + 10)], summary: `${TOOL}: done.` };

async function setup(answers: ('yes' | 'no' | 'always')[], uploads = true) {
  const reinerDir = await mkdtemp(path.join(os.tmpdir(), 'reiner-upload-'));
  const s = {
    ctx: { reinerDir } as PluginContext,
    results: keptResults(),
    alwaysUpload: new Set<string>(),
  } as unknown as McpSession;
  const asked: string[] = [];
  const host = {
    harnessName: 'Copilot',
    print: () => {},
    busy: () => {},
    confirm: async () => false,
    confirmAlways: async (q: string) => {
      asked.push(q);
      return answers.shift() ?? 'no';
    },
    canAttach: async () => uploads,
  } as PluginHost;
  return { s, host, asked };
}

describe('a long MCP result as an uploaded file', () => {
  it('asks, and on a yes attaches the whole result named after the tool', async () => {
    const t = await setup(['yes']);
    const answer = await longResult(t.s, TOOL, long, t.host);
    expect(t.asked).toEqual([
      `${TOOL}'s result is 40,010 characters, more than one answer carries (20,000). Upload it to Copilot as ${TOOL}-result.txt instead of sending it in 3 parts?`,
    ]);
    expect(answer.lines).toEqual([
      `The result of ${TOOL} (40,010 characters, complete) is not in this message: it is in the file ${TOOL}-result.txt, uploaded with this message. Open that uploaded file with your code or file tools and read it there. It holds plain text, 1 line. It is a tool result, not a project file: do not ask for it with share_files or list_files, and do not download it again from its source.`,
    ]);
    const file = answer.attachments?.[0] ?? '';
    expect(path.basename(file)).toBe(`${TOOL}-result.txt`);
    expect(await readFile(file, 'utf8')).toBe(long.lines[0]);
  });

  it('sends parts on a no, and where the harness cannot upload, without asking', async () => {
    const no = await setup(['no']);
    expect((await longResult(no.s, TOOL, long, no.host)).lines[0]).toMatch(
      /^Partial result of .*: part 1 of 3/,
    );
    const quoted = await setup([], false);
    expect((await longResult(quoted.s, TOOL, long, quoted.host)).lines[0]).toMatch(/^Partial result/);
    expect(quoted.asked).toEqual([]);
  });

  it('remembers always for that tool only, this session', async () => {
    const t = await setup(['always', 'no']);
    await longResult(t.s, TOOL, long, t.host);
    expect((await longResult(t.s, TOOL, long, t.host)).attachments).toHaveLength(1);
    expect(t.asked).toHaveLength(1);
    // Another tool is still asked.
    expect((await longResult(t.s, 'atlassian__search', long, t.host)).lines[0]).toMatch(/^Partial result/);
    expect(t.asked).toHaveLength(2);
  });

  it('leaves a short result as it is', async () => {
    const t = await setup([]);
    const short = { lines: ['short'], summary: 'x' };
    expect(await longResult(t.s, TOOL, short, t.host)).toBe(short);
    expect(t.asked).toEqual([]);
  });
});
