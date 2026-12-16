/**
 * @file The `voice` block of a project's config: the name the room calls the model by, the voice it speaks
 * with, the speech models and where they run, and how the conversation reaches the model.
 * @see {@link ../docs/voice.md#settings | Voice mode: settings}
 */
import { z } from 'zod';

/**
 * The speech-to-text models voice mode offers. Only ones that keep speaker labels are listed, so
 * `/voice stt` can never trade the room's speakers away. English only: the model does not switch language
 * on an accent.
 */
export const STT_MODELS = [
  { id: 'nvidia/parakeet-tdt-0.6b-v2', note: 'English, with speakers from the live Sortformer diarizer' },
] as const;

/** A few of Kokoro's voices; any other Kokoro voice name works too, downloaded on first use. */
export const SPEAKERS = [
  { id: 'af_heart', note: 'American English, female' },
  { id: 'af_bella', note: 'American English, female' },
  { id: 'am_michael', note: 'American English, male' },
  { id: 'am_fenrir', note: 'American English, male' },
  { id: 'bf_emma', note: 'British English, female' },
  { id: 'bm_george', note: 'British English, male' },
] as const;

const Device = z.enum(['auto', 'gpu', 'cpu']);

/** Noise suppression levels, from none to the strongest. */
export const NOISE_LEVELS = ['off', 'low', 'moderate', 'high', 'veryHigh'] as const;
export type Device = z.infer<typeof Device>;

export const VoiceSettings = z.object({
  /** What the room calls the model; a sentence with it asks the model to act. */
  name: z.string().min(2).max(30).default('Assistant'),
  /** What speech-to-text may hear instead of the name (an accent, a near word); they count as the name. */
  aliases: z.array(z.string().min(2)).default([]),
  /** The Kokoro voice. */
  speaker: z.string().min(2).default('af_heart'),
  speed: z.number().min(0.5).max(2).default(1),
  stt: z
    .object({
      model: z.string().default(STT_MODELS[0].id),
      device: Device.default('auto'),
    })
    .prefault({}),
  tts: z
    .object({
      model: z.string().default('hexgrad/Kokoro-82M'),
      device: Device.default('auto'),
    })
    .prefault({}),
  /**
   * A gap in speaking (seconds), counted from when the last line's speech ended, before what was said goes
   * to the model; long enough that someone who pauses after the name can finish the sentence.
   */
  pauseSeconds: z.number().min(0.5).max(10).default(2),
  /** Send the conversation now and then even when nobody says the name, so the model can ask for files. */
  follow: z.boolean().default(true),
  /** How much conversation (seconds) gathers before it goes without the name being said. */
  followSeconds: z.number().int().min(20).max(600).default(60),
  /** When following along, a silence this long (seconds) sends what gathered sooner, if it has a few words. */
  followSilenceSeconds: z.number().min(3).max(120).default(10),
  /** Stop speaking when someone talks over it (a few words from a person, not noise). Off: Esc only. */
  bargeIn: z.boolean().default(false),
  bargeInWords: z.number().int().min(2).max(10).default(3),
  /**
   * Captions: what the room says shows above the prompt for a few seconds instead of in the transcript (the
   * voice log keeps every line). `lines` is how many show at once.
   */
  captions: z
    .object({
      on: z.boolean().default(false),
      lines: z.number().int().min(1).max(5).default(1),
      seconds: z.number().min(1).max(30).default(3),
    })
    .prefault({}),
  /** What counts as speech: noise suppression, the speech detector's threshold, a gate, short bits. */
  noise: z
    .object({
      /** WebRTC noise suppression (needs the echo-cancellation package `/voice install` adds). */
      suppression: z.enum(NOISE_LEVELS).default('moderate'),
      /** How sure the speech detector must be (0.05–0.95): higher ignores more background talk and noise. */
      vadThreshold: z.number().min(0.05).max(0.95).default(0.5),
      /** Sound quieter than this (dBFS, e.g. -50) is silenced first; off when left out. */
      gateDb: z.number().min(-90).max(-10).optional(),
      /** Segments with fewer words are dropped (coughs, "mm"). */
      minWords: z.number().int().min(1).max(10).default(1),
    })
    .prefault({}),
  /** Microphone and speaker, by name or index; the system's default when left out. */
  input: z.union([z.string(), z.number()]).optional(),
  output: z.union([z.string(), z.number()]).optional(),
  /** The Python that runs the engine, when not the one `/voice install` set up. */
  python: z.string().optional(),
  /**
   * A Hugging Face token, for higher download limits (the models are public and need none): the token, or
   * `env:NAME` to read it from an environment variable. Used only when a model downloads; never shown.
   */
  hfToken: z.string().min(1).optional(),
});
export type VoiceSettings = z.infer<typeof VoiceSettings>;

/** True for a name or a Kokoro voice the settings accept: `/voice` checks before it saves, with the same limits. */
export const validName = (name: string) => VoiceSettings.shape.name.safeParse(name).success;
export const validSpeaker = (voice: string) => VoiceSettings.shape.speaker.safeParse(voice).success;

/**
 * The environment the engine and the installer run with: `HF_TOKEN` from the `hfToken` setting. An `env:NAME`
 * setting reads the variable when it is set; without a setting, an `HF_TOKEN` already in the environment
 * is passed on as it is.
 */
export function engineEnv(s: Pick<VoiceSettings, 'hfToken'>): Record<string, string> {
  const t = s.hfToken?.trim();
  if (!t) return {};
  const value = t.startsWith('env:') ? process.env[t.slice(4).trim()] : t;
  return value ? { HF_TOKEN: value } : {};
}

/** The `voice` block of a merged config, checked; a broken block says what is wrong. */
export function readVoiceSettings(config: Record<string, unknown>): VoiceSettings {
  const parsed = VoiceSettings.safeParse(config.voice ?? {});
  if (parsed.success) return parsed.data;
  const issues = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
  throw new Error(`The "voice" block in .reiner/config.jsonc is not valid: ${issues}`);
}
