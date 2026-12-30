/** The skill `pair` for Claude Code. It tells the chat how to lead. The extension brings it, and copies it for the user. */
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { replaceFile } from "./home";

/** The skill names its project. So this shows that a file came from here, also after the user changed it. */
const MARK = "github.com/ilackarms/supercomplete";

export type SkillState =
  /** There is no skill with this name. */
  | "missing"
  /** It is the skill of this version. */
  | "same"
  /** The extension wrote it, and nobody changed it after that. */
  | "old"
  /** It came from here, but it is not what the extension wrote. */
  | "changed"
  /** It is another skill, or a link. */
  | "other";

export function skillFolder(env: NodeJS.ProcessEnv = process.env): string {
  return path.join(env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), ".claude"), "skills", "pair");
}

export function skillState(home: string, folder: string, text: string): SkillState {
  const file = path.join(folder, "SKILL.md");
  if (isLink(folder) || isLink(file)) return "other";
  const now = read(file);
  if (now === undefined) return fs.existsSync(folder) && fs.readdirSync(folder).length > 0 ? "other" : "missing";
  if (now === text) return "same";
  if (hashOf(now) === read(recordFile(home))) return "old";
  return now.includes(MARK) ? "changed" : "other";
}

export function installSkill(home: string, folder: string, text: string): void {
  fs.mkdirSync(folder, { recursive: true });
  replaceFile(path.join(folder, "SKILL.md"), text, 0o644);
  rememberSkill(home, text);
}

/** Remembers what the extension wrote. So an update can replace it without a question, but not a version that the user changed. */
export function rememberSkill(home: string, text: string): void {
  replaceFile(recordFile(home), hashOf(text), 0o600);
}

export const hashOf = (text: string): string => createHash("sha256").update(text).digest("hex");

const recordFile = (home: string): string => path.join(home, "skill");

function isLink(file: string): boolean {
  return fs.lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink() ?? false;
}

function read(file: string): string | undefined {
  try {
    return fs.readFileSync(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}
