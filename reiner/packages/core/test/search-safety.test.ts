/**
 * @file Tests that a pattern from the model cannot freeze or break a round of tool calls: runaway regular
 * expressions and globs are refused, and a search call that fails is answered with the error.
 * @see {@link ../../../docs/architecture/file-exchange.md#tools | File exchange: tools}
 * @see {@link ../../../docs/architecture/tool-protocol.md#who-answers-a-call | Tool protocol: who answers a call}
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { extractToolCalls, grepFiles, runSearchTools } from '../src/index.ts';
import { canBacktrackBadly } from '../src/tools/regex-safety.ts';

const dirs: string[] = [];
const tmp = () => {
  const d = mkdtempSync(path.join(os.tmpdir(), 'reiner-safety-'));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});
const nl = String.fromCharCode(10);
const calls = (...list: [string, Record<string, unknown>][]) =>
  extractToolCalls(
    list
      .map(([name, args]) => ['```reiner-tool', JSON.stringify({ name, arguments: args }), '```'].join(nl))
      .join(nl),
  );

describe('regular expressions from the model', () => {
  it('refuses a repeated group that holds a repeat or an alternative', () => {
    for (const bad of ['(-+)+x', '(a*)*b', '(?:a+){2,}', '(a|aa)+$', '((a+)b)*', '(\\w+\\s?)+$', '(a+)+?'])
      expect(canBacktrackBadly(bad), bad).toBe(true);
  });

  it('lets ordinary expressions through', () => {
    for (const fine of [
      'needle',
      '^import\\s+\\{[^}]*\\}',
      '(foo|bar)\\s+baz',
      '(a+)?b',
      '(abc)+',
      'a{2,5}b*',
      '[(a+)+]+',
      '\\(a+\\)+',
      '(?<name>\\w+)=',
      'x{,}(a|b)',
    ])
      expect(canBacktrackBadly(fine), fine).toBe(false);
  });

  it('grep answers a runaway expression at once, with what to do about it', async () => {
    const root = tmp();
    execFileSync('git', ['init', '-q'], { cwd: root });
    await writeFile(path.join(root, 'a.txt'), `${'-'.repeat(40)}${nl}`);
    const started = Date.now();
    await expect(grepFiles(root, '(-+)+x')).rejects.toThrow(/Simplify the pattern/);
    expect(Date.now() - started).toBeLessThan(2000);
  });
});

describe('globs from the model', () => {
  it('refuses too many brace groups, and a pattern that cannot be read', () => {
    expect(calls(['glob', { pattern: '{?,?}'.repeat(24) }]).errors[0]).toMatch(/"\{a,b\}" groups/);
    expect(calls(['glob', { pattern: 'src/[z-a].ts' }]).errors[0]).toMatch(/not a valid glob/);
    expect(calls(['grep', { pattern: 'x', glob: '[z-a]' }]).errors[0]).toMatch(/not a valid glob/);
    expect(calls(['glob', { pattern: '*.{ts,tsx}' }]).calls).toHaveLength(1);
  });
});

describe('a search call that fails', () => {
  it('is answered with the error, so every call of the round gets its answer', async () => {
    // Not a git repository: nothing may be listed from it.
    const root = tmp();
    const parsed = calls(['glob', { pattern: '*.ts' }], ['list_files', {}], ['grep', { pattern: '(' }]);
    const done = await runSearchTools(parsed, { root, who: 'Copilot', settings: async () => ({}) });
    const outputs = done.prepared.prompt
      .split(nl)
      .filter((l) => l.startsWith('{'))
      .map((l) => JSON.parse(l) as { call_id: string; output: string });
    expect(outputs.map((o) => o.call_id)).toEqual(['call_1', 'call_2', 'call_3']);
    expect(outputs[0]?.output).toMatch(/git repository/);
    expect(outputs[1]?.output).toMatch(/git repository/);
    expect(done.summary).toHaveLength(3);
  });
});
