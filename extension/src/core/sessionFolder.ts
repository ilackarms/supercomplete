/** The files in a session folder. The extension writes here and nowhere else. */
import * as fs from "node:fs";
import * as path from "node:path";
import { asList, asObject, asText, oneLine, parseObject } from "./json";
import { EVENT_TYPES, type EventType, type PairEvent } from "./link";
import { replaceFile } from "./home";
import { isDirectory, repoRoot } from "./paths";
import { parsePlaces, parsePlan, type Checked, type Place, type Plan } from "./plan";
import { parseKept, type Kept } from "./spot";
import { lowAfter } from "./wake";

export const SESSION_FILE = "session.json";
const STATE_FILE = "state.json";
const TALK_FILE = "talk.jsonl";
const MAX_BYTES = 20_000_000;

export interface Repo {
  id: string;
  /** The absolute path. */
  root: string;
}

export interface SessionInfo {
  folder: string;
  title: string;
  /** The repositories that exist. */
  repos: Repo[];
  missing: Repo[];
}

export type SessionResult = { info: SessionInfo } | { problem: string };

export function readSession(folder: string): SessionResult {
  const file = path.join(folder, SESSION_FILE);
  if (!fs.existsSync(file)) return { problem: `There is no ${SESSION_FILE} in ${folder}.` };
  const raw = parseObject(readText(file, MAX_BYTES) ?? "");
  const problem = (message: string): SessionResult => ({ problem: `${file}: ${message}` });
  if (!raw) return problem("This is not a JSON object.");
  if (raw.version !== 1) return problem('"version" must be 1.');
  const title = oneLine(asText(raw.title));
  if (!title) return problem('"title" is missing.');
  const repos: Repo[] = [];
  for (const entry of asList(raw.repos).map(asObject)) {
    const id = asText(entry?.id);
    const where = asText(entry?.path);
    if (!/^[\w.-]+$/.test(id) || !where) return problem('Each entry of "repos" needs an "id" (letters, digits, ".", "-", "_") and a "path".');
    if (repos.some((r) => r.id === id)) return problem(`Two repositories have the id "${id}".`);
    repos.push({ id, root: repoRoot(folder, where) });
  }
  if (repos.length === 0) return problem('"repos" has no repository.');
  return { info: { folder, title, repos: repos.filter((r) => isDirectory(r.root)), missing: repos.filter((r) => !isDirectory(r.root)) } };
}

export interface SessionEntry {
  folder: string;
  title: string;
}

/** The sessions in the sessions folder, by name. */
export function listSessions(parent: string): SessionEntry[] {
  if (!isDirectory(parent)) return [];
  return fs
    .readdirSync(parent)
    .sort()
    .map((name) => path.join(parent, name))
    .flatMap((folder) => {
      const found = readSession(folder);
      return "info" in found ? [{ folder, title: found.info.title }] : [];
    });
}

export function workspaceFileOf(folder: string): string {
  return path.join(folder, `${path.basename(folder)}.code-workspace`);
}

/** These count for this workspace only. */
const SETTINGS = {
  // The editor glides to a place only with this.
  "editor.smoothScrolling": true,
  // An agent often opens the window behind another program. If Chat of VS Code opens there, it keeps the
  // keyboard in secret (seen in VS Code 1.149), and what the student types in a file goes to Chat.
  "workbench.secondarySideBar.defaultVisibility": "hidden",
  // While a grey suggestion shows, the list of words does not open by itself. If it did, Tab would take a word from it.
  "editor.inlineSuggest.suppressSuggestions": true,
};

/** Writes the workspace file with every repository that exists. It keeps what a person added to the file. */
export function writeWorkspaceFile({ folder, repos }: SessionInfo): string {
  const file = workspaceFileOf(folder);
  const text = readText(file, MAX_BYTES);
  const existing = text === undefined ? {} : parseObject(text);
  // Comments are legal in this file. If JSON.parse cannot read it, a person wrote it. Keep it.
  if (!existing) return file;
  const own = asList(existing.folders).map(asObject);
  const has = (root: string): boolean => own.some((f) => typeof f?.path === "string" && path.resolve(folder, f.path) === root);
  const more = repos.filter((r) => !has(r.root)).map((r) => ({ name: r.id, path: r.root }));
  const settings = { ...SETTINGS, ...asObject(existing.settings) };
  replaceFile(file, `${JSON.stringify({ ...existing, folders: [...own, ...more], settings }, null, 2)}\n`, 0o644);
  return file;
}

