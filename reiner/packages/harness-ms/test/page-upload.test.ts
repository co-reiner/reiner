/**
 * @file Tests matching uploads to attachment chips: whole names only (report-summary.txt never stands for
 * report.txt), OneDrive's renamed duplicates, and one chip per file, so two uploads of one name need two.
 * @see {@link ../docs/file-exchange.md#packs-zipdocx | Copilot file exchange: packs}
 */
import { describe, expect, it } from 'vitest';
import { namesFile, storedCount } from '../src/copilot/page-upload.ts';

const chip = (name: string, ready = true) => ({ names: [name], ready });

describe('matching uploads to chips', () => {
  it('takes whole names, and OneDrive renaming a duplicate', () => {
    expect(namesFile('report.txt', 'report.txt')).toBe(true);
    expect(namesFile('report-summary.txt', 'report.txt')).toBe(false);
    expect(namesFile('proj.zip 1.docx', 'proj.zip.docx')).toBe(true);
    expect(namesFile('proj.zip 1.docx', 'other.zip.docx')).toBe(false);
  });

  it('counts a file as stored only with a ready chip of its own', () => {
    // report.txt is still uploading; the ready report-summary.txt does not stand in for it.
    const chips = [chip('report-summary.txt'), chip('report.txt', false)];
    expect(storedCount(chips, ['report.txt', 'report-summary.txt'])).toBe(1);
    // Two results of one MCP tool: one ready chip covers one of them, not both.
    const same = 'atlassian__search-result.txt';
    expect(storedCount([chip(same)], [same, same])).toBe(1);
    expect(storedCount([chip(same), chip(same)], [same, same])).toBe(2);
  });
});
