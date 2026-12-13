# Voice mode

Built, not yet tried live on a GPU. Voice mode lets a room of two or three people talk with the harness's
model. Reiner listens through the microphone, writes down who said what on this computer, sends the
conversation to the model when someone calls it by name (and now and then to keep it following along),
and speaks the model's short answers aloud. Longer answers stay on the screen. Everything else works as
it does when you type: file requests, MCP tools, changes you confirm with y/N.

It is a plugin (`@co-reiner/voice`, [plugins](../../../docs/architecture/plugins.md)) that is **added on
demand**, not bundled: `/plugin add voice` or `reiner plugin add voice`. It brings `/voice`, the
`voice__speak` tool and a status badge, and it runs a local **engine** (Python) for the speech work.

**Why a plugin with a separate engine, not a separate program.** Everything voice mode needs besides
speech (driving the harness, file exchange, the y/N, `/apply`, MCP) already lives in the TUI, so a
separate program would have to copy it. The speech models need Python: live speaker labels exist only in
NVIDIA's NeMo. Keeping them in a child process keeps several GB of Python and models out of npm, and a GPU
or driver failure cannot take the TUI down.

## Using it

1. `/plugin add voice`, then restart Reiner.
2. `/voice install` sets up the engine ([installing](#installing)).
3. `/voice start` asks whether everyone in the room has agreed: speech-to-text and the spoken voice run on
   this computer, but what everyone says goes as text to the harness (Microsoft 365 Copilot sends it to
   Microsoft). Only a "y" starts it. The first start downloads the models.
4. Talk. Each finished sentence shows in the transcript as `[S1 03:12] …`. Say the name ("Assistant, we need
   a diagram for this") and the conversation goes to the model. The status line shows
   `🎙 listening for Assistant`, then `voice: speaking (Esc stops)` while it speaks.
5. `/voice pause` stops hearing the room and keeps everything loaded; `/voice resume` listens again at
   once. `/voice stop` ends it and unloads the models; quitting Reiner stops it too.

**Is it hearing?** While listening, the status line shows a meter of the microphone's loudest level over
the last moment (`🎙 listening for Assistant ▂`), and `🎙 hearing ▆` while someone talks near it
(louder than -45 dBFS). No meter means the engine sends no level: it is paused, loading or stuck.

**Captions.** `/voice captions on` shows what the room says just above the prompt instead of in the
transcript: the speaker and the words, gone after 3 seconds or pushed out by the next line. `/voice captions
2` shows the last two lines (up to 5). Every line is still in the [log](#the-log).

`../test-projects/test03/` is a sample project for trying it: planning documents to talk about, and the
steps and phrases to try in its README.

## The name

The default name is **Assistant**: the English speech model knows the word and writes it the same way
each time. **Why not Reiner:** the model does not know the name and, with an accent, wrote it differently
almost every time ("Reyna", "Arena", "Rihanna", "Riyanur"), so requests waited for following along. Telling
the model the name (word boosting) would fix that, but NeMo's boosting needs `triton`, which has no official
Windows build. `/voice name Reiner` still works, with the matching below and `/voice alias` for each new
spelling. A sentence calls the model when it has:

- **the name or an alias** anywhere (`aliases`, none by default; exact only, so
  a near word of an alias, "liner" for "Riner", does not count);
- **the name one letter off** anywhere ("Reinar"), when the name has five letters or more;
- **where people address someone** (the first word, or the second after "hey", "okay", "so"…), a word with
  the name's first letter and the same consonants in order, vowels ignored: "Rionure, we need a diagram"
  and "okay Ronar" call it. Also the name without its final "r" ("Reyna", "Rihanna"), for a word of at
  least as many syllables, and with a vowel in front skipped ("Arena"). Only there, so "we asked the runner
  to wait", "Run the tests" and "the arena was full" do not.

A missed name costs a lot: the lines then wait for following along (`followSeconds`, 60 s, or 10 s of silence) instead of
going at the next pause. When the captions or the log show the name written some other way, `/voice alias <word>`
adds that spelling.

**Why the consonants.** The English speech model does not know the name, and writes it differently each
time, mostly in the vowels: in tests it came out as "Reenur", "Reenure", "Rionure", and with an accent
"Reyna", "Rihanna" and "Arena". Aliases could not
keep up; the consonants stayed. Where the speech model can, the engine also asks it to favour the name
(word boosting): NeMo's boosting runs on `triton`, which does not exist for Windows, so on Windows it is
off. The [log](#the-log) shows what was heard. `/voice name <Name>` changes the name; choose one that is
not an everyday word.

**Why English only.** The chosen speech model is English only, which also means it never switches to
another language on an accent.

## When the conversation goes to the model

Reiner keeps what the room says since the last message (`conversation.ts`) and sends it:

- **when someone says the name**, at the next pause (`pauseSeconds`: a 2 s gap in speaking;
  `/voice delay <seconds>`), so "Assistant," and the request after it go together even when the speech detector
  cut them into two lines. The message is marked `addressed`, and goes about 2 s after the speaker stopped.
  The gap counts from when the last line's speech ended (listening's start plus the line's end time,
  `conversation.ts`), not from when the line arrived, which is half a second to a second later. **Why 2 s
  from the end of speech:** at 0.8 s from arrival, "Assistant," went on its own while the speaker paused to
  think, before the request; shorter than about 0.5 s splits requests where
  people stop to think;
- **when following along** (`follow`, on by default): once `followSeconds` (60) of conversation has
  gathered, at a pause, with at least 8 words; or sooner, once the room has been silent for
  `followSilenceSeconds` (10), with at least 3 words. **Why the silence:** a silence after a request usually
  means people are waiting for an answer, often because the speech model wrote the name some other way;
  without it they waited out the whole minute. The model answers `(listening)` unless it needs a file
  the people mention: it asks for it with `share_files`, or `share_project` when it has not seen the file
  list yet, as it would for a typed prompt. `/voice follow off` sends only when the name is said.

**While the model answers**, nothing is sent: the harness takes one message at a time, and an answer can
take 5 to 20 seconds. What the room says meanwhile is kept, marked, and goes in the next message under
"Said while you were answering", followed by "Then:" and what came after the answer. The instructions tell
the model that such lines may react to its answer or add to the request, and are not a separate request
unless they say so. **Why:** people keep talking while the model thinks ("while it's thinking, also add
the dates"); sending each line on its own would queue answers to half-requests.

## What the model is told

When the engine is ready, the first message (`startMessage` in `prompts.ts`) tells the model how voice
mode works. It goes as a message, not in the saved custom instructions, so turning voice mode on needs no
`/instructions sync`:

- the transcript format, `[S1 03:12] text`, with speakers numbered in the order they first spoke;
- its name, and that it acts only on `addressed` messages; otherwise it answers `(listening)` or asks for
  a file it needs. Speech-to-text often writes the name as another word, so a line that plainly asks an
  assistant for something counts as addressed;
- every answer to an addressed message starts with `voice__speak`, since the room hears only that, not the
  reply on screen. To speak, call `voice__speak` with `{"text": "…"}`: one or two short sentences, plain words, no lists or
  code; anything longer goes in the reply as text for the screen, and the speech says it is there;
- file tools, other tools and changes work as usual, and the user confirms every change;
- what "Said while you were answering" means;
- that a cut-off answer should not be repeated unless asked.

**The speak tool is listed like any other plugin tool.** While voice mode is on, the first prompt in each
chat ends with the tools line, as the MCP plugin's does: "One more tool you can call the same way while
voice mode is on: voice__speak…", with an example call (`speakToolLine`). **Why:** named only in the
instructions' prose, the tool did not look like one; asked what tools it had, Copilot listed `share_files`
and the others and said `voice__speak` was not enabled, and never called it.

Each later message starts with `[voice]` (or `[voice] addressed`). It opens with where the last spoken
answer was cut off, if it was ("after: "…". Not spoken: "…""). An addressed message ends with a reminder to
answer aloud with `voice__speak`; one sent after a silence (`followSilenceSeconds`) without the name ends
with: if the last lines ask for something, they are for you (the name may be misheard), so act and answer
aloud, otherwise `(listening)`. **Why repeated:** the instructions go once, at the start; several messages
later Copilot answered on screen only and the room heard nothing.

## Speaking

`voice__speak` is answered like any other tool. The text goes to the engine, which speaks it sentence by
sentence after anything already queued; the transcript shows `🔊 …`; and the answer goes back to the model:
"Done: spoken aloud in the room. Continue with anything else the request needs (files, changes, details on
screen); if nothing is left, reply (listening)." **Why not quiet:** it was a quiet tool at first
(`PluginSession.quiet`, the turn ended with no answer), but Copilot waits for a tool's result before going
on, so after speaking it stopped, and the rest of the request (the change, the file) never came.

## Echo and interrupting

- **Esc** while it speaks stops it at once and drops the rest (`PluginSession.escape`, taken only when
  nothing else is under way). The engine reports what had been spoken, and the next message tells the
  model where it was cut off.
- **It does not hear itself.** While it speaks, and for 300 ms after, the engine ignores the microphone
  (half duplex), and drops any transcript that matches what it just said. Where WebRTC echo cancellation
  is installed, the engine uses it too.
- **Talking over it** (`/voice bargein on`, off by default) stops it when a person says at least
  `bargeInWords` (3) words while it speaks: words recognised by the speech model from a speaker that is not
  its own voice, not just noise. The engine then keeps listening while it speaks, which needs echo
  cancellation to be dependable: it works best with a headset or a speakerphone that cancels echo itself;
  on laptop speakers, use Esc.

## Noise

What counts as speech, in the order the microphone's sound passes through (`voice.noise`, `/voice noise`;
each takes effect at the next `/voice start`):

| Setting        | Default    | What it does                                                                                                                                                                                                      |
| -------------- | ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `gateDb`       | off        | A noise gate: 10 ms frames quieter than this (dBFS, e.g. `-50`) are silenced first. Use the meter to pick it: just above the room's quiet level.                                                                  |
| `suppression`  | `moderate` | WebRTC noise suppression (`off`, `low`, `moderate`, `high`, `veryHigh`): fans, hum, keyboard. Needs the echo-cancellation package `/voice install` adds; without it, a status line says so and listening goes on. |
| `vadThreshold` | `0.5`      | How sure the speech detector (Silero) must be that a sound is speech (0.05–0.95). Higher ignores more background talk and noise, and may miss quiet speakers.                                                     |
| `minWords`     | `1`        | Lines with fewer words are dropped (coughs and "mm" that come out as a word).                                                                                                                                     |

`/voice noise` shows them; `/voice noise suppression high`, `/voice noise threshold 0.6`, `/voice noise
gate -50` (or `off`) and `/voice noise minwords 2` change them.

## The log

Every session writes `.reiner/logs/voice-YYYY-MM-DD.log` in the project (`log.ts`): each line heard
(`heard [S1] …`), each message sent to the model in full (`sent …`), what was spoken and where it was cut
off, pauses, errors, and the engine's own output (`engine …`), which shows model loading and any failure in
speech-to-text. The ready line in the transcript names the file. **Why:** speech-to-text errors happen in
the engine; without the log they were invisible, and a session that heard nothing could not be explained.

## The transcript

`/voice transcript on` writes what the room says and what the model speaks aloud to a Markdown file in the
project's `.reiner/transcripts/` (`transcript.ts`), one line each: the time, the speaker (`S1`… or the
model's name) and the words. `/voice transcript off` stops writing; `on` again continues the same file, with
a line marking the gap. One voice session (from `/voice start` to `/voice stop`) is one file,
`voice-YYYY-MM-DD-HHMMSS.md`, named when the transcript is first turned on. A pause does not end the
session, so the file carries on after `/voice resume`; `/voice stop` closes it and turns the transcript off.
**Why apart from the log:** the log is for working out what went wrong; the transcript is the meeting's
record, to read or share, without engine lines and messages to the model.

## The engine

A child process: `python -u -m reiner_voice`, run from the package's `engine/` folder with the Python that
`/voice install` set up (`engine.ts`). It speaks JSON lines over stdin and stdout; its error output is
kept for error messages only.

**It never outlives Reiner.** `/voice stop`, `/exit` and Ctrl+C ask it to stop and close its input; one
still loading models that has not gone within 3 seconds is killed. Any other end of Reiner (a closed
terminal window, a kill signal) kills every engine still running. On Windows the environment's
`python.exe` is a launcher that runs the real interpreter as a child, so the whole process tree is
killed (`taskkill /T`); killing the launcher alone would leave the interpreter, with its models in
memory, running.

| Reiner sends                                                           | The engine answers                                                                         |
| ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `start` with the config (name, boost words, models, devices, barge-in) | `status` lines while it loads (and downloads), then `ready` with where each model runs     |
|                                                                        | `segment`: a finished sentence, its speaker (`S1`…) and times                              |
| `speak` (id, text)                                                     | `speaking`, then `spoken`, or `interrupted` with what was spoken and the rest              |
| `stop` (Esc)                                                           | `interrupted` (by `key`) for what was playing and each queued item                         |
| `devices`                                                              | `devices`: microphones and speakers                                                        |
| `pause` / `resume`                                                     | stops or resumes feeding the microphone to speech-to-text; the models stay loaded          |
|                                                                        | `level`: the loudest microphone level (dBFS) over the last quarter second, while listening |
| `shutdown`                                                             | exits (it also exits when stdin closes)                                                    |

Models (English, all licences allow commercial use; check the NVIDIA ones' terms for your use):

| Job             | Model                                                                                                     | Runs on                    |
| --------------- | --------------------------------------------------------------------------------------------------------- | -------------------------- |
| Who is speaking | `nvidia/diar_streaming_sortformer_4spk-v2.1`, the streaming diarizer (up to 4 speakers, about 1 s behind) | GPU, or CPU (slow)         |
| The words       | `nvidia/parakeet-tdt-0.6b-v2` (English), on each utterance Silero VAD cuts, with word times               | GPU, or CPU (slow)         |
| The voice       | Kokoro-82M (`hexgrad/Kokoro-82M`, Apache-2.0), voices such as `af_heart`, `bm_george`                     | GPU or CPU; fast on either |

About 4–4.5 GB of GPU memory together; a model that does not fit on the GPU falls back to the CPU, and a
status line says so. `/voice device stt|tts auto|gpu|cpu` moves either one; `auto` (the
default) uses the NVIDIA GPU when there is one and the CPU otherwise.

Parakeet decodes without CUDA graphs (`use_cuda_graph_decoder` off): with them, on Windows, the second
transcription of a session hit a CUDA illegal memory access, which breaks the GPU for the rest of the
process. Short utterances lose nothing measurable. If speech-to-text still fails with a CUDA error, the
engine reports it as fatal and voice mode stops, with the advice to start again or move speech-to-text to
the CPU; an error that is not a CUDA one is reported once and listening goes on. **Why:** before, every
utterance failed silently while the meter still showed `hearing`.

How the two meet (`engine/reiner_voice/stt.py`): the diarizer runs on the microphone chunk by chunk and
keeps its speaker memory, so S1 stays S1; each recognised word takes the speaker the diarizer heard most
over that word's time; a lone word that disagrees with both neighbours joins them; and runs of words by
one speaker become one segment.

**Why these.** Parakeet alone has no speaker labels; NVIDIA's streaming diarizer adds them live. pyannote
and WhisperX label speakers only after the fact. NVIDIA's multitalker Parakeet does both in one model, but
its streaming path is written around audio files and NeMo's internal classes; the engine uses NeMo's
public calls only, so it keeps working across NeMo releases. It can take the multitalker model later
behind the same interface. Kokoro is small, quick and swappable by voice name. Models that would cost the
speaker labels are not offered by `/voice stt`.

## Installing

`/voice install` (`setup.ts`, with the helpers in `install.ts`):

1. Makes a Python environment in `~/.reiner/voice/venv`: with `uv` when it is installed (it fetches
   Python 3.12 if needed), otherwise with a Python already on the machine: 3.12, 3.11 from 3.11.4 or 3.10
   from 3.10.12 (`findPython`). **Why the patch versions:** the engine unpacks model archives with
   `tarfile`'s `data` filter, so nothing in an archive can land outside its folder, and older patch
   releases do not have it.
2. Installs PyTorch (`engine/requirements-torch.txt`): the CUDA 12.8 build when `nvidia-smi` answers, the
   CPU build otherwise. Run again on a machine with an NVIDIA card, it replaces a CPU build it finds.
3. Installs the engine's packages (`engine/requirements.txt`): NeMo's speech part, Silero VAD, Kokoro with
   misaki (which brings its own espeak-ng), sounddevice and numpy, with the installed PyTorch pinned
   (`~/.reiner/voice/constraints.txt`). **Why the pin:** left alone, NeMo's resolver takes the newest
   PyTorch from PyPI, which on Windows is a CPU build, and the card goes unused.
4. Tries echo cancellation (`engine/requirements-aec.txt`, WebRTC AEC3); when it does not install, the
   engine still mutes the microphone while it speaks.
5. Warms up (`python -m reiner_voice --prefetch`): imports PyTorch, NeMo and Kokoro once and downloads the
   three models into Hugging Face's cache, showing each step and the download as it goes. **Why:** the
   first import of NeMo writes thousands of files' bytecode and can take minutes on Windows (more while an
   antivirus scans them); done here, where waiting is expected, the first `/voice start` only loads.

**Run again, it skips what works.** Each step checks first: the environment is there; PyTorch is
installed, with CUDA where the card could use it; `python -m reiner_voice --prefetch --check` finds every
package and echo cancellation (by module, without importing them, so it takes a second) and every model in
the cache. The summary names what was skipped. `/voice install force` redoes every step except making the
environment: PyTorch and the engine's own packages are reinstalled (never their dependencies, which would
bring PyTorch from PyPI), and the warm-up runs again. **Why:** a second install used to take minutes even
when everything worked.

**Then it writes the settings into the project** (`defaults.ts`, through `addConfigDefaults` in core): each
voice setting the project's `.reiner/config.jsonc` does not have yet goes into its `voice` block, with a
comment that says what it does, and with the value in effect (from the global config, else the default),
so writing it changes nothing. Settings already there, and their comments, stay; a block setting that is
there (`captions`) gets only its missing keys. Devices, `python` and `hfToken` are left out, since their
default is to be absent. **Why:** the settings are easier to find and change in the file than in these docs.

Models live in Hugging Face's usual cache. `engine/INSTALL.md` has the steps by hand and what each system
needs (Linux needs PortAudio, `libportaudio2`).

**While starting**, the engine says each step (loading PyTorch and NeMo, the diarizer, the speech model,
the voice, the microphone) once in the transcript, and a heartbeat every 10 seconds repeats the step with
the time so far and the size downloaded, shown on the status line (`progress.py`). Later starts reuse
the compiled files and the downloaded models.

**Models load from folders unpacked once** (`engine/reiner_voice/models.py`). A `.nemo` model is an
archive, and NeMo's `from_pretrained` unpacks it into a new temporary folder on every load (470 MB for the
diarizer, 2.4 GB for Parakeet), which an antivirus then scans again. The engine unpacks each cached archive
once into `~/.reiner/voice/models/` (about 3 GB) and points NeMo at it (`model_extracted_dir`); the first
start does the unpacking and says so. When every model is cached, starts also skip Hugging Face's online
checks (`HF_HUB_OFFLINE`). **Why:** on a Windows laptop with an 8 GB card, a start went from 2–3 minutes
to about 40 seconds.

## Settings

The `voice` block of the project's config (`config.ts`). `/voice` commands write it.

| Key                                               | Default                        |                                                                                                                                |
| ------------------------------------------------- | ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------ |
| `name`                                            | `"Assistant"`                  | what the room calls the model                                                                                                  |
| `aliases`                                         | none                           | other spellings that count as the name (`/voice alias <word>`)                                                                 |
| `speaker`                                         | `"af_heart"`                   | the Kokoro voice                                                                                                               |
| `speed`                                           | `1`                            | speaking speed, 0.5–2                                                                                                          |
| `stt.model`, `stt.device`                         | Parakeet TDT 0.6B v2, `"auto"` | speech-to-text and where it runs                                                                                               |
| `tts.model`, `tts.device`                         | Kokoro-82M, `"auto"`           | the voice model and where it runs                                                                                              |
| `pauseSeconds`                                    | `2`                            | a gap in speaking before what was said goes to the model                                                                       |
| `follow`, `followSeconds`, `followSilenceSeconds` | `true`, `60`, `10`             | send without the name, at a pause after this many seconds, or after this much silence                                          |
| `bargeIn`, `bargeInWords`                         | `false`, `3`                   | talking over it stops it                                                                                                       |
| `captions`                                        | off, 1 line, 3 s               | what the room says above the prompt instead of in the transcript (`on`, `lines`, `seconds`)                                    |
| `noise`                                           | see [noise](#noise)            | `suppression`, `vadThreshold`, `gateDb`, `minWords`                                                                            |
| `input`, `output`                                 | system default                 | microphone and speaker, by name or index (`/voice devices` lists them)                                                         |
| `python`                                          | the installed environment      | another Python to run the engine                                                                                               |
| `hfToken`                                         | none                           | a Hugging Face token for higher download limits, or `env:NAME` to read it from a variable; the models are public and need none |

## Commands

| Command                                 | Does                                                                                             |
| --------------------------------------- | ------------------------------------------------------------------------------------------------ |
| `/voice`                                | The state and the settings                                                                       |
| `/voice start` / `stop`                 | Listen (after the consent question) / stop                                                       |
| `/voice name <Name>`                    | The name the room uses                                                                           |
| `/voice speaker <voice>`                | The Kokoro voice (any Kokoro voice name; downloaded on first use)                                |
| `/voice stt <model>`                    | Speech-to-text, from the models that keep speaker labels only                                    |
| `/voice device stt\|tts auto\|gpu\|cpu` | Where a model runs                                                                               |
| `/voice follow on\|off`                 | Follow along, or send only when the name is said                                                 |
| `/voice bargein on\|off`                | Whether talking over it stops it                                                                 |
| `/voice pause` / `resume`               | Stop hearing the room and keep the models loaded / listen again                                  |
| `/voice captions on\|off\|<lines>`      | Captions above the prompt instead of transcript lines                                            |
| `/voice transcript on\|off`             | Write the session to `.reiner/transcripts/` ([the transcript](#the-transcript))                  |
| `/voice delay <seconds>`                | How long a gap in speaking sends what was said (0.5–10, default 2)                               |
| `/voice alias <word>`                   | Another spelling of the name the speech model writes (from the captions or the log)              |
| `/voice noise …`                        | What counts as speech ([noise](#noise))                                                          |
| `/voice devices`                        | List microphones and speakers (while on)                                                         |
| `/voice install [force]`                | Set up the engine, skipping what works (`force` redoes it); writes the settings into the project |

Changes to the engine's settings take effect at the next `/voice start`.

## Not yet

- Not tried live: the engine's models, devices and echo handling are unverified on real hardware.
- The model's `(listening)` replies show in the transcript; hiding them needs a plugin hook on replies.
- A chat started fresh while voice mode is on does not get the instructions again: `/voice stop` and
  `/voice start` send them.
