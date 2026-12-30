import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after } from "node:test";

/** A temporary folder that goes away after the tests of the file. */
export function tempFolder(): string {
  const folder = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "sc-")));
  after(() => fs.rmSync(folder, { recursive: true, force: true }));
  return folder;
}

export function write(file: string, text: string): string {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  return file;
}

export function git(folder: string, ...args: string[]): string {
  const who = ["-c", "user.name=Test", "-c", "user.email=test@localhost", "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null"];
  return execFileSync("git", [...who, "-C", folder, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

/** A repository with one commit. It returns the id of the commit. */
export function newRepository(folder: string, files: Record<string, string>): string {
  fs.mkdirSync(folder, { recursive: true });
  git(folder, "init", "-q", "-b", "main");
  for (const [name, text] of Object.entries(files)) write(path.join(folder, name), text);
  git(folder, "add", "-A");
  git(folder, "commit", "-q", "-m", "first");
  return git(folder, "rev-parse", "HEAD");
}
