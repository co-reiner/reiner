/**
 * @file `/voice noise …`: what counts as speech. Noise suppression, how sure the speech detector must be, a
 * noise gate and dropping very short bits; each takes effect at the next `/voice start`.
 * @see {@link ../docs/voice.md#noise | Voice mode: noise}
 */
import { type PluginCommandHost, setConfigValue } from '@co-reiner/core';
import { NOISE_LEVELS } from './config.ts';
import type { VoiceSession } from './session.ts';

const USAGE =
  'Use /voice noise suppression off|low|moderate|high|veryHigh · threshold <0.05–0.95> · gate <dB, e.g. -50>|off · minwords <1–10>.';

const save = async (s: VoiceSession, key: string, value: unknown) => {
  await setConfigValue(s.ctx.configFile, ['voice', 'noise', key], value);
  await s.reload();
};

/** The noise settings as one line. */
export function noiseLine(s: VoiceSession): string {
  const n = s.settings().noise;
  return `Noise: suppression ${n.suppression}, speech threshold ${n.vadThreshold}, gate ${n.gateDb === undefined ? 'off' : `${n.gateDb} dB`}, at least ${n.minWords} word${n.minWords === 1 ? '' : 's'} per line.`;
}

export async function noiseCommand(s: VoiceSession, host: PluginCommandHost, args: string[]): Promise<void> {
  const [what, value] = args;
  const later = s.state() === 'off' ? '' : ' It takes effect after /voice stop and /voice start.';
  const done = async (key: string, v: unknown) => {
    await save(s, key, v);
    host.print({ kind: 'success', text: `${noiseLine(s)}${later}` });
  };
  switch (what?.toLowerCase()) {
    case undefined:
      host.print({ kind: 'info', text: noiseLine(s) });
      host.print({ kind: 'info', text: USAGE });
      return;
    case 'suppression': {
      const level = NOISE_LEVELS.find((l) => l.toLowerCase() === value?.toLowerCase());
      return level ? done('suppression', level) : host.print({ kind: 'error', text: USAGE });
    }
    case 'threshold': {
      const n = Number(value);
      return n >= 0.05 && n <= 0.95 ? done('vadThreshold', n) : host.print({ kind: 'error', text: USAGE });
    }
    case 'gate': {
      if (value?.toLowerCase() === 'off') return done('gateDb', undefined);
      const n = Number(value);
      return n >= -90 && n <= -10 ? done('gateDb', n) : host.print({ kind: 'error', text: USAGE });
    }
    case 'minwords': {
      const n = Number(value);
      return Number.isInteger(n) && n >= 1 && n <= 10
        ? done('minWords', n)
        : host.print({ kind: 'error', text: USAGE });
    }
    default:
      host.print({ kind: 'error', text: USAGE });
  }
}
