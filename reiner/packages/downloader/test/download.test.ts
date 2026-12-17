/**
 * @file Tests the download tool: the tools line, a download saved inside the project after a yes, a no, paths
 * outside the project or into `.reiner`, a URL that is not http, a server error, replacing a file (the old
 * one goes to the recycle bin), a folder as the target, and redirects (followed only on the same origin).
 * @see {@link ../../../docs/architecture/tool-protocol.md#downloading-files | Tool protocol: downloading files}
 */
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { PluginContext, PluginHost } from '@co-reiner/core';
import { describe, expect, it } from 'vitest';
import { DOWNLOAD_TOOL, startDownloadSession } from '../src/plugin.ts';

async function setup(answer = true, off: string[] = []) {
  const root = await mkdtemp(path.join(tmpdir(), 'reiner-download-'));
  await mkdir(path.join(root, '.reiner'));
  const asked: string[] = [];
  const sent: { url: string; headers: unknown }[] = [];
  const trashed: string[] = [];
  const fetcher = (async (url: URL, init?: RequestInit) => {
    sent.push({ url: String(url), headers: init?.headers });
    if (String(url).includes('missing'))
      return new Response('<html><body><h1>Page not found</h1><p>The export has expired.</p></body></html>', {
        status: 404,
        statusText: 'Not Found',
        headers: { 'content-type': 'text/html' },
      });
    if (String(url).includes('private'))
      return new Response('', { status: 401, headers: { 'www-authenticate': 'Bearer realm="api"' } });
    if (String(url).includes('nowhere')) {
      const cause = Object.assign(new Error('getaddrinfo ENOTFOUND nowhere.example'), { code: 'ENOTFOUND' });
      throw new TypeError('fetch failed', { cause });
    }
    const to = String(url).includes('loop') ? '/loop' : new URL(url).searchParams.get('to');
    if (to) return new Response(null, { status: 302, headers: { location: to } });
    return new Response('the article', { headers: { 'content-type': 'application/msword' } });
  }) as typeof fetch;
  const ctx = {
    projectRoot: root,
    reinerDir: path.join(root, '.reiner'),
    configFile: path.join(root, '.reiner', 'config.jsonc'),
    version: '0',
    readConfig: async () => ({ tools: { off } }),
  } as PluginContext;
  const host = {
    harnessName: 'Copilot',
    print: () => {},
    busy: () => {},
    confirm: async (q: string) => {
      asked.push(q);
      return answer;
    },
  } as PluginHost;
  const session = startDownloadSession(ctx, {
    fetcher,
    trash: async (files) => void trashed.push(...files),
  });
  const call = (args: Record<string, unknown>) => session.call(DOWNLOAD_TOOL, args, host);
  return { root, session, call, asked, sent, trashed, host };
}

describe('the download tool', () => {
  it('is named in the tools line once per chat, unless turned off', async () => {
    const t = await setup();
    expect(await t.session.promptLine('c1', t.host)).toContain(
      `One more tool you can call the same way: ${DOWNLOAD_TOOL}`,
    );
    t.session.promptSent('c1');
    expect(await t.session.promptLine('c1', t.host)).toBe('');
    const off = await setup(true, [DOWNLOAD_TOOL]);
    expect(await off.session.promptLine('c1', off.host)).toBe('');
  });

  it('asks with the whole URL and each header and its value, then saves into the project', async () => {
    const t = await setup();
    const answer = await t.call({
      url: 'https://example.atlassian.net/export/123.doc?format=word&key=abc#top',
      path: 'docs/article.doc',
      headers: { Authorization: 'Bearer secret' },
    });
    expect(t.asked[0]).toBe(
      'Copilot asks to download https://example.atlassian.net/export/123.doc?format=word&key=abc with the headers Authorization: Bearer secre… (13 characters) to docs/article.doc. Allow?',
    );
    expect(answer.lines[0]).toBe('Saved docs/article.doc (11 bytes, application/msword).');
    expect(answer.summary).not.toContain('secret');
    expect(await readFile(path.join(t.root, 'docs', 'article.doc'), 'utf8')).toBe('the article');
    expect(t.sent[0]?.headers).toEqual({ Authorization: 'Bearer secret' });
  });
});

