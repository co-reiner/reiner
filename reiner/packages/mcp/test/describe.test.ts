/**
 * @file Tests what an uploaded MCP result is said to hold: JSON with its keys and the path of its main text
 * (a Confluence page's body), an array, and plain text, Markdown or HTML.
 * @see {@link ../../../docs/architecture/tool-protocol.md#external-tools-mcp | Tool protocol: external tools (MCP)}
 */
import { describe, expect, it } from 'vitest';
import { describeResult } from '../src/plugin/describe.ts';

describe('what an uploaded result holds', () => {
  it('names the keys of a JSON result and the path of its main text', () => {
    const body = `# Template governance\n\n- Rule one\n- Rule two\n${'More text. '.repeat(100)}`;
    const page = {
      data: { id: '123', title: 'Governance', body: { representation: 'markdown', value: body } },
    };
    expect(describeResult(JSON.stringify(page))).toBe(
      `It holds a JSON object (the tool's raw output) with the top-level keys data; parse it as JSON. The main text is the string at data.body.value (${body.length.toLocaleString('en-AU')} characters, Markdown).`,
    );
  });

  it('describes a JSON array, and text as HTML, Markdown or plain', () => {
    expect(describeResult('[{"a":1},{"a":2}]')).toBe('It holds a JSON array of 2 items; parse it as JSON.');
    expect(describeResult('<html><body><p>x</p></body></html>')).toBe('It holds HTML, 1 line.');
    expect(describeResult('# Title\n\n- item\n- item')).toBe('It holds Markdown, 4 lines.');
    expect(describeResult('just words\nand more')).toBe('It holds plain text, 2 lines.');
  });
});
