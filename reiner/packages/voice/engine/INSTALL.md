# Installing the voice engine

The steps the Node installer runs, in order. How the engine fits in is in
[../docs/voice.md#the-engine](../docs/voice.md#the-engine).

## Requirements

- **Python 3.10 (3.10.12 or later), 3.11 (3.11.4 or later) or 3.12.** Not 3.13: `misaki` (Kokoro's
  phonemiser) declares `<3.13`. The patch versions matter: model archives are unpacked with `tarfile`'s
  `data` filter, which earlier releases do not have.
  3.12 is the recommended version (current NeMo prefers 3.12).
- **uv** is recommended: it can fetch a managed Python 3.12, so the user needs no system Python.
  Plain `python -m venv` plus pip works the same way if a suitable Python is on the PATH.
- About 6 GB of disk for the virtual environment (CUDA PyTorch is most of it) plus about 3 GB of
  models in the Hugging Face cache (`~/.cache/huggingface`, or `HF_HOME`), downloaded on first start.
- An NVIDIA GPU with 6 GB or more free is recommended; everything also runs on the CPU, slower.

## Steps

Run from the `engine/` folder. `<venv>` is where the installer keeps the environment, for example
`.reiner-voice/venv` in the user's data folder. `<py>` is the venv's interpreter:
`<venv>\Scripts\python.exe` on Windows, `<venv>/bin/python` on macOS and Linux.

1. **Create the environment.**
   - uv: `uv venv --python 3.12 <venv>` (uv downloads Python 3.12 if it is missing).
   - pip: `python3.12 -m venv <venv>` (Windows: `py -3.12 -m venv <venv>`), then
     `<py> -m pip install --upgrade pip`.
2. **Install PyTorch.** Detect an NVIDIA GPU by running `nvidia-smi` (exit code 0 means present).
   - GPU (Windows, Linux): `uv pip install --python <py> -r requirements-torch.txt --index-url https://download.pytorch.org/whl/cu128`
     (pip: `<py> -m pip install -r requirements-torch.txt --index-url https://download.pytorch.org/whl/cu128`).
     cu128 covers Turing to Blackwell (RTX 20 to RTX 50) and needs an NVIDIA driver of 570 or later;
     with an older driver use `cu126` instead (no RTX 50 support).
   - No GPU, or macOS: `uv pip install --python <py> -r requirements-torch.txt` (the PyPI build; on
     Linux this is the CUDA build and is large, so prefer `--index-url https://download.pytorch.org/whl/cpu`
     there when there is no GPU).
3. **Install the engine's packages.** `uv pip install --python <py> -r requirements.txt`
   (pip: `<py> -m pip install -r requirements.txt`). Torch is already present, so NeMo keeps it.
4. **Optional echo cancellation.** `uv pip install --python <py> -r requirements-aec.txt`.
   If it fails, carry on: the engine reports `"aec": false` and uses half-duplex only.
5. **Check.** `<py> -m reiner_voice --fake` with stdin `{"type":"start","config":{}}` should print
   a `ready` line at once. A real start downloads the models on first run and reports progress as
   `status` lines.

## Per operating system

|                                                 | Windows                                   | macOS                       | Linux                                                                 |
| ----------------------------------------------- | ----------------------------------------- | --------------------------- | --------------------------------------------------------------------- |
| PortAudio (sounddevice)                         | bundled in the wheel                      | bundled in the wheel        | install `libportaudio2` (Debian/Ubuntu) or `portaudio` (Fedora, Arch) |
| espeak-ng (Kokoro's fallback for unknown words) | bundled by `espeakng-loader`              | bundled                     | bundled                                                               |
| libsndfile (soundfile)                          | bundled                                   | bundled                     | bundled in current wheels                                             |
| ffmpeg                                          | not needed (audio goes to NeMo as arrays) | not needed                  | not needed                                                            |
| GPU                                             | CUDA                                      | none: CPU (MPS is not used) | CUDA                                                                  |

- **Windows:** quote the extra in shells that parse brackets: `"nemo-toolkit[asr]"`. The engine patches
  the missing `signal.SIGKILL` that some NeMo versions touch on import. Hugging Face prints a symlink
  warning without Developer Mode; the engine silences it and the cache still works.
- **NumPy:** older NeMo releases broke on NumPy 2 (`np.sctypes`). Recent NeMo releases are expected to
  work with NumPy 2 (not yet checked on this engine); if an import error names `sctypes`, install
  `"numpy<2"`.
- **spaCy model:** `en_core_web_sm` is installed from its GitHub wheel in step 3, so `misaki` does not
  try to pip-install it while the engine runs.

## Memory

Expected GPU memory with everything on CUDA, in fp32: Parakeet TDT 0.6B about 2.5 to 3 GB while
transcribing, streaming Sortformer about 0.7 GB, Kokoro-82M about 0.5 GB, plus the CUDA context
(about 0.4 GB per process): **about 4 to 4.5 GB in total**, inside 7 GB free. If loading on the GPU
fails (out of memory), that component falls back to the CPU and a `status` line says so. Setting
`tts.device` to `"cpu"` frees about 0.5 GB; Kokoro is fast enough on a CPU.
