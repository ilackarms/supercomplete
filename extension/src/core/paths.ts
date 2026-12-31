/** Paths from the agent. A file must stay inside its repository after all links are resolved. */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

export function expandHome(input: string): string {
  if (input === "~") return os.homedir();
  return /^~[/\\]/.test(input) ? path.join(os.homedir(), input.slice(2)) : input;
}

/** The absolute path of a repository. It can be absolute, start with "~/", or be relative to the session folder. */
export function repoRoot(sessionFolder: string, repoPath: string): string {
  return path.resolve(sessionFolder, expandHome(repoPath));
}

export type Inside = { ok: true; path: string } | { ok: false; message: string };

/**
 * Resolves `relative` in `root`. `path` keeps the given names, so the editor shows the
 * path that the person knows. The check uses the real location of each part.
 */
export function resolveInside(root: string, relative: string): Inside {
  if (relative === "" || relative.includes("\0")) return { ok: false, message: "This is not a file path." };
  if (path.isAbsolute(relative) || path.win32.isAbsolute(relative) || /^[A-Za-z]:/.test(relative)) {
    return { ok: false, message: "Use a path relative to the repository." };
  }
  const parts = relative.split(/[/\\]/);
  if (parts.includes("..")) return { ok: false, message: 'Do not use ".." in a file path.' };
  if (parts.every((p) => p === "" || p === ".")) return { ok: false, message: "This is not a file path." };
  const target = path.resolve(root, relative);
  let realRoot: string;
  let realTarget: string;
  try {
    realRoot = fs.realpathSync(root);
    realTarget = realLocation(target);
  } catch {
    return { ok: false, message: "The path goes through a link that cannot be resolved." };
  }
  if (!contains(realRoot, realTarget)) return { ok: false, message: "This path leaves the repository." };
  return { ok: true, path: target };
}

/** True when `child` is `parent` or is below it. Both must be absolute and resolved. */
export function contains(parent: string, child: string): boolean {
  const relative = path.relative(parent, child);
  return relative === "" || (relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}

/** The real path of a file that may not exist yet. A link to a missing target is an error. */
function realLocation(target: string): string {
  const missing: string[] = [];
  let current = target;
  for (;;) {
    let exists = true;
    try {
      fs.lstatSync(current);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "ENOENT" && code !== "ENOTDIR") throw error;
      exists = false;
    }
    if (exists) return path.join(fs.realpathSync(current), ...missing);
    const parent = path.dirname(current);
    if (parent === current) throw new Error("No part of the path exists.");
    missing.unshift(path.basename(current));
    current = parent;
  }
}

/** The real path, also of a file that does not exist yet: it must stay the same when somebody saves the file. */
export function realPathOr(input: string): string {
  try {
    return realLocation(path.resolve(input));
  } catch {
    return path.resolve(input);
  }
}

export function isDirectory(input: string): boolean {
  try {
    return fs.statSync(input).isDirectory();
  } catch {
    return false;
  }
}

export function isFile(input: string): boolean {
  try {
    return fs.statSync(input).isFile();
  } catch {
    return false;
  }
}
