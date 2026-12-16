/**
 * @file The voice settings `/voice install` writes into the project's config, each with a comment, so they
 * can be changed there. Values are the ones in effect (the global config's, else the defaults); devices, the Python and the Hugging
 * Face token are left out, since their default is to be absent.
 * @see {@link ../docs/voice.md#settings | Voice mode: settings}
 */
import type { ConfigDefault } from '@co-reiner/core';
import { NOISE_LEVELS, VoiceSettings } from './config.ts';

const COMMENTS: Record<string, string> = {
  name: 'What the room calls the model; a line with it asks the model to act (/voice name).',
  aliases: 'Other spellings speech-to-text writes for the name; each counts as the name (/voice alias).',
  speaker:
    'The Kokoro voice: af_heart, af_bella, am_michael, am_fenrir, bf_emma, bm_george, … (/voice speaker).',
  speed: 'Speaking speed, 0.5 to 2.',
  stt: 'Speech-to-text and where it runs: auto (the NVIDIA GPU when there is one) | gpu | cpu.',
  tts: 'The voice model and where it runs: auto | gpu | cpu.',
  pauseSeconds: 'A gap in speaking (seconds) before what was said goes to the model (/voice delay).',
  follow: 'Send the conversation now and then without the name, so the model can ask for files.',
  followSeconds: 'Seconds of conversation that gather before it goes without the name (at a pause).',
  followSilenceSeconds: 'Or sooner, after this many seconds of silence (with a few words gathered).',
  bargeIn: 'Talking over it stops it (a few words from a person, not noise); off: Esc only.',
  bargeInWords: 'How many words from a person stop it, when bargeIn is on.',
  captions: 'What the room says, above the prompt for a few seconds instead of in the transcript.',
  noise: `What counts as speech: suppression (${NOISE_LEVELS.join(' | ')}), detector threshold, minimum words.`,
};

/**
 * The settings to write, in the order of the docs: the ones in effect (`current`, from the global config
 * and the defaults), so writing them into the project changes nothing; the built-in defaults otherwise.
 */
export function voiceDefaults(current?: VoiceSettings): ConfigDefault[] {
  const d = current ?? VoiceSettings.parse({});
  return Object.entries(COMMENTS).map(([key, comment]) => ({
    key,
    value: d[key as keyof VoiceSettings],
    comment,
  }));
}
