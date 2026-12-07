/**
 * @file What an uploaded MCP result holds, in a sentence or two for the model: JSON with its top-level keys
 * and where its longest text is (a Confluence page's body is `data.body.value`), or plain text with its line
 * count, and whether that text reads as Markdown or HTML.
 * @see {@link ../../../../docs/architecture/tool-protocol.md#external-tools-mcp | Tool protocol: external tools (MCP)}
 */

const n = (x: number) => x.toLocaleString('en-AU');

/** How a piece of text reads: HTML, Markdown, or plain. */
function kindOf(text: string): string {
  if (/^\s*</.test(text) && /<\/?[a-z][\w-]*[\s>]/i.test(text)) return 'HTML';
  if (/^#{1,6} |\n#{1,6} |\n[-*] |\n\d+\. |\n\|.*\|/m.test(text)) return 'Markdown';
  return 'plain text';
}

/** The longest string in a JSON value, by its path (`data.body.value`, `items[0].text`), looking a few levels down. */
function longestText(value: unknown, at = '', depth = 0): { path: string; text: string } | undefined {
  if (typeof value === 'string') return { path: at, text: value };
  if (depth > 6 || value === null || typeof value !== 'object') return undefined;
  let best: { path: string; text: string } | undefined;
  const entries = Array.isArray(value)
    ? value.slice(0, 50).map((v, i) => [`${at}[${i}]`, v] as const)
    : Object.entries(value).map(([k, v]) => [at ? `${at}.${k}` : k, v] as const);
  for (const [p, v] of entries) {
    const found = longestText(v, p, depth + 1);
    if (found && (!best || found.text.length > best.text.length)) best = found;
  }
  return best;
}

/** One or two sentences on what the result holds, so the model knows how to read the file. */
export function describeResult(output: string): string {
  let json: unknown;
  try {
    json = JSON.parse(output);
  } catch {
    const lines = output.split('\n').length;
    return `It holds ${kindOf(output)}, ${n(lines)} line${lines === 1 ? '' : 's'}.`;
  }
  const shape = Array.isArray(json)
    ? `a JSON array of ${n(json.length)} items`
    : json && typeof json === 'object'
      ? `a JSON object (the tool's raw output) with the top-level keys ${Object.keys(json).slice(0, 12).join(', ')}`
      : 'a JSON value';
  const longest = longestText(json);
  const where =
    longest?.path && longest.text.length > 200
      ? ` The main text is the string at ${longest.path} (${n(longest.text.length)} characters, ${kindOf(longest.text)}).`
      : '';
  return `It holds ${shape}; parse it as JSON.${where}`;
}