describe('the download tool: what is shown, folders and redirects', () => {
  it('cuts a long header value in the question and says how long it is', async () => {
    const t = await setup(false);
    await t.call({
      url: 'http://example.com/a',
      path: 'a.txt',
      headers: { 'X-Note': 'n'.repeat(300), A: 'b', Authorization: `Bearer ${'t'.repeat(40)}` },
    });
    // A sign-in header shows only its start: the token is never on screen whole.
    expect(t.asked[0]).toBe(
      `Copilot asks to download http://example.com/a with the headers X-Note: ${'n'.repeat(80)}… (300 characters); A: b; Authorization: Bearer ttttt… (47 characters) to a.txt. Allow?`,
    );
  });

  it('refuses a path that is an existing folder, without asking', async () => {
    const t = await setup();
    await mkdir(path.join(t.root, 'docs'));
    await writeFile(path.join(t.root, 'docs', 'kept.txt'), 'kept');
    const answer = await t.call({ url: 'https://example.com/a', path: 'docs' });
    expect(answer.lines[0]).toBe(
      'Not downloaded: docs is a folder. Give the path of a file, such as docs/<name>.',
    );
    expect(t.asked).toHaveLength(0);
    expect(t.sent).toHaveLength(0);
    expect(t.trashed).toEqual([]);
    expect(await readFile(path.join(t.root, 'docs', 'kept.txt'), 'utf8')).toBe('kept');
  });

  it('follows a redirect on the same origin, with the headers', async () => {
    const t = await setup();
    const answer = await t.call({
      url: 'https://example.com/start?to=/files/a.doc',
      path: 'a.doc',
      headers: { Authorization: 'Bearer secret' },
    });
    expect(answer.lines[0]).toBe('Saved a.doc (11 bytes, application/msword).');
    expect(t.sent.map((x) => x.url)).toEqual([
      'https://example.com/start?to=/files/a.doc',
      'https://example.com/files/a.doc',
    ]);
    expect(t.sent[1]?.headers).toEqual({ Authorization: 'Bearer secret' });
  });

  it('does not follow a redirect to another origin, and answers with the new URL', async () => {
    const t = await setup();
    for (const to of [
      'http://127.0.0.1:8080/admin',
      'http://169.254.169.254/latest',
      'http://example.com/a',
    ]) {
      t.sent.length = 0;
      const answer = await t.call({
        url: `https://example.com/start?to=${encodeURIComponent(to)}`,
        path: 'a.doc',
        headers: { Authorization: 'Bearer secret' },
      });
      expect(answer.lines[0]).toBe(
        `Not downloaded: The server redirects to another site: ${to} It was not followed. To download from there, call ${DOWNLOAD_TOOL} again with that URL; the user is asked again.`,
      );
      expect(t.sent).toHaveLength(1);
    }
    expect(existsSync(path.join(t.root, 'a.doc'))).toBe(false);
  });

  it('gives up on a redirect that never ends', async () => {
    const t = await setup();
    const answer = await t.call({ url: 'https://example.com/loop', path: 'a.doc' });
    expect(answer.lines[0]).toBe('Not downloaded: The server redirected more than 5 times.');
    expect(t.sent).toHaveLength(6);
  });
});

describe('the download tool: a no, refusals and replacing', () => {
  it('downloads nothing when the user says no', async () => {
    const t = await setup(false);
    const answer = await t.call({ url: 'https://example.com/a.pdf', path: 'a.pdf' });
    expect(answer.lines[0]).toContain('The user declined the download');
    expect(t.sent).toHaveLength(0);
    expect(existsSync(path.join(t.root, 'a.pdf'))).toBe(false);
  });

  it('refuses paths outside the project or into .reiner, and URLs that are not http, without asking', async () => {
    const t = await setup();
    for (const p of ['../outside.txt', '.reiner/config.jsonc', 'C:/Windows/x.txt']) {
      expect((await t.call({ url: 'https://example.com/a', path: p })).lines[0]).toMatch(/^Not downloaded: /);
    }
    expect((await t.call({ url: 'file:///etc/passwd', path: 'a.txt' })).lines[0]).toContain(
      'Only http and https',
    );
    expect(t.asked).toHaveLength(0);
    expect(t.sent).toHaveLength(0);
  });

  it('stages in a private folder of its own, leaving nothing behind and touching no file already there', async () => {
    const t = await setup();
    await mkdir(path.join(t.root, 'docs'));
    // A file where an older version staged its download: never written through or removed now.
    await writeFile(path.join(t.root, 'docs', `a.doc.download-${process.pid}`), 'someone else');
    await t.call({ url: 'https://example.com/a', path: 'docs/a.doc' });
    await t.call({ url: 'https://example.com/missing', path: 'docs/b.doc' });
    const left = await readdir(path.join(t.root, 'docs'));
    expect(left.sort()).toEqual(['a.doc', `a.doc.download-${process.pid}`]);
    expect(await readFile(path.join(t.root, 'docs', `a.doc.download-${process.pid}`), 'utf8')).toBe(
      'someone else',
    );
  });

  it('passes a server error back, and moves a replaced file to the recycle bin', async () => {
    const t = await setup();
    expect((await t.call({ url: 'https://example.com/missing', path: 'a.txt' })).lines[0]).toBe(
      'Not downloaded: The server answered 404 Not Found: nothing is at that URL; the link may have expired. Content type: text/html. Body: Page not found The export has expired.',
    );
    expect((await t.call({ url: 'https://example.com/private', path: 'a.txt' })).lines[0]).toBe(
      'Not downloaded: The server answered 401: it needs a sign-in (WWW-Authenticate: Bearer realm="api"). Content type: text/plain;charset=UTF-8. The body was empty or not text.',
    );
    // Node's bare "fetch failed" is never all the model gets: the cause and its code come with it.
    expect((await t.call({ url: 'https://nowhere.example/a', path: 'a.txt' })).lines[0]).toBe(
      'Not downloaded: Could not reach nowhere.example: the host name was not found. Check the URL; the site may only exist on an internal network [ENOTFOUND]. (getaddrinfo ENOTFOUND nowhere.example)',
    );
    await writeFile(path.join(t.root, 'old.doc'), 'old');
    await t.call({ url: 'https://example.com/new', path: 'old.doc' });
    expect(t.asked.at(-1)).toContain('It replaces the file there; the old one goes to the recycle bin.');
    expect(t.trashed).toEqual([path.join(t.root, 'old.doc')]);
    expect(await readFile(path.join(t.root, 'old.doc'), 'utf8')).toBe('the article');
  });
});
