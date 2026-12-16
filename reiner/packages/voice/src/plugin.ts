/**
 * @file The voice plugin: `/voice`, the `voice__speak` tool and the status badge. A host knows it only through
 * the plugin contract in core; it is added on demand (`/plugin add voice`), not bundled.
 * @see {@link ../docs/voice.md | Voice mode}
 * @see {@link ../../../docs/architecture/plugins.md#live-plugins | Plugins: live plugins}
 */
import type { ReinerPlugin } from '@co-reiner/core';
import { voiceCommand } from './command.ts';
import { readVoiceSettings } from './config.ts';
import { voiceDefaults } from './defaults.ts';
import { startVoiceSession } from './session.ts';

export const voicePlugin: ReinerPlugin = {
  id: 'voice',
  commands: [voiceCommand],
  start: (ctx) => startVoiceSession(ctx),
  defaults: (config) => ({ block: 'voice', settings: voiceDefaults(readVoiceSettings(config)) }),
};
