/**
 * @file Tests hearing the model's name: exact, an alias speech-to-text writes instead, one letter off for
 * longer names, and no false alarms on near words.
 * @see {@link ../docs/voice.md#the-name | Voice mode: the name}
 */
import { describe, expect, it } from 'vitest';
import { VoiceSettings } from '../src/config.ts';
import { callsName } from '../src/name.ts';

// A custom name with the aliases speech-to-text wrote for it.
const name = 'Reiner';
const aliases = ['Rainer', 'Raynor', 'Rayner', 'Reina', 'Riner', 'Rhyner', 'Reenur', 'Reener', 'Renner'];

describe('the name', () => {
  it('defaults to Assistant, with no aliases', () => {
    const d = VoiceSettings.parse({});
    expect(d.name).toBe('Assistant');
    expect(d.aliases).toEqual([]);
    expect(callsName('Assistant, we need a diagram.', d.name, d.aliases)).toBe(true);
    expect(callsName('okay assistants, what next', d.name, d.aliases)).toBe(true);
    expect(callsName('we need some assistance here', d.name, d.aliases)).toBe(false);
  });

  it('hears a custom name with punctuation and in any case', () => {
    expect(callsName('Reiner, we need a diagram.', name, aliases)).toBe(true);
    expect(callsName('hey REINER can you help', name, aliases)).toBe(true);
  });

  it('counts what speech-to-text tends to write instead, and one letter off', () => {
    for (const heard of ['Rainer, save it', 'okay Raynor', 'Rayner?', 'Reinar please']) {
      expect(callsName(heard, name, aliases)).toBe(true);
    }
  });

  it('hears a bent spelling where people address someone, by its consonants', () => {
    for (const heard of [
      'Rionure, we need a diagram.',
      'Reenure, save it',
      'okay Ronar, what next',
      'hey Rinnar',
    ]) {
      expect(callsName(heard, name, aliases)).toBe(true);
    }
    // The same consonants elsewhere in a sentence, or a different first letter, do not call it.
    expect(callsName('we asked the runner to wait', name, aliases)).toBe(false);
    expect(callsName('Lionure, we need it', name, aliases)).toBe(false);
  });

  it('hears the name with its final r dropped where people address someone, for a word as long', () => {
    for (const heard of [
      'Reyna, show me our budgets.',
      'okay Rayna, what next',
      'Rihanna, can you hear me?',
      'Arena, can you execute these updates?',
    ]) {
      expect(callsName(heard, name, aliases)).toBe(true);
    }
    // One syllable, or not where people address someone, does not call it.
    for (const heard of [
      'Run the tests again',
      'Ryan, can you check',
      'Rain is coming',
      'I told Reyna about it',
      'Iran is far',
      'Okay, the arena was full',
    ]) {
      expect(callsName(heard, name, aliases)).toBe(false);
    }
  });

  it('does not fire on other words', () => {
    for (const heard of ['the runner was late', 'a reader asked', 'remind me later', 'liner notes']) {
      expect(callsName(heard, name, aliases)).toBe(false);
    }
  });

  it('matches a short name only exactly', () => {
    expect(callsName('Max, help', 'Max')).toBe(true);
    expect(callsName('the mix is off', 'Max')).toBe(false);
  });
});
