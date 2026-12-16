/**
 * @file Tests the `voice` settings: the defaults, and the Hugging Face token handed to the engine and the
 * installer, from the setting itself or an environment variable it names.
 * @see {@link ../docs/voice.md#settings | Voice mode: settings}
 */
import { afterEach, describe, expect, it } from 'vitest';
import { engineEnv, readVoiceSettings } from '../src/config.ts';

afterEach(() => {
  delete process.env.REINER_TEST_HF;
});

describe('voice settings', () => {
  it('defaults to the name Assistant, the GPU when there is one, and Esc to stop speaking', () => {
    const s = readVoiceSettings({});
    expect(s).toMatchObject({
      name: 'Assistant',
      bargeIn: false,
      stt: { device: 'auto' },
      tts: { device: 'auto' },
    });
    expect(s.hfToken).toBeUndefined();
  });

  it('passes a token as HF_TOKEN, from the setting or from the variable it names', () => {
    expect(engineEnv({})).toEqual({});
    expect(engineEnv({ hfToken: 'token-for-tests' })).toEqual({ HF_TOKEN: 'token-for-tests' });
    process.env.REINER_TEST_HF = 'from-the-environment';
    expect(engineEnv({ hfToken: 'env:REINER_TEST_HF' })).toEqual({ HF_TOKEN: 'from-the-environment' });
    expect(engineEnv({ hfToken: 'env:REINER_TEST_MISSING' })).toEqual({});
  });

  it('says what is wrong with a broken block', () => {
    expect(() => readVoiceSettings({ voice: { name: 1 } })).toThrow('The "voice" block');
  });
});
