/**
 * @file Tool calls from the model: their zod schemas, parsing them out of a reply, and the result header.
 * @see {@link ../../../../docs/architecture/tool-protocol.md | Tool protocol}
 * @see {@link ../../../../docs/architecture/file-exchange.md#tools | File exchange: tools}
 * @see {@link ../../../harness-ms/docs/module.md#page-lessons | Copilot module: page lessons}
 */
import { z } from 'zod';
import { toolBlocks } from './blocks.ts';
import { EXTERNAL_TOOL_NAME, type ExternalToolCall, externalCall } from './external.ts';
import {
  GLOB_MAX_BRACES,
  GLOB_MAX_SPANS,
  GLOB_MAX_STARS,
  globBraces,
  globCompiles,
  globSpans,
  globStars,
} from './glob.ts';

/**
 * Tool calls from the model. The model asks Reiner for something by replying with only a fenced code
 * block tagged `reiner-tool` that holds one JSON object, in the shape the GPT model family is trained to
 * write and read for function calls (OpenAI's `function_call` item):
 * `{"type":"function_call","call_id":"call_1","name":"grep","arguments":{"pattern":"x"}}`. Only `name`
 * and `arguments` are needed; `type` and `call_id` may be left out. Reiner answers
 * each call with a `function_call_output` item that carries the same `call_id`. That is the only shape
 * read. Every call is untrusted
 * input: it is parsed with zod, and the tool itself applies the share rules (share.ts) before anything
 * leaves the machine.
 */
export const ShareFilesCall = z
  .object({
    tool: z.literal('share_files'),
    /**
     * Project-relative paths. An exchange that sends packs takes only files shared earlier in this chat; one
     * that quotes files in messages takes any file the share rules allow.
     */
    paths: z.array(z.string().min(1).max(500)).max(200).optional(),
    /** Send every file shared earlier in this chat again. */
    all: z.boolean().optional(),
    reason: z.string().max(500).optional(),
  })
  .refine((c) => c.all === true || (c.paths?.length ?? 0) > 0, { message: 'give "paths" or "all": true' });

/**
 * The whole project in one new pack, the way /pack makes it: the files git lists, through the share
 * rules, with the search index when it is on; nothing is packed outside a git repository. It widens what
 * the chat has seen, so the user is asked first.
 */
export const ShareProjectCall = z.object({
  tool: z.literal('share_project'),
  reason: z.string().max(500).optional(),
});

/** A glob from the model: bounded, so a pattern cannot make one path test run away. */
const GlobPattern = z
  .string()
  .min(1)
  .max(300)
  .refine((p) => globSpans(p) <= GLOB_MAX_SPANS, { message: `at most ${GLOB_MAX_SPANS} "**" in a glob` })
  .refine((p) => globStars(p) <= GLOB_MAX_STARS, {
    message: `at most ${GLOB_MAX_STARS} "*" in one name of a glob`,
  })
  .refine((p) => globBraces(p) <= GLOB_MAX_BRACES, {
    message: `at most ${GLOB_MAX_BRACES} "{a,b}" groups in a glob`,
  })
  .refine(globCompiles, { message: 'not a valid glob: check the ranges in "[...]"' });

/** Project files whose path matches a glob (search.ts). Only files the share rules allow are ever listed. */
export const GlobCall = z.object({
  tool: z.literal('glob'),
  pattern: GlobPattern,
  reason: z.string().max(500).optional(),
});

/** Lines matching a regular expression, in the files `glob` would list. */
export const GrepCall = z.object({
  tool: z.literal('grep'),
  pattern: z.string().min(1).max(300),
  glob: GlobPattern.optional(),
  ignoreCase: z.boolean().optional(),
  reason: z.string().max(500).optional(),
});

/** Every project file's path, names only, as the share rules allow (`messages` mode's /pack list). */
export const ListFilesCall = z.object({
  tool: z.literal('list_files'),
  /** A large project's list comes in pages; without it, a large project's answer says how many. */
  page: z.coerce.number().int().min(1).max(100_000).optional(),
  reason: z.string().max(500).optional(),
});

