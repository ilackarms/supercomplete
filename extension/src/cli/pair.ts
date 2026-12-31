/** The command `pair`. It prints one JSON object, and it never writes in a repository. */
import * as path from "node:path";
import { ask, findSession, problemOf, waitForEvents } from "../core/client";
import { homeFolder } from "../core/home";
import type { Raw } from "../core/json";
import { expandHome } from "../core/paths";
import { COMMANDS, helpFor } from "./help";
import { start } from "./start";

const MAX_INPUT = 2_000_000;

class Usage extends Error {}

interface Options {
  command: string | undefined;
  rest: string[];
  help: boolean;
  session?: string;
  code?: string;
  codeArgs: string[];
  timeoutMs?: number;
  keepQuestion: boolean;
}

export function parseArgs(args: readonly string[]): Options {
  const options: Options = { command: undefined, rest: [], help: false, codeArgs: [], keepQuestion: false };
  const queue = [...args];
  while (queue.length > 0) {
    const word = queue.shift()!;
    const [, name, joined] = /^(--[a-z-]+)(?:=([\s\S]*))?$/.exec(word) ?? [];
    const value = (): string => {
      const text = joined ?? queue.shift();
      if (text === undefined || text === "") throw new Usage(`${name} needs a value.`);
      return text;
    };
    if (word === "--keep-question") options.keepQuestion = true;
    else if (word === "--help" || word === "-h" || word === "help") options.help = true;
    else if (name === "--session") options.session = expandHome(value());
    else if (name === "--code") options.code = value();
    else if (name === "--code-arg") options.codeArgs.push(value());
    else if (name === "--timeout") {
      const seconds = Number(value());
      if (!(seconds > 0 && seconds <= 2_000_000)) throw new Usage("--timeout needs a number of seconds.");
      options.timeoutMs = seconds * 1000;
    } else if (word.startsWith("-")) throw new Usage(`There is no option ${word}.`);
    else if (options.command === undefined) options.command = word;
    else options.rest.push(word);
  }
  return options;
}

async function readInput(command: string): Promise<string> {
  if (process.stdin.isTTY) throw new Usage(`"pair ${command}" reads from standard input. See "pair ${command} --help".`);
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of process.stdin as AsyncIterable<Buffer>) {
    chunks.push(chunk);
    if ((size += chunk.length) > MAX_INPUT) throw new Error("The input is too large.");
  }
  const text = Buffer.concat(chunks).toString("utf8");
  if (text.trim() === "") throw new Usage(`Standard input is empty. See "pair ${command} --help".`);
  return text;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new Error(`The input is not JSON. ${(error as Error).message}`);
  }
}

/** Resolves after the text left this process, so that a reader has it. */
function print(output: object): Promise<void> {
  return new Promise((resolve, reject) => {
    process.stdout.once("error", reject);
    process.stdout.write(`${JSON.stringify(output, null, 1)}\n`, (error) => (error ? reject(error) : resolve()));
  });
}

async function run(options: Options): Promise<void> {
  const { command, rest, session } = options;
  const home = homeFolder();
  if (command === "start") {
    const folder = rest[0] ?? session;
    if (!folder || rest.length > 1) throw new Usage('Name one session folder: "pair start <folder>".');
    return print(await start({ home, folder: path.resolve(expandHome(folder)), code: options.code, codeArgs: options.codeArgs, timeoutMs: options.timeoutMs ?? 60_000 }));
  }
  if (rest.length > 0) throw new Usage(`"pair ${command}" has no argument "${rest[0]}". See "pair ${command} --help".`);
  if (options.keepQuestion && command !== "say") throw new Usage('Only "pair say" has the option --keep-question.');
  let input: Raw = {};
  if (command === "plan" || command === "go") input = { [command === "plan" ? "plan" : "places"]: parseJson(await readInput(command)) };
  else if (command === "say") input = { text: await readInput(command), keepQuestion: options.keepQuestion };
  const entry = await findSession(home, process.cwd(), session);
  if (command === "wait") {
    const { output, printed } = await waitForEvents(entry, options.timeoutMs);
    await print(output);
    return printed();
  }
  const answer = await ask(entry.socket, { ...input, command });
  const problem = problemOf(answer);
  if (problem) throw new Error(problem);
  await print(answer);
}

async function main(): Promise<number> {
  try {
    const options = parseArgs(process.argv.slice(2));
    const { command, help } = options;
    if (help || command === undefined) {
      process.stdout.write(`${helpFor(command)}\n`);
      return 0;
    }
    if (!COMMANDS.includes(command)) throw new Usage(`There is no command "${command}". The commands are: ${COMMANDS.join(", ")}.`);
    await run(options);
    return 0;
  } catch (error) {
    await print({ ok: false, problem: (error as Error).message }).catch(() => {});
    return error instanceof Usage ? 2 : 1;
  }
}

if (require.main === module) void main().then((code) => process.exit(code));
