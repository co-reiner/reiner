/**
 * @file Answering the tools any harness can have: the search tools (`glob`, `grep`) and `run_task`, and
 * the answer message for a harness with no file exchange of its own. The tools that send files belong to
 * an exchange.
 * @see {@link ../../../../docs/architecture/tool-protocol.md#who-answers-a-call | Tool protocol: who answers a call}
 * @see {@link ../../../../docs/architecture/file-exchange.md#tools | File exchange: tools}
 */
import type { PreparedPrompt, ToolRunOptions } from '../exchange.ts';
import type { FileFilter } from '../transfer/share.ts';
import { projectFileList } from '../transfer/share.ts';
import { earlyAnswers } from './early.ts';
import { answerExternalCalls } from './external.ts';
import { listFolders } from './folders.ts';
import { type ParsedTools, type ToolAnswer, type ToolCall, toolResult } from './protocol.ts';
import { GLOB_LIMIT, GREP_LIMIT, globFiles, grepFiles, searchFilter } from './search.ts';

export type SearchCall = Extract<ToolCall, { tool: 'glob' | 'grep' | 'list_files' | 'list_folders' }>;
export type TaskCall = Extract<ToolCall, { tool: 'run_task' }>;

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

/**
 * Every file the share rules allow, less "exclude", by name, as with /pack's list ("include" does not widen it).
 * A folder that is not a git repository goes back as the answer, so the other calls of the round get theirs.
 */
async function answerListFiles(
  root: string,
  page: number | undefined,
  who: string,
  off: readonly string[],
  exclude: readonly string[],
): Promise<ToolAnswer> {
  try {
    const list = await projectFileList(root, page, off, exclude);
    const which = list.pages > 1 ? (page ? `, page ${page} of ${list.pages}` : `: ${list.pages} pages`) : '';
    return {
      lines: [list.text],
      summary: `${who} listed the project: ${plural(list.count, 'file')}${which}.`,
    };
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    return { lines: [message], summary: `${who} asked for the project's files: ${message}` };
  }
}

/** The folders below a start folder, as the share rules allow; a bad start folder goes back as the answer. */
async function answerListFolders(
  root: string,
  call: Extract<SearchCall, { tool: 'list_folders' }>,
  who: string,
  exclude: readonly string[],
): Promise<ToolAnswer> {
  const where = call.path || 'the project root';
  try {
    const text = await listFolders(root, call.path, call.depth ?? 1, exclude);
    return { lines: [text], summary: `${who} listed the folders under ${where}.` };
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    return { lines: [message], summary: `${who} asked for the folders under ${where}: ${message}` };
  }
}

/** What a search call is about, for the lines shown to the user. */
export const searchWhat = (call: SearchCall): string =>
  call.tool === 'list_files'
    ? 'the project files'
    : call.tool === 'list_folders'
      ? `the folders under ${call.path || 'the project root'}`
      : call.pattern;

async function answerGlob(
  root: string,
  call: Extract<SearchCall, { tool: 'glob' }>,
  filter: FileFilter,
  who: string,
): Promise<ToolAnswer> {
  try {
    const found = await globFiles(root, call.pattern, filter);
    const shown = found.total > found.files.length ? ` (first ${GLOB_LIMIT} shown; narrow the pattern)` : '';
    const head = found.total
      ? `${plural(found.total, 'file')} match ${call.pattern}${shown}:`
      : `no files match ${call.pattern}.`;
    return {
      lines: [head, ...found.files],
      summary: `${who} listed ${call.pattern}: ${plural(found.total, 'file')}.`,
    };
  } catch (e) {
    // A pattern that cannot be read, or no git repository: the model gets the error back.
    const message = e instanceof Error ? e.message : String(e);
    return { lines: [message], summary: `${who} listed ${call.pattern}: ${message}` };
  }
}

async function answerGrep(
  root: string,
  call: Extract<SearchCall, { tool: 'grep' }>,
  filter: FileFilter,
  who: string,
): Promise<ToolAnswer> {
  const where = call.glob ? ` in ${call.glob}` : '';
  try {
    const found = await grepFiles(root, call.pattern, {
      ...(call.glob ? { glob: call.glob } : {}),
      ...(call.ignoreCase ? { ignoreCase: true } : {}),
      filter,
    });
    const shown =
      found.total > found.matches.length
        ? ` (first ${GREP_LIMIT} shown; narrow the pattern or add a glob)`
        : '';
    const counts = `${plural(found.total, 'line')} in ${plural(found.files, 'file')}`;
    const head = found.total
      ? `${counts} match /${call.pattern}/${where}${shown}:`
      : `no lines match /${call.pattern}/${where}.`;
    return {
      lines: [
        head,
        ...found.matches.map((m) => `${m.file}:${m.line}: ${m.text}`),
        ...(found.stopped ? [`Search ${found.stopped}.`] : []),
      ],
      summary: `${who} searched for /${call.pattern}/${where}: ${counts}.`,
    };
  } catch (e) {
    // A bad regular expression, or one refused as too slow: the model gets the error back and can try again.
    const message = e instanceof Error ? e.message : String(e);
    return { lines: [message], summary: `${who} searched for /${call.pattern}/: ${message}` };
  }
}