/** The project's folders under `path` (the root by default), `depth` levels down (1 by default). */
export const ListFoldersCall = z.object({
  tool: z.literal('list_folders'),
  path: z.string().max(500).optional(),
  depth: z.coerce.number().int().min(1).max(10).optional(),
  reason: z.string().max(500).optional(),
});

/**
 * Run one of the project's named tasks. The model gives a name, never a command: the command is the one
 * the user wrote for that name in the project's config, and the user is asked before it first runs.
 */
export const RunTaskCall = z.object({
  tool: z.literal('run_task'),
  name: z.string().min(1).max(60),
  reason: z.string().max(500).optional(),
});

export type ShareFilesCall = z.infer<typeof ShareFilesCall>;
export type ShareProjectCall = z.infer<typeof ShareProjectCall>;
export type GlobCall = z.infer<typeof GlobCall>;
export type GrepCall = z.infer<typeof GrepCall>;
export type RunTaskCall = z.infer<typeof RunTaskCall>;
export type ListFilesCall = z.infer<typeof ListFilesCall>;
export type ListFoldersCall = z.infer<typeof ListFoldersCall>;
/** A parsed call with the id its answer carries: the model's `call_id`, or `call_<n>` by position. */
type WithId<T> = T & { callId: string };
export type ToolCall =
  | WithId<ShareFilesCall>
  | WithId<ShareProjectCall>
  | WithId<GlobCall>
  | WithId<GrepCall>
  | WithId<ListFilesCall>
  | WithId<ListFoldersCall>
  | WithId<RunTaskCall>;

const TOOLS = {
  share_files: ShareFilesCall,
  share_project: ShareProjectCall,
  glob: GlobCall,
  grep: GrepCall,
  list_files: ListFilesCall,
  list_folders: ListFoldersCall,
  run_task: RunTaskCall,
} as const;
const TOOL_NAMES = Object.keys(TOOLS) as (keyof typeof TOOLS)[];

/** Reiner's own tools with what each does, for `/tools`. */
export const BUILTIN_TOOLS: { name: keyof typeof TOOLS; detail: string }[] = [
  { name: 'share_files', detail: 'send files the chat has seen again' },
  { name: 'share_project', detail: 'send the whole project (asks first)' },
  { name: 'list_files', detail: 'list every project file, names only' },
  { name: 'list_folders', detail: 'list project folders from a start folder, to a depth' },
  { name: 'glob', detail: 'list project files by pattern' },
  { name: 'grep', detail: 'search project files' },
  { name: 'run_task', detail: "run one of the project's tasks (asks first)" },
];

export interface ParsedTools {
  calls: ToolCall[];
  /** Calls to tools the host offers from outside Reiner (its plugins'), by the names it gave. */
  external?: ExternalToolCall[];
  /** Blocks that were tagged as tool calls but did not parse, with the reason, to report back. */
  errors: string[];
}

/** One block's JSON as a tool name, the id to answer with, and the arguments the tool's schema checks. */
interface RawCall {
  tool: unknown;
  callId?: string;
  /** The arguments as given, and with the tool's name added, as Reiner's own schemas read them. */
  args: Record<string, unknown>;
  body: Record<string, unknown>;
}

/**
 * Read a block as a call. The arguments are under `arguments`, as an object or, as the API itself sends
 * them, a JSON string. Returns the reason when the block is not a function call.
 */
function readCall(json: unknown): RawCall | string {
  if (typeof json !== 'object' || json === null || Array.isArray(json))
    return 'a tool call is one JSON object';
  const o = json as Record<string, unknown>;
  const id = typeof o.call_id === 'string' && o.call_id.length <= 100 ? { callId: o.call_id } : {};
  if (o.type !== 'function_call' && !('name' in o && 'arguments' in o))
    return 'a tool call is a function call: {"type":"function_call","name":"<tool>","arguments":{...}}';
  let args: unknown = o.arguments ?? {};
  if (typeof args === 'string') {
    try {
      args = JSON.parse(args);
    } catch {
      return `${String(o.name)}: "arguments" is not valid JSON`;
    }
  }
  if (typeof args !== 'object' || args === null || Array.isArray(args))
    return `${String(o.name)}: "arguments" must be a JSON object`;
  const given = args as Record<string, unknown>;
  return { tool: o.name, ...id, args: given, body: { ...given, tool: o.name } };
}

