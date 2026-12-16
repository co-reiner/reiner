/**
 * @file Where the engine's Python environment lives, and running programs for `/voice install`: finding a
 * Python, checking for an NVIDIA card, passing a program's progress lines on as it runs.
 * @see {@link ../docs/voice.md#installing | Voice mode: installing}
 */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** Where the engine's Python environment lives: `~/.reiner/voice/venv`. Models go to Hugging Face's cache. */
export const voiceHome = (home: string = os.homedir()) => path.join(home, '.reiner', 'voice');
export const venvDir = (home?: string) => path.join(voiceHome(home), 'venv');

/** The environment's Python, where `/voice install` puts it. */
export const venvPython = (home?: string) =>
  process.platform === 'win32'
    ? path.join(venvDir(home), 'Scripts', 'python.exe')
    : path.join(venvDir(home), 'bin', 'python');

/** PyTorch builds for NVIDIA cards (CUDA 12.8 runs on current drivers). */
export const TORCH_CUDA_INDEX = 'https://download.pytorch.org/whl/cu128';
/** The Python versions NeMo supports. */
export const PYTHONS = ['3.12', '3.11', '3.10'];
/**
 * The first patch release of each that will do: the engine unpacks model archives with `tarfile`'s `data`
 * filter (nothing lands outside the folder), which 3.10 has from 3.10.12 and 3.11 from 3.11.4.
 */
const MIN_PATCH: Record<string, number> = { '3.12': 0, '3.11': 4, '3.10': 12 };

/** True for a Python version (`3.11.9`) the engine runs on. */
export function pythonFits(version: string): boolean {
  const m = /^(\d+\.\d+)\.(\d+)$/.exec(version.trim());
  const least = m?.[1] === undefined ? undefined : MIN_PATCH[m[1]];
  return least !== undefined && Number(m?.[2]) >= least;
}

export interface Run {
  code: number | null;
  out: string;
}

/**
 * Run a program, passing its latest output line to `onLine` as it goes. Lines end at a newline or a carriage
 * return, so a progress bar redrawn in place (a download) shows as it moves.
 */
export function run(
  cmd: string,
  args: string[],
  onLine?: (line: string) => void,
  cwd?: string,
  env: Record<string, string> = {},
): Promise<Run> {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, {
      cwd,
      windowsHide: true,
      env: { ...process.env, ...env, PYTHONIOENCODING: 'utf-8' },
    });
    let out = '';
    const take = (c: Buffer) => {
      out = (out + c.toString()).slice(-8000);
      const last = c
        .toString()
        .split(/\r|\n/)
        .map((l) => l.trim())
        .filter(Boolean)
        .pop();
      if (last && onLine) onLine(last.slice(0, 120));
    };
    child.stdout.on('data', take);
    child.stderr.on('data', take);
    child.on('error', (e) => resolve({ code: null, out: e.message }));
    child.on('close', (code) => resolve({ code, out }));
  });
}

export const ok = async (cmd: string, args: string[]) => (await run(cmd, args)).code === 0;

/** A Python the engine runs on, as the command that starts it, or undefined. */
export async function findPython(): Promise<string[] | undefined> {
  const tries =
    process.platform === 'win32' ? PYTHONS.map((v) => ['py', `-${v}`]) : PYTHONS.map((v) => [`python${v}`]);
  for (const t of [...tries, ['python3'], ['python']]) {
    const [cmd, ...pre] = t as [string, ...string[]];
    const r = await run(cmd, [...pre, '-c', 'import sys; print("%d.%d.%d" % sys.version_info[:3])']);
    if (r.code === 0 && pythonFits(r.out.trim().split(/\s+/).pop() ?? '')) return t;
  }
  return undefined;
}

/** True when an NVIDIA driver answers (`nvidia-smi`), so PyTorch should come with CUDA. */
export const hasNvidia = () => ok('nvidia-smi', ['-L']);

/** The Python the engine runs with: the setting, or the one `/voice install` set up. */
export const enginePython = (setting: string | undefined, home?: string): string | undefined =>
  setting ?? (existsSync(venvPython(home)) ? venvPython(home) : undefined);
