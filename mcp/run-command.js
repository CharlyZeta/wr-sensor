/**
 * Runs a verification command with a time limit (FIX-0015).
 *
 * The MCP server needs a synchronous answer, and a synchronous timeout only kills the shell,
 * leaving its children alive. So this file is also its own helper process: it waits
 * asynchronously and, when the limit is reached, ends the whole process tree.
 */
const { spawn, spawnSync } = require('node:child_process');
const path = require('node:path');

const DEFAULT_TIMEOUT_MS = 5 * 60 * 1000;
const MAX_TIMEOUT_MS = 2 ** 31 - 1; // a longer setTimeout would fire immediately
const WINDOWS = process.platform === 'win32';

function timeoutFrom(value) {
  const limit = Number(value);
  return Number.isFinite(limit) && limit >= 1 ? Math.min(Math.floor(limit), MAX_TIMEOUT_MS) : DEFAULT_TIMEOUT_MS;
}

function runCommand(command, { cwd, env, timeoutMs }) {
  const result = spawnSync(process.execPath, [__filename, String(timeoutMs), command], {
    cwd,
    env,
    encoding: 'utf8',
    windowsHide: true,
    maxBuffer: 64 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe', 'pipe']
  });
  return {
    status: result.status,
    stdout: result.stdout,
    stderr: result.error ? `${result.stderr || ''}\n${result.error.message}` : result.stderr,
    timedOut: String((result.output && result.output[3]) || '').includes('timeout')
  };
}

function killTree(child) {
  if (WINDOWS) {
    const taskkill = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe');
    spawnSync(taskkill, ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true, timeout: 5000 });
  } else {
    try {
      process.kill(-child.pid, 'SIGKILL'); // the command leads its own process group
    } catch (error) {
      // Already gone.
    }
  }
  child.kill('SIGKILL');
}

if (require.main === module) {
  const [, , limit, command] = process.argv;
  const child = spawn(command, { shell: true, stdio: ['ignore', 'inherit', 'inherit'], detached: !WINDOWS, windowsHide: true });
  const timer = setTimeout(() => {
    require('node:fs').writeSync(3, 'timeout');
    killTree(child);
    process.exit(1);
  }, Number(limit));
  child.on('error', error => {
    console.error(error.message);
    process.exit(1);
  });
  child.on('exit', code => {
    clearTimeout(timer);
    process.exitCode = code === null ? 1 : code;
  });
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.on(signal, () => {
      killTree(child);
      process.exit(1);
    });
  }
}

module.exports = { runCommand, timeoutFrom, DEFAULT_TIMEOUT_MS };
