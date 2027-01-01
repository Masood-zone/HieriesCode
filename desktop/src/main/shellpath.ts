// An app opened from the Dock or a launcher doesn't get the PATH of the user's terminal, so git, node or
// npm from Homebrew or nvm would seem to be missing. Ask the login shell for it once, at the start.
import { spawn } from 'node:child_process';

const MARK = '__hieries_path__';
const TIMEOUT_MS = 4000;

/** The PATH between the marks in the shell's output (a profile may print other things), then the folders of `current` it lacks. */
export function mergePath(output: string, current: string): string {
  const found = output.split(MARK)[1]?.trim() ?? '';
  return [...new Set([...found.split(':'), ...current.split(':')])].filter((p) => p.startsWith('/')).join(':');
}

/** Use the login shell's PATH from now on. A slow or broken profile changes nothing. */
export function adoptShellPath(): Promise<void> {
  if (process.platform === 'win32') return Promise.resolve();
  const shell = process.env.SHELL || (process.platform === 'darwin' ? '/bin/zsh' : '/bin/bash');
  return new Promise((resolve) => {
    // printenv, not $PATH: fish and csh write theirs differently. Detached: an interactive shell may
    // otherwise take over the terminal the app was started from.
    const child = spawn(shell, ['-ilc', `echo ${MARK}; printenv PATH; echo ${MARK}`], { detached: true, stdio: ['ignore', 'pipe', 'ignore'] });
    let output = '';
    let over = false;
    const done = (): void => {
      if (over) return;
      over = true;
      clearTimeout(timer);
      child.stdout.destroy();
      if (output.split(MARK).length > 2) process.env.PATH = mergePath(output, process.env.PATH ?? '');
      resolve();
    };
    const timer = setTimeout(() => {
      try { if (child.pid) process.kill(-child.pid, 'SIGKILL'); } catch { /* already gone */ }
      done();
    }, TIMEOUT_MS);
    child.stdout.on('data', (d: Buffer) => {
      output += d.toString();
      if (output.split(MARK).length > 2) done(); // something the profile started may keep the pipe open
    });
    child.on('error', done);
    child.on('close', done);
  });
}
