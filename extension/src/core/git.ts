/** Asks Git which files changed. It turns off the diff programs and hooks that a repository can configure. */
import { execFile } from "node:child_process";

const MAX_OUTPUT = 4_000_000;

function git(root: string, args: string[]): Promise<{ ok: boolean; text: string }> {
  const safe = ["-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null", "-c", "core.quotepath=false", "-C", root];
  return new Promise((resolve) => {
    execFile(
      "git",
      [...safe, ...args],
      { maxBuffer: MAX_OUTPUT, timeout: 20_000, env: { ...process.env, GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0", LC_ALL: "C" } },
      (error, stdout) => resolve({ ok: !error, text: stdout }),
    );
  });
}

/** The files that differ from the last commit, with new files. Empty when this is not a Git repository. */
export async function changedFiles(root: string): Promise<string[]> {
  const lists = await Promise.all([
    git(root, ["diff", "--name-only", "--no-ext-diff", "--no-textconv", "--relative", "-z", "HEAD", "--", "."]),
    git(root, ["ls-files", "--others", "--exclude-standard", "-z"]),
  ]);
  return lists.flatMap((l) => (l.ok ? l.text.split("\0").filter(Boolean) : []));
}
