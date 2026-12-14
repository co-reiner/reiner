/**
 * @file Tests for converting a captured Copilot reply, with its code block widgets, to markdown.
 * @see {@link ../docs/module.md#sending-and-reading | Copilot module: sending and reading}
 * @see {@link ../../../docs/architecture/modules.md#reading-replies | Harness modules: reading replies}
 */
import { describe, expect, it } from 'vitest';
import { replyHtmlToMarkdown } from '../src/copilot/markdown.ts';

// Shape of a real reply captured from Copilot (icons and class names trimmed).
const REPLY = `<div><h1>Heading</h1>
<ul><li>Item 1</li><li>Item 2</li></ul>
<div><div id="code-block-host-x" role="group" aria-label="Code Preview" tabindex="-1"><div><div role="presentation">
<div aria-live="assertive"></div><div role="status" aria-live="polite">Copied</div>
<div data-testid="one-copilot-code-identity"><svg></svg><span>Python</span></div>
<button type="button" aria-label="Copy code"><span><svg></svg></span></button>
<button type="button" aria-label="More options"></button>
<div tabindex="0" role="textbox" aria-label="Code editor">
<div data-line-number="1"></div><div data-line-index="0">def hi():</div>
<div data-line-number="2"></div><div data-line-index="1">    print("hello")</div>
</div></div></div></div></div>
<p>Done with <strong>bold</strong> and <code>inline</code>.</p></div>`;

describe('replyHtmlToMarkdown', () => {
  it('rebuilds headings, lists, code fences and inline formatting', () => {
    expect(replyHtmlToMarkdown(REPLY)).toBe(
      [
        '# Heading',
        '',
        '-   Item 1',
        '-   Item 2',
        '',
        '```python',
        'def hi():',
        '    print("hello")',
        '```',
        '',
        'Done with **bold** and `inline`.',
      ].join('\n'),
    );
  });

  it('keeps consecutive blank lines inside a code block, and collapses them outside', () => {
    const html = `<div><p>Before</p><p></p><p></p>
<div role="group" aria-label="Code Preview"><div data-testid="one-copilot-code-identity"><span>Diff</span></div>
<div data-line-index="0">first</div><div data-line-index="1"></div><div data-line-index="2"></div>
<div data-line-index="3"></div><div data-line-index="4">last</div></div>
<p>After</p></div>`;
    const markdown = replyHtmlToMarkdown(html);
    expect(markdown).toContain(['```diff', 'first', '', '', '', 'last', '```'].join('\n'));
    expect(markdown.replace(/```[\s\S]*?```/, 'CODE')).not.toMatch(/\n{3,}/);
    expect(markdown.startsWith('Before')).toBe(true);
    expect(markdown.endsWith('After')).toBe(true);
  });

  it('reads the current code block, which has no role, and takes its language from the notice', () => {
    // Shape captured from Copilot (icons and class names trimmed): the label shows Copilot's guess, and a
    // notice inside the block names the real language.
    const html = `<div><p>Before</p><div tabindex="-1"><div><div aria-live="assertive"></div></div><div><div><div>
<div data-testid="one-copilot-code-identity"><svg></svg><span>TypeScript</span></div>
<div><button type="button" aria-label="Copy code"></button></div></div></div>
<div><div role="group" aria-labelledby="fui-x"><div><svg></svg></div>
<div data-testid="message-bar-body-info" tabindex="0">reiner-tool isn’t fully supported. Syntax highlighting is based on TypeScript.</div>
<div><button type="button" aria-label="Dismiss info message"></button></div></div></div>
<div><div data-virtualized-code-find-root="true"><div tabindex="0" role="textbox" aria-label="Code editor">
<div data-line-number="1"></div><div data-line-index="0">{"name":"share_folder","arguments":{"path":"src"}}</div>
</div></div></div></div></div><p>After</p></div>`;
    const markdown = replyHtmlToMarkdown(html);
    expect(markdown).toContain(
      ['```reiner-tool', '{"name":"share_folder","arguments":{"path":"src"}}', '```'].join('\n'),
    );
    expect(markdown).not.toContain('fully supported');
    expect(markdown).not.toContain('TypeScript');
    expect(markdown.startsWith('Before')).toBe(true);
    expect(markdown.endsWith('After')).toBe(true);
  });

  it('takes the label when the current code block has no notice', () => {
    const html = `<div><div><div><div data-testid="one-copilot-code-identity"><span>Python</span></div></div>
<div><div data-line-index="0">print(1)</div></div></div></div>`;
    expect(replyHtmlToMarkdown(html)).toBe(['```python', 'print(1)', '```'].join('\n'));
  });

  it('keeps plain paragraphs as they are', () => {
    expect(replyHtmlToMarkdown('<div><p>pong</p></div>')).toBe('pong');
  });
});
