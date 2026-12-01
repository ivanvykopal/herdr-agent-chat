import { exec, home } from "herdr";

export const INITIAL_TAIL_LINES = 80;
export const EARLIER_BATCH_LINES = 120;

/** Where a POSIX `sh` may live when it is not on PATH: Git for Windows. */
const GIT_SH = [
  "C:/Program Files/Git/bin/sh.exe",
  "C:/Program Files (x86)/Git/bin/sh.exe",
];

let localShell;

/** The `sh` this computer can run, probed once; null when there is none. */
async function findLocalShell() {
  if (localShell !== undefined) return localShell;
  for (const candidate of ["sh", ...GIT_SH, `${home()}/AppData/Local/Programs/Git/bin/sh.exe`]) {
    try {
      if ((await exec(candidate, ["-c", "echo ok"])).code === 0) return (localShell = candidate);
    } catch (_e) {
      // Not installed there: try the next place.
    }
  }
  return (localShell = null);
}

/**
 * Runs a `sh` script with positional arguments, here or on `machine`.
 * Windows has no `sh`, `tail` or `sed` on PATH for a mod, so the shell is
 * found once (Git for Windows ships one) and the tools run inside it.
 * @param {string} script
 * @param {string[]} args `$1`, `$2`, ...
 * @param {string|null} [machine]
 * @returns {Promise<{code: number, stdout: string, stderr: string}|null>} null when this computer has no `sh`
 */
export async function runSh(script, args, machine = null) {
  if (machine) return exec("sh", ["-lc", script, "_", ...args], { on: machine });
  const shell = await findLocalShell();
  // Not a login shell (`-l`): a profile can take seconds to read, Git for Windows' does.
  return shell ? exec(shell, ["-c", script, "_", ...args]) : null;
}

/**
 * Everything from 1-based line `fromLine` to the end of a file.
 * @returns {Promise<{code: number, stdout: string, stderr: string}|null>} null when this computer has no `sh`
 */
export function tailFrom(path, fromLine, machine = null) {
  return runSh('tail -n "+$1" "$2"', [String(fromLine), path], machine);
}

/**
 * Reads the total line count and last `tailLines` complete lines of a JSONL file
 * in a single process, both locally and over SSH.
 */
export async function readJsonlTail(path, tailLines = INITIAL_TAIL_LINES, machine = null) {
  const res = await runSh('n=$(wc -l < "$1" 2>/dev/null || echo 0); printf "%s\\n" "$n"; tail -n "$2" "$1" 2>/dev/null', [path, String(tailLines)], machine);
  if (!res || res.code !== 0) return null;
  const firstNl = res.stdout.indexOf("\n");
  if (firstNl < 0) return { totalLines: 0, startLine: 1, hasEarlier: false, lines: [] };
  const totalLines = Math.max(0, Number.parseInt(res.stdout.slice(0, firstNl).trim(), 10) || 0);
  const rest = res.stdout.slice(firstNl + 1);
  const end = rest.lastIndexOf("\n");
  const complete = end >= 0 ? rest.slice(0, end) : "";
  const lines = complete ? complete.split("\n") : [];
  const startLine = Math.max(1, totalLines - lines.length + 1);
  return {
    totalLines,
    startLine,
    hasEarlier: startLine > 1,
    lines,
  };
}

/**
 * Reads an inclusive 1-based line range `[fromLine, toLine]` from a JSONL file.
 */
export async function readJsonlRange(path, fromLine, toLine, machine = null) {
  if (toLine < fromLine || fromLine < 1) return [];
  const res = await runSh('sed -n "$1,$2p" "$3"', [String(fromLine), String(toLine), path], machine);
  if (!res || res.code !== 0 || !res.stdout) return [];
  const end = res.stdout.lastIndexOf("\n");
  const complete = end >= 0 ? res.stdout.slice(0, end) : "";
  return complete ? complete.split("\n") : [];
}
