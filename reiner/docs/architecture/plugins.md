# Plugins

Built. A plugin adds to every harness what Reiner itself does not: tools the model may call, a line for the
prompt, slash commands and a status badge, and, for a plugin that acts on its own, chat turns it starts.
The CLI knows plugins only through the contract in core (`core/src/plugin.ts`); it has no code for any one
plugin. The first plugin is MCP (`@co-reiner/mcp`, [tool protocol: external tools](tool-protocol.md#external-tools-mcp)),
bundled; the second is voice mode (`@co-reiner/voice`, [voice mode](../../packages/voice/docs/voice.md)),
added on demand.

**Why plugins.** MCP is not part of driving a harness, and not every install needs it: the bare CLI should
not carry an MCP client and its dependencies, nor know MCP's names. Handing plugins in, as harnesses are
handed in ([distribution](tech-stack.md#distribution)), keeps the CLI a host and lets a later plugin come
without a CLI change.

## How a plugin reaches the CLI

- `@co-reiner/reiner` passes its plugins to the CLI's `run(loadHarnesses, loadPlugins)`
  (`packages/reiner/bin/reiner.js`). The bare `reiner-cli` passes none, and then has no plugin commands,
  lines, tools or badges.
- The CLI keeps them in `cli/src/plugins.ts`, and each session starts every plugin's session
  (`ReinerPlugin.start`) with a `PluginContext`: the project root, `.reiner/`, the project's config file,
  Reiner's version, and `readConfig()`, the merged config with every key.
- Plugins the user added on demand load after the bundled ones ([adding a plugin](#adding-a-plugin)); one
  with a bundled plugin's id is left out.
- Core's config schema keeps keys it does not name, so a plugin reads and checks its own block (`mcp` for
  the MCP plugin). A plugin's commands may write its settings with `setConfigValue`.

## Adding a plugin

Built. `/plugin add <name>` in the TUI, or `reiner plugin add <name>` from the shell
(`cli/src/plugin-store.ts`, `cli/src/plugin-command.ts`):

- A name means Reiner's own package (`voice` is `@co-reiner/voice`); a scoped name is taken as it is. npm
  installs it into `~/.reiner/plugins/`, which has its own `package.json` and `node_modules/`, and
  `plugins.json` there lists what was added.
- A folder (a plugin under development) is registered where it is, with no npm. It has to be written as
  a path (`./my-plugin`, `~/my-plugin`, an absolute path): a bare name always means an npm package, even
  when a folder of that name is in the current folder, so a project cannot slip its own code in.
- A harness can take no plugin tools (`HarnessModule.noPluginTools`, set by the Google Search harness):
  the plugins' tool lines and tools are then left out for it; their slash commands stay.
- `/plugin` lists the plugins of this run and the added ones; `/plugin off <name>` stops loading one and
  `/plugin on <name>` loads it again. Nothing is uninstalled.
- An added plugin loads when Reiner starts, so adding one says to restart. One that fails to load is
  reported on start and skipped: a broken add-on never stops Reiner.
- The package's `import` entry exports the plugin as `plugin` or as the default export.

**Why on demand.** Voice mode needs a Python engine and several GB of models; most users never want it.
**Why a store of its own.** A global npm install cannot import a sibling global package, so plugins live
where Reiner can always find them, whichever way Reiner itself was installed.

## The contract

A `PluginSession` (one per plugin and session):

| Method | The host calls it | Used for |
| --- | --- | --- |
| `promptLine(chatId, host)` | before each send; the text goes after the user's prompt | telling a chat what it may call, once per chat |
| `promptSent(chatId)` | after the send went | remembering which chats were told |
| `toolNames(host)` | when a reply is read | the names `extractToolCalls` takes as calls to this plugin |
| `call(name, args, host)` | for each call to one of its names | answering it, after any y/N of its own |
| `status()` | when the status line draws | a few words, yellow with `warn` |
| `close()` | on quit | stopping what it started |

A `ReinerPlugin` may also have `defaults(config)`: the block its settings go in (`mcp`, `voice`) and each
setting with its value in effect and a comment. `reiner init` writes them into the new project's config
where missing ([plugin defaults](project-config.md#plugin-defaults)); the plugin's own command does it for a
project that exists (`/mcp init`, and `/voice install` after installing).

**A plugin's tools are named in its `promptLine`**, the way the MCP plugin lists its servers' tools ("More
tools you can call the same way: …"). A tool named only in prose is not seen as a tool: voice's
`voice__speak`, described only in its instructions, was reported by Copilot as not enabled until voice
added a tools line of its own.

`PluginHost` gives a plugin the harness's name, `print`, `busy` and `confirm`, and in the TUI
`confirmAlways` (y, n or `a` for always, which the plugin remembers for the session) and `canAttach`
(whether a tool answer's files can go to the model now, as uploads); a plugin's command gets
`choose` too, a tick list that can be a tree and can be cancelled. A plugin starts nothing until a method
needs it.

### Live plugins

Built. Some plugins act without anyone typing (voice mode hears the room). Five optional hooks let them:

| Method | The host calls it | Used for |
| --- | --- | --- |
| `live(host)` | once, when the TUI opens (`cli/src/tui/useLivePlugins.ts`); never in a one-shot run | keeping a `PluginLiveHost`: `send(text, shown)` starts a chat turn as if typed, `busyNow()`, `refresh()` for the badge |
| `idle()` | whenever a turn, a command or a question ends | sending what it kept while the TUI was busy |
| `escape()` | on Esc when nothing else is under way | stopping what it does (voice stops speaking); true when it used the key |
| `quiet(name)` | when a reply's calls are read | a tool whose call needs no answer message: a reply whose only calls are quiet ones runs them and ends the turn, so nothing goes back just to say "done". Use it only when the model does not wait for the result: voice's speak tool was quiet at first, and Copilot stopped after speaking |
| `overlay()` | when the TUI draws | short-lived lines just above the prompt (voice's captions); the plugin calls `refresh` when they change |

`send` returns false, and sends nothing, while a turn, a command, a question or the harness picker is under
way: the host takes one turn at a time, as the harness does, and the plugin keeps the text for `idle`.
**Why:** a turn started on top of another would type into a page that is still answering.

**Names.** A plugin's tool names hold `__` (`figma__get_metadata`), so they never take one of Reiner's own
tools; when two plugins name the same tool, the first one handed in answers it. A plugin's command never
takes the name of a global or a harness command.

**Calls.** The CLI passes the plugins' calls through `ToolRunOptions.callExternal`, so they are answered
whichever exchange answers the reply, and their attachments (an image) go with the answer.

## Code

- `core/src/plugin.ts`: the contract.
- `cli/src/plugins.ts`: the plugins of a run; `cli/src/tui/plugin-host.ts`: lines, tool names, calls and
  quiet tools in a chat turn; `cli/src/tui/commands/plugin.ts`: a plugin's command as a slash command;
  `cli/src/tui/useLivePlugins.ts`: live plugins; `cli/src/tui/PluginOverlay.tsx`: their lines above the prompt; `cli/src/plugin-store.ts`: plugins added on demand.
- `packages/mcp/src/plugin/`: the MCP plugin.
- `packages/voice/src/`: the voice plugin; `packages/voice/engine/`: its Python engine.
