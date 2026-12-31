/** `pair start`: opens the workspace of a session folder, and waits for the extension. */
import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { ask, problemOf } from "../core/client";
import { readEntries } from "../core/home";
import type { Raw } from "../core/json";
import { isAlive } from "../core/link";
import { expandHome, realPathOr } from "../core/paths";
import { foldersOf, profileOf, profileProblem, type ProfileState } from "../core/profile";
import { readSession, writeWorkspaceFile } from "../core/sessionFolder";

export interface StartOptions {
  home: string;
  folder: string;
  /** Another command than the usual one, and its arguments. */
  code?: string;
  codeArgs: string[];
  timeoutMs: number;
}

/** VS Code notes the profile of a new window in this time. An older note can be there before. */
const PROFILE_MS = 8_000;

const PLACES = [
  "/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code",
  path.join(os.homedir(), "Applications/Visual Studio Code.app/Contents/Resources/app/bin/code"),
  "/usr/local/bin/code",
  "/opt/homebrew/bin/code",
  "/usr/bin/code",
  "/usr/share/code/bin/code",
  "/snap/bin/code",
];

export function findCode(given: string | undefined, env: NodeJS.ProcessEnv): string {
  if (given) {
    const file = path.resolve(expandHome(given));
    if (!isProgram(file)) throw new Error(`There is no program at ${file}.`);
    return file;
  }
  const onPath = (env.PATH ?? "").split(path.delimiter).filter((p) => path.isAbsolute(p)).map((p) => path.join(p, "code"));
  const found = [...onPath, ...PLACES].find(isProgram);
  if (!found) throw new Error("VS Code is not in the usual places. Give its command with --code <path>.");
  return found;
}

function isProgram(file: string): boolean {
  try {
    fs.accessSync(file, fs.constants.X_OK);
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}

/** VS Code gets the environment of the first command that opens it. The marks of a chat must not reach its terminals. */
export function cleanEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const drop = /^(CLAUDECODE|CLAUDE_CODE_(ENTRYPOINT|SESSION_ID|CHILD_SESSION|SSE_PORT)|ELECTRON_RUN_AS_NODE|VSCODE_IPC_HOOK_CLI|NODE_OPTIONS)$/;
  return Object.fromEntries(Object.entries(env).filter(([name]) => !drop.test(name)));
}

export async function start({ home, folder, code, codeArgs, timeoutMs }: StartOptions): Promise<Raw> {
  const found = readSession(folder);
  if ("problem" in found) throw new Error(found.problem);
  const { info } = found;
  if (info.repos.length === 0) throw new Error(`No repository of this session is on this computer: ${info.missing.map((r) => `${r.id} (${r.root})`).join(", ")}.`);
  // If the window is open, this brings it to the front.
  const workspaceFile = writeWorkspaceFile(info);
  await run(findCode(code ?? process.env.SUPERCOMPLETE_CODE, process.env), [...codeArgs, workspaceFile]);

  const begin = Date.now();
  let profile: ProfileState | undefined;
  while (Date.now() < begin + timeoutMs) {
    const entry = readEntries(home).find((e) => realPathOr(e.folder) === realPathOr(folder));
    if (entry && (await isAlive(entry.socket))) {
      const answer = await ask(entry.socket, { command: "start" });
      const problem = problemOf(answer);
      if (problem) throw new Error(problem);
      return answer;
    }
    if (Date.now() > begin + PROFILE_MS) {
      profile = profileOf(workspaceFile, foldersOf(home));
      if (profile?.isInstalled === false) throw new Error(profileProblem(profile, folder));
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(
    `VS Code opened, but the extension "Supercomplete" did not answer in ${timeoutMs / 1000} seconds. Usually the user must trust the folder first: click "Choose Trust..." in the window, or "Restricted Mode" at the bottom left, and then "Trust". Check that the extension is installed${profile ? ` in the profile "${profile.name}" of that window` : ""}. Then run "pair start" again.`,
  );
}

function run(program: string, args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(program, args, { env: cleanEnv(process.env), stdio: ["ignore", "ignore", "pipe"], detached: true });
    let errors = "";
    child.stderr.on("data", (chunk: Buffer) => (errors = (errors + chunk.toString("utf8")).slice(-1000)));
    child.on("error", (error) => reject(new Error(`VS Code did not start. ${error.message}`)));
    // Some versions of the command stay until the window closes. The extension tells when the window is ready.
    const goOn = setTimeout(() => finish(), 5_000);
    const finish = (): void => {
      clearTimeout(goOn);
      child.stderr.destroy();
      child.unref();
      resolve();
    };
    child.on("exit", (status) => (status ? reject(new Error(`VS Code did not start. ${errors.trim() || `Exit code ${status}.`}`)) : finish()));
  });
}
