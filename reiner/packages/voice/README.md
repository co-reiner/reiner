# @co-reiner/voice

**Voice mode for [Reiner](https://www.npmjs.com/package/@co-reiner/reiner).** Talk with the harness's
model in a room of two or three people. Reiner listens through your microphone, writes down who said what
**on your computer**, sends the conversation to the model when someone calls it by name, and speaks its
short answers aloud. Longer answers, diagrams and files stay on the screen and in your project, as when
you type.

> **Ask the room first.** Speech-to-text and the spoken voice run locally, but what everyone says is sent
> as text to the harness (for Microsoft 365 Copilot, to Microsoft). `/voice start` asks whether everyone
> has agreed, and starts only on a "y". Check your organisation's rules on recording meetings.

## Requirements

- Reiner, and Node.js 22 or later.
- Python 3.12, 3.11 (3.11.4 or later) or 3.10 (3.10.12 or later), or [uv](https://docs.astral.sh/uv/) (it fetches Python for you).
- An NVIDIA graphics card with about 4 GB of free memory is best (8 GB cards work). Without one, everything
  runs on the processor, more slowly.
- About 6 GB of disk for PyTorch, the speech packages and the models. On Linux, PortAudio
  (`sudo apt install libportaudio2`).
- English speech. The speech model is English only, so it never switches language on an accent.

## Getting started

```
/plugin add voice        # or, from the shell: reiner plugin add voice
```

Restart Reiner, then:

```
/voice install           # sets up the speech engine in ~/.reiner/voice (once; a few GB)
/voice start             # asks about consent, then listens; the first start downloads the models
```

Talk as usual. Each sentence shows on screen as `[S1 03:12] …`, with speakers numbered as they first
speak. Say the name to ask: **"Assistant, we need a diagram for this."** The model reacts as if you had typed
it: it may ask for project files (you confirm as usual), call your MCP tools, show a diagram, or save
`Summary.md` to your project after a y/N.

- **Stop it speaking:** press `Esc`. It is told where it was cut off.
- **Talk over it** to stop it: `/voice bargein on` (off by default). It needs at least three words from a
  person, not noise, and works best with a headset.
- While the model is answering, keep talking: what you say is kept and sent with the next message, marked
  as said while it answered.
- With `follow` on (the default), the conversation also goes now and then without the name, so the model
  can ask for a file you mention ("in document ABC we have…"). It stays silent otherwise.
- The status line shows a meter of what the microphone hears (`🎙 hearing ▆` while someone talks).
- `/voice pause` stops listening without unloading anything; `/voice resume` carries on at once.
- `/voice stop` ends it.
- Everything heard and sent is logged in the project's `.reiner/logs/voice-YYYY-MM-DD.log`.
- If the captions show the name spelt some other way ("Arena, can you…"), `/voice alias Arena` adds it;
  a missed name means the request waits for following along (10 s of silence, or 60 s at most).
- What was said goes to the model after a 2 s gap in speaking; `/voice delay <seconds>` changes it.
- `/voice transcript on` writes what is said (and what Reiner speaks) to `.reiner/transcripts/`, one file per
  `/voice start`; `off` stops it, `on` again continues the same file, and a pause does not end it.

## If it loads slowly

The first start after installing loads PyTorch and NeMo: tens of thousands of files. On Windows, real-time
antivirus scanning checks each file the first time it is opened, which can stall the start for many
minutes. The status line shows the step and the time so far. `/voice install` warms everything up once,
so run it (again) before the first `/voice start`. If starts stay slow, the cause is usually the scan;
whether to exclude `~/.reiner/voice` from it is your (or your IT team's) decision.

## Commands

| Command                                 | Does                                                                                                                                                                  |
| --------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/voice`                                | The state and the settings                                                                                                                                            |
| `/voice start` / `stop`                 | Listen / stop                                                                                                                                                         |
| `/voice name <Name>`                    | The name to call it by (default `Assistant`, which speech-to-text gets right)                                                                                         |
| `/voice speaker <voice>`                | The voice, any [Kokoro voice](https://huggingface.co/hexgrad/Kokoro-82M) such as `af_heart`, `bf_emma`, `bm_george`                                                   |
| `/voice stt <model>`                    | The speech-to-text model; only ones that keep speaker labels are offered                                                                                              |
| `/voice device stt\|tts auto\|gpu\|cpu` | Where each model runs (`auto`: the graphics card when there is one)                                                                                                   |
| `/voice follow on\|off`                 | Follow along, or send only when the name is said                                                                                                                      |
| `/voice bargein on\|off`                | Whether talking over it stops it                                                                                                                                      |
| `/voice pause` / `resume`               | Stop hearing the room, keeping everything loaded / listen again                                                                                                       |
| `/voice captions on\|off\|<lines>`      | Show what is said above the prompt for 3 seconds instead of in the transcript                                                                                         |
| `/voice noise …`                        | Noise suppression, how sure the speech detector must be, a noise gate, dropping one-word bits                                                                         |
| `/voice devices`                        | List microphones and speakers (while on)                                                                                                                              |
| `/voice install [force]`                | Set up the speech engine; run again, it skips what already works (`force` redoes it). Adds the voice settings, with comments, to the project's `.reiner/config.jsonc` |

The settings are saved in the project's `.reiner/config.jsonc`, under `voice`.

The models are public, so no Hugging Face account is needed. For higher download limits, add a token to
your global config (`~/.reiner/config.jsonc`), not a project's: `"voice": { "hfToken": "env:HF_TOKEN" }`
reads it from the `HF_TOKEN` environment variable, or put the token itself there. It is only used when a
model downloads.

## Licence

MIT. The models it downloads have their own licences: NVIDIA's Parakeet and Sortformer models (NVIDIA Open
Model Licence) and Kokoro-82M (Apache-2.0).
