// @provenance new

/**
 * Worker processes for the multi-process tests: spawn with a deadline, a completion marker on stdout, and the whole
 * process tree killed on timeout or when the test file ends.
 *
 * Workers are .ts files run by Node's built-in type stripping (no loader). Their argv carries only a mode, paths and
 * numbers, so the completion marker `WORKER-DONE <mode> <id> <count>` can never match the command line. A verdict is
 * taken from the marker and the exit code, never from stderr (which may carry runtime warnings).
 */
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { sleepSync } from '../../src/index.ts';

const SCRIPTS = {
  race: fileURLToPath(new URL('../workers/race-worker.ts', import.meta.url)),
  file: fileURLToPath(new URL('../workers/file-worker.ts', import.meta.url)),
} as const;

export interface Worker {
  readonly label: string;
  readonly child: ChildProcess;
  stdout(): string;
  stderr(): string;
  readonly exited: Promise<number>;
}

const live = new Set<ChildProcess>();

export function startWorker(script: keyof typeof SCRIPTS, args: string[], label = args.join(' ')): Worker {
  const child = spawn(process.execPath, [SCRIPTS[script], ...args], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  live.add(child);
  let out = '';
  let err = '';
  child.stdout?.on('data', (b: Buffer) => { out += b.toString(); });
  child.stderr?.on('data', (b: Buffer) => { err += b.toString(); });
  const exited = new Promise<number>((resolve) => {
    child.on('close', (code) => {
      live.delete(child);
      resolve(code ?? -1);
    });
  });
  return { label, child, stdout: () => out, stderr: () => err, exited };
}

/** Kill a process and all of its descendants. */
export function killTree(child: ChildProcess): void {
  if (!child.pid || child.exitCode !== null) return;
  if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
  else child.kill('SIGKILL');
}

/** Kill every worker still running (used by after() hooks and by deadline handling). */
export function killAll(): void {
  for (const c of [...live]) killTree(c);
}

/** Wait for a worker to exit within `timeoutMs`; on the deadline its tree is killed and the test fails. */
export async function finish(w: Worker, timeoutMs = 60_000): Promise<{ code: number; stdout: string; stderr: string }> {
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<'deadline'>((resolve) => { timer = setTimeout(() => resolve('deadline'), timeoutMs); });
  const r = await Promise.race([w.exited, deadline]);
  clearTimeout(timer);
  if (r === 'deadline') {
    killTree(w.child);
    throw new Error(`worker "${w.label}" did not finish within ${timeoutMs} ms (tree killed); stderr: ${w.stderr().slice(-2000)}`);
  }
  return { code: r, stdout: w.stdout(), stderr: w.stderr() };
}

/** The count in a worker's completion marker for `mode` and `id`, or null when the marker is absent. */
export function doneCount(stdout: string, mode: string, id: string): number | null {
  for (const line of stdout.split(/\r?\n/)) {
    const m = /^WORKER-DONE (\S+) (\S+) (\d+)$/.exec(line.trim());
    if (m && m[1] === mode && m[2] === id) return Number(m[3]);
  }
  return null;
}

/** Poll `pred` every few milliseconds until it holds; throws after `timeoutMs`. */
export async function waitUntil(pred: () => boolean, label: string, timeoutMs = 30_000): Promise<void> {
  const end = Date.now() + timeoutMs;
  while (!pred()) {
    if (Date.now() > end) throw new Error(`timed out after ${timeoutMs} ms waiting for ${label}`);
    await new Promise((r) => setTimeout(r, 5));
  }
}

/** Synchronous variant for use inside a synchronous hook (the caller is blocked in a sync library call). */
export function waitUntilSync(pred: () => boolean, label: string, timeoutMs = 30_000): void {
  const end = Date.now() + timeoutMs;
  while (!pred()) {
    if (Date.now() > end) throw new Error(`timed out after ${timeoutMs} ms waiting for ${label}`);
    sleepSync(2);
  }
}
