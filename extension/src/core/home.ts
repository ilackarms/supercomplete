/** The folder `~/.supercomplete/`: one socket for each open session, and the `pair` command. */
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { asList, asText, parseObject } from "./json";
import { realPathOr } from "./paths";

/** The name of a socket can have this length on macOS. Linux allows a little more. */
const MAX_SOCKET_PATH = 103;

export function homeFolder(env: NodeJS.ProcessEnv = process.env): string {
  return env.SUPERCOMPLETE_HOME || path.join(os.homedir(), ".supercomplete");
}

/** Makes the folder, and makes sure that only this user can open it. */
export function prepareHome(home: string): void {
  fs.mkdirSync(home, { recursive: true, mode: 0o700 });
  const stat = fs.lstatSync(home);
  if (!stat.isDirectory()) throw new Error(`${home} is not a folder.`);
  if (process.getuid && stat.uid !== process.getuid()) throw new Error(`${home} belongs to another user.`);
  if ((stat.mode & 0o077) !== 0) fs.chmodSync(home, 0o700);
}

/** What `pair` knows about an open session without asking it. */
export interface Entry {
  folder: string;
  title: string;
  repos: string[];
  socket: string;
  /** The process of VS Code. When it is gone, no reload can bring the session back. */
  pid: number;
  ended: boolean;
}

export function entryFile(home: string, folder: string): string {
  const id = createHash("sha256").update(realPathOr(folder)).digest("hex").slice(0, 10);
  return path.join(home, `${id}.json`);
}

export function socketPath(home: string, folder: string): string {
  const socket = entryFile(home, folder).replace(/json$/, "sock");
  if (Buffer.byteLength(socket) > MAX_SOCKET_PATH) throw new Error(`The path ${socket} is too long for a socket. Set SUPERCOMPLETE_HOME to a shorter folder.`);
  return socket;
}

export function writeEntry(home: string, entry: Entry): void {
  replaceFile(entryFile(home, entry.folder), JSON.stringify(entry), 0o600);
}

export function readEntries(home: string): Entry[] {
  let names: string[];
  try {
    names = fs.readdirSync(home).filter((name) => /^[0-9a-f]{10}\.json$/.test(name));
  } catch {
    return [];
  }
  return names.sort().flatMap((name) => {
    const raw = parseObject(readFile(path.join(home, name)));
    if (!raw || !raw.folder || typeof raw.pid !== "number") return [];
    const repos = asList(raw.repos).map(asText);
    // The place of the socket comes from the name, so the file cannot send `pair` somewhere else.
    const socket = path.join(home, name.replace(/json$/, "sock"));
    return [{ folder: asText(raw.folder), title: asText(raw.title), repos, socket, pid: raw.pid, ended: raw.ended === true }];
  });
}

export function removeEntry(home: string, folder: string): void {
  const file = entryFile(home, folder);
  for (const name of [file, file.replace(/json$/, "sock")]) fs.rmSync(name, { force: true });
}

export function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

const quote = (text: string): string => `'${text.replace(/'/g, "'\\''")}'`;

/**
 * Writes `bin/pair` and a copy of its program. The copy keeps working when VS Code replaces the
 * folder of the extension. The command runs with the runtime of VS Code, so it needs no Node.js.
 */
export function installCommand(home: string, program: string, runtime: string, env: NodeJS.ProcessEnv = process.env): string {
  const bin = path.join(home, "bin");
  fs.mkdirSync(bin, { recursive: true, mode: 0o700 });
  const script = path.join(bin, "pair.js");
  // Another home or another VS Code is for tests and for the example. The command must find them again.
  const settings = ["SUPERCOMPLETE_HOME", "SUPERCOMPLETE_CODE"].filter((name) => env[name]).map((name) => `export ${name}=${quote(env[name]!)}\n`);
  const launcher = `#!/bin/sh
# The VS Code extension "Supercomplete" writes this file.
${settings.join("")}if [ -x ${quote(runtime)} ]; then
  ELECTRON_RUN_AS_NODE=1 exec ${quote(runtime)} ${quote(script)} "$@"
fi
if command -v node >/dev/null 2>&1; then
  exec node ${quote(script)} "$@"
fi
echo '{"ok":false,"problem":"The program that runs this command is gone. Open VS Code one time, and try again."}'
exit 1
`;
  replaceFile(script, fs.readFileSync(program, "utf8"), 0o600);
  replaceFile(path.join(bin, "pair"), launcher, 0o700);
  return path.join(bin, "pair");
}

/** Several windows can write the same file, so each change replaces the file as a whole. */
export function replaceFile(file: string, text: string, mode: number): void {
  if (readFile(file) === text) return;
  const next = `${file}.${process.pid}.next`;
  fs.writeFileSync(next, text, { mode });
  fs.renameSync(next, file);
}

function readFile(file: string): string {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return "";
  }
}
