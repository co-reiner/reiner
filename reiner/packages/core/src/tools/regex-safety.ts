/**
 * @file Refusing a regular expression from the model that can backtrack without end, before it is compiled:
 * one test of such an expression cannot be stopped once it runs.
 * @see {@link ../../../../docs/architecture/file-exchange.md#tools | File exchange: tools}
 */

/** What a model is told when its expression is refused; it can act on it. */
export const BACKTRACK_MESSAGE =
  'this pattern is not run, because it can take too long: a repeated group holds another repeat or an alternative, as in (a+)+ or (a|b)*. Simplify the pattern: repeat a character class instead of a group, or drop the outer repeat.';

/** The quantifier at `i`, if one starts there: how long it is, and whether it can repeat more than once. */
function quantifierAt(pattern: string, i: number): { length: number; repeats: boolean } | undefined {
  const c = pattern[i];
  if (c === '*' || c === '+') return { length: 1, repeats: true };
  if (c === '?') return { length: 1, repeats: false };
  if (c !== '{') return undefined;
  // Without a valid body a `{` is a literal character.
  const m = /^\{(\d+)(,(\d*))?\}/.exec(pattern.slice(i));
  if (!m) return undefined;
  const max = m[2] === undefined ? Number(m[1]) : m[3] === '' ? Infinity : Number(m[3]);
  return { length: m[0].length, repeats: max > 1 };
}

/** Where the character class that opens at `i` ends (its `]`, or the end of the pattern). */
function classEnd(pattern: string, i: number): number {
  let j = i + 1;
  while (j < pattern.length && pattern[j] !== ']') j += pattern[j] === '\\' ? 2 : 1;
  return j;
}

/**
 * True when an expression has a repeated group whose body itself holds a quantifier or an alternation
 * (nested quantifiers): the shape that backtracks exponentially, such as `(-+)+x` or `(a|a)*b`. It reads the
 * expression's shape only, so it also refuses some harmless ones (`(foo|bar)+`); that is the price of never
 * running a bad one.
 */
export function canBacktrackBadly(pattern: string): boolean {
  // One entry per open group, the last one innermost: whether its body holds a quantifier or an alternation.
  const open: boolean[] = [false];
  const mark = () => {
    open[open.length - 1] = true;
  };
  // Set right after a group closes: whether that group's body holds a quantifier or an alternation.
  let closed: boolean | undefined;
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i] as string;
    const justClosed = closed;
    closed = undefined;
    if (c === '\\') i++;
    else if (c === '[') i = classEnd(pattern, i);
    else if (c === '(') {
      open.push(false);
      // The `?` of `(?:`, `(?=` or `(?<name>` is not a quantifier.
      if (pattern[i + 1] === '?') i++;
    } else if (c === ')') {
      closed = open.length > 1 ? (open.pop() ?? false) : false;
      if (closed) mark();
    } else if (c === '|') mark();
    else {
      const q = quantifierAt(pattern, i);
      if (!q) continue;
      if (q.repeats && justClosed) return true;
      mark();
      i += q.length - 1;
      // A lazy quantifier's `?` belongs to it.
      if (pattern[i + 1] === '?') i++;
    }
  }
  return false;
}
