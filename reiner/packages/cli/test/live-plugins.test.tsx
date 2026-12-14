/**
 * @file Tests that a live plugin (one that acts on its own, as voice does) waits for a slash command to end,
 * even one that has cleared its spinner, and gets its `idle` only once the command is done.
 * @see {@link ../../../docs/architecture/plugins.md#live-plugins | Plugins: live plugins}
 */
import { execFileSync } from 'node:child_process';
import type { PluginLiveHost, ReinerPlugin } from '@co-reiner/core';
import { render } from 'ink-testing-library';
import { afterEach, describe, expect, it } from 'vitest';
import { setPlugins } from '../src/plugins.ts';
import { openSession } from '../src/session.ts';
import { App } from '../src/tui/App.tsx';
import { fakeHarness } from './support/fake-harness.ts';
import { noGlobal, tick, tmp, typeAndEnter, until } from './support/tui.ts';

afterEach(() => setPlugins([]));

describe('live plugins and slash commands', () => {
  it('count a running command as busy, spinner or not, and get idle after it', async () => {
    let host: PluginLiveHost | undefined;
    let release: () => void = () => {};
    const busyDuring: boolean[] = [];
    let idles = 0;
    const plugin: ReinerPlugin = {
      id: 'live',
      commands: [
        {
          name: 'slow',
          description: 'Clears its spinner, then keeps working',
          run: async (_s, h) => {
            h.busy('Saving…');
            h.busy(null);
            busyDuring.push(host?.busyNow() ?? false);
            await new Promise<void>((resolve) => {
              release = resolve;
            });
          },
        },
      ],
      start: () => ({
        live: (h) => {
          host = h;
        },
        idle: () => {
          idles++;
        },
        toolNames: async () => [],
        promptLine: async () => '',
        promptSent: () => {},
        call: async () => ({ lines: [], summary: '' }),
        status: () => undefined,
        close: async () => {},
      }),
    };
    // Plugin commands come from the plugins this run has.
    setPlugins([plugin]);
    const a = fakeHarness('alpha', 'Alpha Harness');
    const root = await tmp();
    execFileSync('git', ['init', '-q'], { cwd: root, windowsHide: true });
    const session = await openSession(root, {
      registry: [a.entry],
      globalConfigFile: noGlobal,
      plugins: [plugin],
    });
    const { stdin } = render(<App session={session} autoStart={false} />);
    await tick();
    await until(() => !!host);
    const before = idles;
    await typeAndEnter(stdin, '/slow');
    await until(() => busyDuring.length > 0);
    expect(busyDuring).toEqual([true]);
    await tick(100);
    expect(idles).toBe(before);
    release();
    await until(() => idles > before);
    expect(host?.busyNow()).toBe(false);
  });
});
