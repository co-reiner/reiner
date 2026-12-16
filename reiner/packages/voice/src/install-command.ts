/**
 * @file `/voice install [force]`: sets up the engine, skipping each part that already works unless forced,
 * then writes the voice settings, with comments, into the project's config so they can be changed there.
 * @see {@link ../docs/voice.md#installing | Voice mode: installing}
 */
import { addConfigDefaults, type PluginCommandHost } from '@co-reiner/core';
import { voiceDefaults } from './defaults.ts';
import type { VoiceSession } from './session.ts';
import { installEngine } from './setup.ts';

/** The voice settings into the project's config; ones already set stay as they are. */
async function writeDefaults(s: VoiceSession, host: PluginCommandHost): Promise<void> {
  const added = await addConfigDefaults(s.ctx.configFile, ['voice'], voiceDefaults(s.settings()));
  await s.reload();
  host.print({
    kind: 'info',
    text: added.length
      ? `Added the voice settings to ${s.ctx.configFile} (${added.join(', ')}), each with a comment; change them there.`
      : `The voice settings are already in ${s.ctx.configFile}.`,
  });
}

export async function installCommand(
  s: VoiceSession,
  host: PluginCommandHost,
  [arg]: string[],
): Promise<void> {
  if (arg && arg !== 'force') {
    host.print({ kind: 'error', text: 'Use /voice install, or /voice install force to redo every step.' });
    return;
  }
  const force = arg === 'force';
  try {
    const { gpu, aec, skipped } = await installEngine(
      (text) => host.busy(text),
      s.settings(),
      undefined,
      force,
    );
    const kept = skipped.length
      ? ` Already working, so skipped: ${skipped.join(', ')} (/voice install force redoes them).`
      : '';
    host.print({
      kind: 'success',
      text: `The voice engine is installed (${gpu ? 'NVIDIA GPU' : 'CPU only'}${aec ? ', echo cancellation' : ''}).${kept} /voice start begins.`,
    });
  } finally {
    host.busy(null);
  }
  await writeDefaults(s, host);
}
