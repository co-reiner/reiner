/**
 * @file `/voice install`: a Python environment of the engine's own under the user's home, PyTorch for the
 * NVIDIA card when there is one (kept while the speech packages install), the engine's packages, and a
 * warm-up that imports them once and downloads the models, so the first `/voice start` only loads. Run
 * again, it checks each part and skips what works; `force` redoes every step.
 * @see {@link ../docs/voice.md#installing | Voice mode: installing}
 */
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { engineEnv, type VoiceSettings } from './config.ts';
import { ENGINE_DIR } from './engine.ts';
import {
  findPython,
  hasNvidia,
  ok,
  run,
  TORCH_CUDA_INDEX,
  venvDir,
  venvPython,
  voiceHome,
} from './install.ts';

export interface InstallResult {
  gpu: boolean;
  aec: boolean;
  /** The steps skipped because what they set up already works. */
  skipped: string[];
}

type Settings = Pick<VoiceSettings, 'speaker' | 'stt' | 'tts' | 'hfToken'>;
/** How one install step runs: label, program, arguments; a failure throws with the end of its output. */
type Step = (label: string, cmd: string, args: string[]) => Promise<void>;
type Pip = (args: string[]) => [string, string[]];

/** What the engine's quick check found missing (`--prefetch --check`); everything when it cannot run. */
interface Missing {
  packages: string[];
  aec: boolean;
  models: string[];
}

async function ensureVenv(step: Step, uv: boolean, home?: string): Promise<boolean> {
  if (existsSync(venvPython(home))) return false;
  if (uv) await step('Creating the Python environment…', 'uv', ['venv', '--python', '3.12', venvDir(home)]);
  else {
    const found = await findPython();
    if (!found) {
      throw new Error(
        'Voice mode needs Python 3.10.12 or later, 3.11.4 or later, or 3.12, or uv (https://docs.astral.sh/uv/) to fetch one. Install either, then run /voice install again.',
      );
    }
    const [cmd, ...pre] = found as [string, ...string[]];
    await step('Creating the Python environment…', cmd, [...pre, '-m', 'venv', venvDir(home)]);
  }
  return true;
}

/** The installed PyTorch's version and CUDA version (`undefined` for a CPU build), or nothing. */
async function torchInfo(python: string): Promise<{ version: string; cuda?: string } | undefined> {
  const r = await run(python, [
    '-c',
    'import torch; print(torch.__version__); print(torch.version.cuda or "")',
  ]);
  if (r.code !== 0) return undefined;
  const [version, cuda] = r.out.trim().split(/\r?\n/).slice(-2);
  return version ? { version: version.trim(), ...(cuda?.trim() ? { cuda: cuda.trim() } : {}) } : undefined;
}

/**
 * The speech packages must not replace PyTorch: from PyPI, NeMo's resolver takes the newest PyTorch, which
 * on Windows is a CPU build. A constraints file pins the one installed (`2.11.0` lets `2.11.0+cu128` stay).
 */
async function pinTorch(python: string, home?: string): Promise<string[]> {
  const torch = await torchInfo(python);
  if (!torch) return [];
  const file = path.join(voiceHome(home), 'constraints.txt');
  await writeFile(file, `torch==${torch.version.split('+')[0]}\n`);
  return ['-c', file];
}

const modelArgs = (s?: Settings) =>
  s ? ['--stt', s.stt.model, '--tts', s.tts.model, '--voice', s.speaker] : [];

async function check(python: string, s?: Settings): Promise<Missing> {
  const r = await run(
    python,
    ['-m', 'reiner_voice', '--prefetch', '--check', ...modelArgs(s)],
    undefined,
    ENGINE_DIR,
  );
  try {
    return JSON.parse(r.out.trim().split(/\r?\n/).pop() ?? '') as Missing;
  } catch {
    return { packages: ['the engine'], aec: false, models: ['all'] };
  }
}