/** True when a reply holds anything to answer: Reiner's own calls, external ones, or blocks that did not parse. */
export const hasToolCalls = (parsed: ParsedTools): boolean =>
  parsed.calls.length + (parsed.external?.length ?? 0) + parsed.errors.length > 0;

/**
 * The tool calls in a reply. `external` names the tools the host offers besides Reiner's own
 * (`<server>__<tool>`); a call to one of those is passed on with its arguments as they are.
 */
export function extractToolCalls(markdown: string, external: readonly string[] = []): ParsedTools {
  const calls: ToolCall[] = [];
  const outside: ExternalToolCall[] = [];
  const errors: string[] = [];
  let position = 0;
  for (const block of toolBlocks(markdown)) {
    position++;
    const body = block.trim();
    let json: unknown;
    try {
      json = JSON.parse(body);
    } catch {
      errors.push(`not valid JSON: ${body.slice(0, 80)}`);
      continue;
    }
    const raw = readCall(json);
    if (typeof raw === 'string') {
      errors.push(raw);
      continue;
    }
    const { tool } = raw;
    if (typeof tool === 'string' && EXTERNAL_TOOL_NAME.test(tool) && external.includes(tool)) {
      const call = externalCall(tool, raw.args, raw.callId ?? `call_${position}`);
      if (typeof call === 'string') errors.push(call);
      else outside.push(call);
      continue;
    }
    const schema =
      typeof tool === 'string' && Object.hasOwn(TOOLS, tool) ? TOOLS[tool as keyof typeof TOOLS] : undefined;
    if (!schema) {
      errors.push(
        `unknown tool ${JSON.stringify(tool)}; available: ${[...TOOL_NAMES, ...external].join(', ')}`,
      );
      continue;
    }
    const parsed = schema.safeParse(raw.body);
    if (parsed.success) calls.push({ ...parsed.data, callId: raw.callId ?? `call_${position}` });
    else errors.push(`${tool}: ${parsed.error.issues.map((i) => i.message).join('; ')}`);
  }
  return { calls, ...(outside.length ? { external: outside } : {}), errors };
}

/** What a tool call comes to: the lines of its `output`, and one line for the user about what was done. */
export interface ToolAnswer {
  lines: string[];
  summary: string;
  /** Files that go with the answer message (an image a tool returned). */
  attachments?: string[];
}

/** The `call_id` Reiner answers with when a block could not be read as a call at all. */
export const INVALID_CALL_ID = 'invalid_call';

/**
 * The answer to one call, as the `function_call_output` item the model is trained to read: one line of
 * JSON with the call's `call_id` and the result text as `output`. It goes back in a plain message, not in a
 * code block.
 */
export const toolResult = (callId: string, output: string): string =>
  JSON.stringify({ type: 'function_call_output', call_id: callId, output });

/**
 * The paragraph that teaches a model the call format, for a harness's instructions. Its wording is the one
 * Copilot accepted: it describes when a call helps and what one looks like, in the user's voice, with the
 * short form of a call (`name` and `arguments`).
 */
export const TOOL_FORMAT_TEXT =
  'When a project file or archive is missing, or a search of my project would help, request it with a tool call. A tool call is a reply that contains only one code block labelled `reiner-tool`, holding one JSON object with a name and its arguments, for example `{"name":"grep","arguments":{"pattern":"TODO","glob":"*.ts"}}`. The result comes back in my next message as one line of JSON with an `output` field.';

/** What a model is told about the search tools, which any harness can offer (run.ts answers them). */
export const SEARCH_TOOLS_TEXT = [
  '- `list_files`, optionally with `page`: lists every project file, names only. A large project comes in pages.',
  '- `list_folders`, optionally with `path` (a folder; the project root by default) and `depth` (1 by default): lists the folders below it, each with how many files it holds.',
  '- `glob` with `pattern`: lists project files.',
  '- `grep` with `pattern`, and optionally `glob` and `ignoreCase`: returns matching lines as `path:line: text`.',
  '- Files outside the project, and files git ignores, are not listed or sent.',
];
