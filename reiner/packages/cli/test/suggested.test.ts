/**
 * @file Tests tool calls a reply only suggests: offered as a tick list (one ticked, alternatives unticked),
 * only what is ticked runs, blocks naming no known tool are left alone, and a reply that makes a call is
 * answered as it is.
 * @see {@link ../../../docs/architecture/tool-protocol.md#call-format-built | Tool protocol: call format}
 */
import type { PickOption } from '@co-reiner/core';
import { describe, expect, it } from 'vitest';
import { chooseSuggested, replyCalls } from '../src/tui/suggested.ts';

const fence = (body: string, tag = 'plain') => [`\`\`\`${tag}`, body, '```'].join('\n');
const call = (name: string, args: Record<string, unknown>) => JSON.stringify({ name, arguments: args });

/** The question asked and a stand-in user who ticks `pick` (undefined for Esc). */
function stand(pick: number[] | undefined) {
  const asked: { text: string; options: PickOption[]; ticked: number[] }[] = [];
  const printed: string[] = [];
  const api = {
    choose: async (text: string, options: PickOption[], ticked: number[]) => {
      asked.push({ text, options, ticked });
      return pick;
    },
    print: (e: { text?: string }) => void printed.push(e.text ?? ''),
    session: { config: { tools: { off: [] as string[] } } },
  };
  return { api, asked, printed };
}

const alternatives = [
  'Please provide the current file. The quickest option is:',
  fence(call('share_files', { paths: ['tools/a.jsonc'] })),
  'If the file does not exist yet, send:',
  fence(call('share_files', { paths: ['tools/package.json', 'tools/src/model.ts'] })),
  "and I'll regenerate it.",
].join('\n\n');

describe('tool calls a reply only suggests', () => {
  it('offers alternatives unticked, and runs only what the user ticks', async () => {
    const t = stand([1]);
    const tools = await chooseSuggested(t.api as never, alternatives, [], 'Copilot');
    expect(t.asked[0]?.text).toBe(
      'Copilot suggested 2 tool calls but did not make them. Run the ticked ones?',
    );
    expect(t.asked[0]?.ticked).toEqual([]);
    expect(t.asked[0]?.options.map((o) => o.label)).toEqual(['share_files', 'share_files']);
    expect(tools?.calls).toEqual([
      expect.objectContaining({ tool: 'share_files', paths: ['tools/package.json', 'tools/src/model.ts'] }),
    ]);
    expect(t.printed).toEqual(['Running what you ticked: share_files.']);
  });

  it('ticks a lone suggestion, and runs nothing on Esc', async () => {
    const one = ['Shall I look?', fence(call('grep', { pattern: 'TODO' }))].join('\n\n');
    const t = stand(undefined);
    expect(await chooseSuggested(t.api as never, one, [], 'Copilot')).toBeUndefined();
    expect(t.asked[0]?.text).toBe('Copilot suggested a tool call but did not make it. Run it?');
    expect(t.asked[0]?.ticked).toEqual([0]);
  });

  it('leaves alone blocks that name no known tool, and offers a plugin tool by its name', async () => {
    const example = ['For example:', fence(call('fetch_weather', { city: 'Melbourne' }), 'json')].join(
      '\n\n',
    );
    const t = stand([0]);
    expect(await chooseSuggested(t.api as never, example, [], 'Copilot')).toBeUndefined();
    expect(t.asked).toEqual([]);
    const plugin = ['Try:', fence(call('atlassian__search', { query: 'x' }))].join('\n\n');
    const tools = await chooseSuggested(t.api as never, plugin, ['atlassian__search'], 'Copilot');
    expect(tools?.external?.[0]?.tool).toBe('atlassian__search');
  });

  it('answers a reply that makes a call as it is, without asking', async () => {
    const t = stand([0]);
    const tools = await replyCalls(t.api as never, fence(call('glob', { pattern: '*.md' })), [], 'Copilot');
    expect(tools.calls[0]?.tool).toBe('glob');
    expect(t.asked).toEqual([]);
  });
});