/** PyTorch: kept when it is there (with CUDA where the card could use it), unless forced. */
async function installTorch(
  python: string,
  uv: boolean,
  step: Step,
  pip: Pip,
  force: boolean,
): Promise<boolean> {
  const gpu = await hasNvidia();
  const before = await torchInfo(python);
  if (!force && before && (!gpu || before.cuda)) return false;
  const args = ['-r', path.join(ENGINE_DIR, 'requirements-torch.txt')];
  if (gpu) args.push('--index-url', TORCH_CUDA_INDEX);
  // Forced, or a CPU build where the card could be used (an earlier install's): replace it.
  if (before && (force || (gpu && !before.cuda))) {
    args.push(
      ...(uv ? ['--reinstall-package', 'torch', '--reinstall-package', 'torchaudio'] : ['--force-reinstall']),
    );
  }
  await step(gpu ? 'Installing PyTorch for the NVIDIA card…' : 'Installing PyTorch (CPU)…', ...pip(args));
  return true;
}

/** Forced: the engine's own packages again, never their dependencies (that would bring PyTorch from PyPI). */
const reinstall = (uv: boolean) =>
  uv
    ? ['nemo-toolkit', 'silero-vad', 'kokoro', 'misaki', 'sounddevice'].flatMap((p) => [
        '--reinstall-package',
        p,
      ])
    : ['--force-reinstall', '--no-deps'];

/**
 * Set up the engine. Uses `uv` when it is installed (fast, fetches a Python if needed), otherwise a Python
 * 3.10–3.12 already on the machine. Each part is checked first and skipped when it works: the environment,
 * PyTorch (a CPU build where an NVIDIA card could be used counts as broken), the packages, echo
 * cancellation, and the warm-up when every model is downloaded. `force` redoes them all, the environment
 * aside. Steps report through `onStatus`.
 */
export async function installEngine(
  onStatus: (text: string) => void,
  settings?: Settings,
  home?: string,
  force = false,
): Promise<InstallResult> {
  await mkdir(voiceHome(home), { recursive: true });
  const python = venvPython(home);
  const uv = await ok('uv', ['--version']);
  const env = settings ? engineEnv(settings) : {};
  const step: Step = async (label, cmd, args) => {
    onStatus(label);
    const r = await run(cmd, args, (line) => onStatus(`${label} ${line}`), ENGINE_DIR, env);
    if (r.code !== 0) throw new Error(`${label} failed:\n${r.out.trim().split('\n').slice(-6).join('\n')}`);
  };
  const pip: Pip = (args) =>
    uv
      ? ['uv', ['pip', 'install', '--python', python, ...args]]
      : [python, ['-m', 'pip', 'install', ...args]];
  const skipped: string[] = [];
  if (!(await ensureVenv(step, uv, home))) skipped.push('Python environment');
  if (!(await installTorch(python, uv, step, pip, force))) skipped.push('PyTorch');
  onStatus('Checking what is installed…');
  const missing = await check(python, settings);
  const pin = await pinTorch(python, home);
  if (force || missing.packages.length) {
    const args = ['-r', path.join(ENGINE_DIR, 'requirements.txt'), ...pin, ...(force ? reinstall(uv) : [])];
    await step('Installing the speech packages…', ...pip(args));
  } else skipped.push('speech packages');
  let aec = missing.aec;
  if (force || !aec) {
    // Echo cancellation is a bonus: without it the engine still mutes the microphone while it speaks.
    onStatus('Installing echo cancellation (optional)…');
    const [cmd, args] = pip(['-r', path.join(ENGINE_DIR, 'requirements-aec.txt'), ...pin]);
    aec = (await run(cmd, args, undefined, ENGINE_DIR)).code === 0;
  } else skipped.push('echo cancellation');
  const after = await torchInfo(python);
  const gpu = await hasNvidia();
  if (gpu && !after?.cuda) onStatus('PyTorch has no CUDA support after all: voice mode will run on the CPU.');
  if (force || missing.packages.length || missing.models.length) {
    await step('Warming up and downloading the models…', python, [
      '-u',
      '-m',
      'reiner_voice',
      '--prefetch',
      ...modelArgs(settings),
    ]);
  } else skipped.push('models (all downloaded)');
  return { gpu: gpu && !!after?.cuda, aec, skipped };
}
