/**
 * @file What became of a reply's changes, told back to the model: applied, declined (with the user's reason)
 * or failed. A model that sends one file's diff at a time waits for this before it sends the next.
 * @see {@link ../../../../../docs/architecture/file-exchange.md#telling-the-model-what-was-applied | File exchange: telling the model what was applied}
 */

/** One change set's fate, as the y/N and the apply left it. */
export type Outcome =
  | { kind: 'applied'; files: string[] }
  | { kind: 'declined'; files: string[]; reason: string }
  | { kind: 'failed'; files: string[]; error: string };

/**
 * What to do when a patch did not fit the files: its context lines (or the file itself) are not what is on
 * disk, usually because the model wrote it against a copy it rebuilt, not the current file.
 */
function doesNotFit(error: string): string {
  if (!/patch does not apply|patch failed|corrupt patch|No such file|does not exist in index/i.test(error))
    return '';
  return ' Your patch does not fit my current files: its context lines, or the files themselves, are not what is on my disk. Do not rebuild files from memory or check a patch against a reconstructed copy. Ask for the current files with share_files (or share_folder), make the patch from them with real context lines, and send a new file as a new file (/dev/null as the old side).';
}

const list = (files: string[]) => files.join(', ');

function line(o: Outcome): string {
  if (o.kind === 'applied') return `I applied your changes to ${list(o.files)}.`;
  if (o.kind === 'failed')
    return `Your changes to ${list(o.files)} did not apply: ${o.error}${doesNotFit(o.error)}`;
  const why = o.reason.trim();
  return `I did not apply your changes to ${list(o.files)}.${why ? ` My reason: ${why}` : ''}`;
}

/**
 * The message that tells the model how its changes went, or undefined when none was offered. It ends by
 * asking for the rest, so a model that changes one file per reply goes on, and one that is done says so.
 */
export function outcomeMessage(outcomes: Outcome[]): string | undefined {
  if (outcomes.length === 0) return undefined;
  return [
    ...outcomes.map(line),
    'Continue with any remaining changes; if there are none, say that you are done.',
  ].join('\n');
}
