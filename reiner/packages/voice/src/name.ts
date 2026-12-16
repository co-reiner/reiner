/**
 * @file Hearing the model's name in the transcript: the name, the aliases speech-to-text tends to write
 * instead ("Rainer" for "Reiner"), and a near miss of one letter.
 * @see {@link ../docs/voice.md#the-name | Voice mode: the name}
 */

/** Lower case letters only, so "Reiner," and "reiner" are the same word. */
const word = (w: string) =>
  w
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');

/** Edits between two short words, stopping once it is over `max`. */
function within(a: string, b: string, max: number): boolean {
  if (Math.abs(a.length - b.length) > max) return false;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) {
      row[j] = Math.min(
        (prev[j] ?? 0) + 1,
        (row[j - 1] ?? 0) + 1,
        (prev[j - 1] ?? 0) + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    }
    if (Math.min(...row) > max) return false;
    prev = row;
  }
  return (prev[b.length] ?? max + 1) <= max;
}

/** Words people say before a name when they address someone ("hey Reiner", "okay Reiner"). */
const LEAD_INS = new Set([
  'hey',
  'hi',
  'ok',
  'okay',
  'so',
  'and',
  'oh',
  'um',
  'uh',
  'right',
  'well',
  'yes',
  'yeah',
  'alright',
]);

/**
 * The consonants of a word in order, repeats merged: "reiner", "rionure" and "reenur" all give "rnr". Vowels
 * (and y, h, w) are where speech-to-text bends a name most, especially with an accent.
 */
export const skeleton = (w: string) => w.replace(/[aeiouyhw]/g, '').replace(/(.)\1+/g, '$1');

/** Vowel groups, a rough count of syllables: "reiner" 2, "reyna" 2, "run" 1, "ryan" 1. */
const syllables = (w: string) => w.match(/[aeiouy]+/g)?.length ?? 0;

/**
 * True when a word in the address position sounds like the name: the same first letter and consonants, or
 * the same without a final "r" ("Reyna", "Rihanna" for "Reiner": accents that drop it, and the speech model
 * writing a known name) when the word has as many syllables as the name, so "run" and "Ryan" do not. A vowel
 * in front is skipped ("Arena") when the name starts with a consonant.
 */
function soundsLike(heardWord: string, own: string): boolean {
  const key = skeleton(own);
  // A vowel in front of a name that starts with a consonant ("Arena" for "Reiner"): the speech model
  // hearing a short sound before it as a word's first letter.
  const lead =
    /^[aeiou]/.test(heardWord) && !/^[aeiou]/.test(own) ? heardWord.replace(/^[aeiou]+/, '') : heardWord;
  if (key.length < 2 || lead[0] !== own[0]) return false;
  const heard = skeleton(lead);
  if (heard === key) return true;
  return (
    key.length >= 3 && key.endsWith('r') && heard === key.slice(0, -1) && syllables(lead) >= syllables(own)
  );
}

/** The word in the place where people address someone: the first, or the second after a lead-in. */
function addressWord(words: string[]): string | undefined {
  const [first, second] = words;
  return first && LEAD_INS.has(first) ? second : first;
}

/**
 * True when the text calls the model by its name. Anywhere in the text: the name, an alias, or the name one
 * letter off when it has five letters or more ("Reinar"); aliases must match exactly, so a near word of an
 * alias ("liner" for "Riner") does not count. Where people address someone (the first word, or the second
 * after "hey", "okay"…), also a word with the name's first letter and the same consonants in order
 * ("Rionure, we need…"), since speech-to-text keeps the consonants of a name it does not know and bends its
 * vowels; and with the final "r" dropped ("Reyna, show me…"), for a word of as many syllables. Only there,
 * so "the runner was late" never calls it.
 */
export function callsName(text: string, name: string, aliases: readonly string[] = []): boolean {
  const own = word(name);
  const exact = new Set([own, ...aliases.map(word)].filter(Boolean));
  const words = text.split(/\s+/).map(word).filter(Boolean);
  for (const w of words) {
    if (exact.has(w)) return true;
    if (own.length >= 5 && within(w, own, 1)) return true;
  }
  const lead = addressWord(words);
  return !!lead && soundsLike(lead, own);
}