/**
 * Answer a `glob` or `grep` call from the files the share rules allow (search.ts): a git-ignored file or
 * one outside the project is never named or read, so no question is asked. `who` names the model's
 * harness in the line for the user.
 */
export function answerSearchCall(
  root: string,
  call: SearchCall,
  filter: FileFilter,
  who: string,
  /** Tools turned off: an answer never points at one. */
  off: readonly string[] = [],
): Promise<ToolAnswer> {
  // The listings follow the share rules and "exclude", never "include" (that only widens search).
  const exclude = filter.exclude ?? [];
  if (call.tool === 'list_files') return answerListFiles(root, call.page, who, off, exclude);
  if (call.tool === 'list_folders') return answerListFolders(root, call, who, exclude);
  return call.tool === 'glob' ? answerGlob(root, call, filter, who) : answerGrep(root, call, filter, who);
}

/**
 * Answer a `run_task` call. Running a task is the host's business (`ToolRunOptions.runTask`): this only
 * passes the name on, or says that tasks cannot be run here.
 */
export async function answerTaskCall(call: TaskCall, opts: ToolRunOptions, who: string): Promise<ToolAnswer> {
  if (!opts.runTask) {
    return {
      lines: ['run_task is not available here: no project tasks can be run.'],
      summary: `${who} asked to run "${call.name}", which cannot be done here.`,
    };
  }
  return opts.runTask(call.name, call.reason);
}

export interface SearchToolsOptions extends ToolRunOptions {
  /** Tools turned off (`tools.off`): answers never point at them. */
  toolsOff?: readonly string[];
  root: string;
  /** The harness's name, for the lines shown to the user. */
  who: string;
  /** The harness's settings read fresh, for search `include` and `exclude`. */
  settings(): Promise<Record<string, unknown>>;
}

/**
 * Answer a reply's tool calls for a harness that has no exchange: `glob` and `grep` are answered, and a
 * call to a tool that sends files is told there is no way to send them here. Returns the message that
 * goes back (one `function_call_output` per call) and lines for the user.
 */
export async function runSearchTools(
  parsed: ParsedTools,
  opts: SearchToolsOptions,
): Promise<{ prepared: PreparedPrompt; summary: string[] }> {
  const { lines, summary } = earlyAnswers(parsed);
  let filter: FileFilter = {};
  let filterError: string | undefined;
  try {
    filter = searchFilter(await opts.settings());
  } catch (e) {
    filterError = e instanceof Error ? e.message : String(e);
  }
  for (const call of parsed.calls) {
    if (call.tool === 'run_task') {
      const done = await answerTaskCall(call, opts, opts.who);
      lines.push(toolResult(call.callId, done.lines.join('\n')));
      summary.push(done.summary);
    } else if (call.tool === 'share_files' || call.tool === 'share_project' || call.tool === 'share_folder') {
      lines.push(
        toolResult(call.callId, `${call.tool} is not available: ${opts.who} has no way to send files.`),
      );
      summary.push(`${opts.who} asked for ${call.tool}, which this harness cannot do.`);
    } else if (filterError && call.tool !== 'list_files' && call.tool !== 'list_folders') {
      // The details go to the user, not the model, which cannot fix a setting.
      lines.push(
        toolResult(call.callId, "not run: the user's search settings need fixing. Continue without it."),
      );
      summary.push(`${opts.who} asked for ${call.tool} ${searchWhat(call)}, not run: ${filterError}`);
    } else {
      opts.onStatus?.(
        call.tool === 'grep' ? `Searching for ${call.pattern}…` : `Listing ${searchWhat(call)}…`,
      );
      const answer = await answerSearchCall(opts.root, call, filter, opts.who, opts.toolsOff);
      lines.push(toolResult(call.callId, answer.lines.join('\n')));
      summary.push(answer.summary);
    }
  }
  const external = await answerExternalCalls(parsed.external ?? [], opts, opts.who);
  return {
    prepared: {
      prompt: [...lines, ...external.lines, 'Continue the task.'].join('\n'),
      attachments: external.attachments,
    },
    summary: [...summary, ...external.summary],
  };
}
