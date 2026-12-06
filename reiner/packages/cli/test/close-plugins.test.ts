/**
 * @file Tests that a run closes every plugin's session before the process exits, and never hangs on one.
 * @see {@link ../../../docs/architecture/cli-ux.md#one-shot-reiner-command | CLI and TUI: one-shot commands}
 * @see {@link ../../../docs/architecture/plugins.md#the-contract | Plugins: the contract}
 */
import { describe, expect, it } from 'vitest';
import { closePlugins } from '../src/bin/context.ts';

type Plugins = Parameters<typeof closePlugins>[0];

/** A session's plugins, each with only the `close` the run calls. */
const plugins = (...closes: (() => Promise<void>)[]) =>
  ({ plugins: closes.map((close) => ({ session: { close } })) }) as unknown as Plugins;

describe('closing the plugins of a run', () => {
  it('closes every session, and one that fails does not stop the others', async () => {
    const closed: string[] = [];
    await closePlugins(
      plugins(
        async () => void closed.push('first'),
        async () => {
          throw new Error('the server did not answer');
        },
        async () => void closed.push('third'),
      ),
      1000,
    );
    expect(closed).toEqual(['first', 'third']);
  });

  it('gives up waiting after the limit, so the exit is not held up', async () => {
    const started = Date.now();
    await closePlugins(
      plugins(() => new Promise<void>(() => {})),
      50,
    );
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it('does nothing without plugins', async () => {
    await expect(closePlugins(plugins(), 50)).resolves.toBeUndefined();
  });
});
