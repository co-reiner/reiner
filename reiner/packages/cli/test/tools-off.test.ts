/**
 * @file Tests turning tools off: a reply's calls to them (Reiner's own or a plugin's) are not run and go back
 * to the model as errors that say so; the others are untouched.
 * @see {@link ../../../docs/architecture/tool-protocol.md#turning-tools-off | Tool protocol: turning tools off}
 */
import { earlyAnswers, extractToolCalls, hasToolCalls } from '@co-reiner/core';
import { describe, expect, it } from 'vitest';
import { withoutOff } from '../src/tui/tools-off.ts';

const block = (name: string, args: Record<string, unknown>, callId?: string) =>
  `\`\`\`reiner-tool\n${JSON.stringify({ ...(callId ? { call_id: callId } : {}), name, arguments: args })}\n\`\`\``;

describe('tools turned off', () => {
  it('answers calls to turned-off tools under their own ids, runs nothing, and keeps the rest', () => {
    const reply = [
      block('grep', { pattern: 'budget' }, 'c1'),
      block('glob', { pattern: 'docs/*.md' }),
      block('reiner__download', { url: 'https://example.com/a', path: 'a' }, 'c3'),
    ].join('\n\n');
    const tools = withoutOff(extractToolCalls(reply, ['reiner__download']), ['grep', 'reiner__download']);
    expect(tools.calls.map((c) => c.tool)).toEqual(['glob']);
    expect(tools.external ?? []).toEqual([]);
    expect(tools.errors).toEqual([]);
    const off = (t: string) =>
      `${t} is turned off by the user (/tools). Do without it, or ask the user to turn it on.`;
    expect(tools.answered).toEqual([
      { callId: 'c1', tool: 'grep', output: off('grep') },
      { callId: 'c3', tool: 'reiner__download', output: off('reiner__download') },
    ]);
    // The answer message carries each refusal under the call's own id.
    const lines = earlyAnswers(tools).lines.join('\n');
    expect(lines).toContain('"call_id":"c1"');
    expect(lines).toContain('"call_id":"c3"');
    expect(hasToolCalls({ calls: [], errors: [], answered: tools.answered })).toBe(true);
  });

  it('changes nothing when no tool is off', () => {
    const tools = extractToolCalls(block('grep', { pattern: 'x' }));
    expect(withoutOff(tools, [])).toBe(tools);
  });
});
