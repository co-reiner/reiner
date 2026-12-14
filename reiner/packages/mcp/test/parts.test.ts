/**
 * @file Tests long MCP results in parts: the first part is headed as partial with the count and how to get the
 * next, each later part comes from `reiner__result_part`, the last says so, and a short result is unchanged.
 * @see {@link ../../../docs/architecture/tool-protocol.md#external-tools-mcp | Tool protocol: external tools (MCP)}
 */
import { describe, expect, it } from 'vitest';
import { firstPart, keptResults, PART_TOOL, partAnswer, splitParts } from '../src/plugin/parts.ts';
import { MAX_OUTPUT } from '../src/result.ts';

const answer = (text: string) => ({ lines: [text], summary: 'atlassian__search: done.' });

describe('long MCP results in parts', () => {
  it('splits at a line break in the second half of a part, else at the size', () => {
    expect(splitParts('aaaaaa\nbb\ncc', 8)).toEqual(['aaaaaa\n', 'bb\ncc']);
    expect(splitParts('aa\nbbbbbbbb', 8)).toEqual(['aa\nbbbbb', 'bbb']);
    expect(splitParts('abcdefghij', 4)).toEqual(['abcd', 'efgh', 'ij']);
  });

  it('never makes a part longer than the size, and never cuts one character in two', () => {
    // A line break right at the size once gave a part one character too long.
    expect(splitParts(`${'a'.repeat(8)}\nbbbbb`, 8)).toEqual(['aaaaaaaa', '\nbbbbb']);
    const text = `${'a'.repeat(7)}\n${'b'.repeat(8)}\n${'c'.repeat(30)}`;
    for (const part of splitParts(text, 8)) expect(part.length).toBeLessThanOrEqual(8);
    expect(splitParts(text, 8).join('')).toBe(text);
    // An emoji is two characters to JavaScript: it stays whole, in the next part.
    expect(splitParts('abc\u{1F600}def', 4)).toEqual(['abc', '\u{1F600}de', 'f']);
  });

  it('heads the first part as partial and says how to get each next part', () => {
    const kept = keptResults();
    const text = `${'a'.repeat(MAX_OUTPUT - 1)}\n${'b'.repeat(MAX_OUTPUT - 1)}\n${'c'.repeat(100)}`;
    const first = firstPart(kept, 'atlassian__search', answer(text)).lines[0] ?? '';
    expect(first).toMatch(
      /^Partial result of atlassian__search: part 1 of 3 \(characters 1–20,000 of 40,100\)/,
    );
    expect(first).toContain(
      `do not call another tool for the same data: get part 2 with {"name":"${PART_TOOL}","arguments":{"id":"r1","part":2}}`,
    );
    expect(first.trimEnd()).toMatch(/\[End of part 1 of 3\. Next: .*"part":2\}\}\]$/);

    const second = partAnswer(kept, { id: 'r1', part: 2 }, 'Copilot').lines[0] ?? '';
    expect(second).toContain('part 2 of 3 (characters 20,001–40,000 of 40,100)');
    expect(second).toContain('b'.repeat(MAX_OUTPUT - 1));
    const last = partAnswer(kept, { id: 'r1', part: '3' }, 'Copilot').lines[0] ?? '';
    expect(last).toContain('This is the last part.');
    expect(last).toContain('[End of part 3 of 3: the whole result has now been read.]');
    expect(partAnswer(kept, { id: 'r1', part: 4 }, 'Copilot').lines[0]).toBe('Result r1 has parts 1 to 3.');
    expect(partAnswer(kept, { id: 'r9', part: 1 }, 'Copilot').lines[0]).toContain('No kept result "r9"');
  });

  it('leaves a short result as it is and keeps nothing', () => {
    const kept = keptResults();
    expect(firstPart(kept, 'atlassian__search', answer('short')).lines).toEqual(['short']);
    expect(kept.byId.size).toBe(0);
  });
});
