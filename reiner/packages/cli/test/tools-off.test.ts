/**
 * @file Tests turning tools off: a reply's calls to them (Reiner's own or a plugin's) are not run and go back
 * to the model as errors that say so; the others are untouched.
 * @see {@link ../../../docs/architecture/tool-protocol.md#turning-tools-off | Tool protocol: turning tools off}
 */
import { extractToolCalls } from '@co-reiner/core';
import { describe, expect, it } from 'vitest';
import { withoutOff } from '../src/tui/tools-off.ts';

const block = (name: string, args: Record<string, unknown>) =>
  `\`\`\`reiner-tool\n${JSON.stringify({ name, arguments: args })}\n\`\`\``;

describe('tools turned off', () => {
  it('answers calls to turned-off tools with an error and keeps the rest', () => {
    const reply = [
      block('grep', { pattern: 'budget' }),
      block('glob', { pattern: 'docs/*.md' }),
      block('reiner__download', { url: 'https://example.com/a', path: 'a' }),
    ].join('\n\n');
    const tools = withoutOff(extractToolCalls(reply, ['reiner__download']), ['grep', 'reiner__download']);
    expect(tools.calls.map((c) => c.tool)).toEqual(['glob']);
    expect(tools.external ?? []).toEqual([]);
    expect(tools.errors).toEqual([
      'grep is turned off by the user (/tools). Do without it, or ask the user to turn it on.',
      'reiner__download is turned off by the user (/tools). Do without it, or ask the user to turn it on.',
    ]);
  });

  it('changes nothing when no tool is off', () => {
    const tools = extractToolCalls(block('grep', { pattern: 'x' }));
    expect(withoutOff(tools, [])).toBe(tools);
  });
});