// ---- The state and the talk ----

/** Everything that must survive a reload of the window. */
export interface State {
  /** The student clicked "Start". */
  started: boolean;
  /** The agent ran `pair end`. */
  ended: boolean;
  plan?: Plan;
  current?: Place;
  /** Where the student is at the current place, for a reload. */
  kept?: Kept;
  /**
   * The question of the current place. "waits": the student wrote something, and the agent did not reply yet. The code shows
   * with "message", after the reply, and with "shown", when the student wanted to see it without an answer.
   */
  answered?: "waits" | "message" | "shown";
  /** The agent knows that the code of the current place is complete. */
  finished: boolean;
  /** The places after the current one. */
  next: Place[];
  /** The student wants to go on, and there is no next place yet. */
  wantsNext: boolean;
  /** The ids of places whose code can be wrong now, because the student wrote something before them in another way. */
  adapted: string[];
  /** Events that no `pair wait` has printed. */
  events: PairEvent[];
  lastEvent: number;
  /** See `wake.ts`. */
  low: number;
}

export function readState(folder: string, repos: readonly string[]): State {
  const raw = parseObject(readText(path.join(folder, STATE_FILE), MAX_BYTES) ?? "") ?? {};
  const good = <T>(checked: Checked<T>): T | undefined => ("value" in checked ? checked.value : undefined);
  const plan = asObject(raw.plan);
  const next = asList(raw.next);
  const events = asList(raw.events).map(asObject).filter((e) => typeof e?.number === "number" && EVENT_TYPES.includes(e.type as EventType)) as unknown as PairEvent[];
  const places = next.length > 0 ? (good(parsePlaces(next, repos)) ?? []) : [];
  return {
    started: raw.started === true,
    ended: raw.ended === true,
    plan: plan && good(parsePlan(plan, repos)),
    current: raw.current ? good(parsePlaces(raw.current, repos))?.[0] : undefined,
    ...(parseKept(raw.kept) && { kept: parseKept(raw.kept) }),
    answered: raw.answered === "waits" || raw.answered === "message" || raw.answered === "shown" ? raw.answered : undefined,
    finished: raw.finished === true,
    next: places,
    wantsNext: raw.wantsNext === true,
    adapted: asList(raw.adapted).map(asText),
    events,
    lastEvent: typeof raw.lastEvent === "number" ? raw.lastEvent : 0,
    // An older version did not write this. Its events told nobody yet that few places wait.
    low: typeof raw.low === "number" ? raw.low : lowAfter(events[events.length - 1]?.number ?? 0, { next: places, wantsNext: false, low: 0 }),
  };
}

export function writeState(folder: string, state: State): void {
  replaceFile(path.join(folder, STATE_FILE), `${JSON.stringify(state)}\n`, 0o600);
}

/** One line of `talk.jsonl`: what the student and the agent said, and the places in between. */
export type TalkEntry = { time: string } & ({ type: "student" | "agent"; text: string } | { type: "place"; place: Place });

export function appendTalk(folder: string, entry: TalkEntry): void {
  // The file must be in this folder. A link could point to any file of the person.
  const flags = fs.constants.O_APPEND | fs.constants.O_CREAT | fs.constants.O_WRONLY | (fs.constants.O_NOFOLLOW ?? 0);
  const handle = fs.openSync(path.join(folder, TALK_FILE), flags, 0o600);
  try {
    fs.writeSync(handle, `${JSON.stringify(entry)}\n`);
  } finally {
    fs.closeSync(handle);
  }
}

export function readTalk(folder: string, repos: readonly string[]): TalkEntry[] {
  // A line that is not complete does not hide the other lines.
  return (readText(path.join(folder, TALK_FILE), 50_000_000) ?? "").split("\n").flatMap((line): TalkEntry[] => {
    const raw = parseObject(line);
    const time = asText(raw?.time);
    if (!raw || !time) return [];
    if ((raw.type === "student" || raw.type === "agent") && asText(raw.text)) return [{ time, type: raw.type, text: asText(raw.text) }];
    const checked = raw.type === "place" ? parsePlaces(raw.place, repos) : undefined;
    return checked && "value" in checked ? [{ time, type: "place", place: checked.value[0]! }] : [];
  });
}

/** The text of a file, or undefined when it is not there or too large. */
function readText(file: string, max: number): string | undefined {
  try {
    if (fs.statSync(file).size > max) return undefined;
    return fs.readFileSync(file, "utf8");
  } catch {
    return undefined;
  }
}
