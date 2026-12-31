/** The files that the agent can name, and the text that tells it what the student sees. */
import * as path from "node:path";
import { formatChanges, looksSecret, type ChangedFile } from "./changes";
import { oneLine } from "./json";
import { contains, realPathOr, resolveInside } from "./paths";
import type { Repo } from "./sessionFolder";

/** A file in a repository of the session. */
export interface RepoFile {
  repo: Repo;
  /** Relative to the repository. */
  path: string;
  /** The absolute path. */
  full: string;
}

/** Finds a file in a repository. It must stay inside after all links are resolved. */
export function fileIn(repo: Repo, relative: string): RepoFile | { problem: string } {
  const inside = resolveInside(repo.root, relative);
  return inside.ok ? { repo, path: path.normalize(relative), full: inside.path } : { problem: inside.message };
}

/** The file of an absolute path, or undefined when it is not in a repository of the session. */
export function fileAt(repos: readonly Repo[], full: string): RepoFile | undefined {
  // The longest path wins, because one repository can be inside another.
  const [repo] = repos
    .filter((r) => contains(r.root, full) || contains(realPathOr(r.root), full))
    .sort((a, b) => b.root.length - a.root.length);
  if (!repo) return undefined;
  const found = fileIn(repo, path.relative(contains(repo.root, full) ? repo.root : realPathOr(repo.root), full));
  return "full" in found ? found : undefined;
}

export function nameOf(file: RepoFile): string {
  return `${file.repo.id}/${file.path}`;
}

export interface Problem {
  line: number;
  severity: string;
  message: string;
}

export interface Screen {
  /** The file in front, as "<repository>/<path>". */
  file?: string;
  exists: boolean;
  /** Lines and columns count from 1. */
  line: number;
  column: number;
  selection?: { from: number; to: number; text: string };
  visible: { from: number; lines: string[] }[];
  problems: Problem[];
  otherFiles: string[];
  unsaved: string[];
}

const MAX_LINE = 300;
const MAX_SELECTION = 2_000;

/** The output of `pair look`. Text from files is under "visible", "selection" and "changes", and it is data. */
export function describeScreen(screen: Screen, changes: readonly ChangedFile[], sinceCommit: readonly string[]): Record<string, unknown> {
  const isSecret = screen.file !== undefined && looksSecret(screen.file);
  const { problems, selection } = screen;
  return {
    ...(screen.file
      ? {
          file: screen.file,
          line: screen.line,
          column: screen.column,
          ...(!screen.exists && { note: "This file is not on disk yet." }),
          ...(isSecret && { note: "The content is not here, because this file can hold secrets." }),
          ...(selection && { selection: { from: selection.from, to: selection.to, ...(!isSecret && { text: selection.text.slice(0, MAX_SELECTION) }) } }),
          ...(!isSecret && { visible: screen.visible.map(({ from, lines }) => numbered(lines, from)).join("\n...\n") }),
          // A message can repeat a part of the line.
          problems: problems.slice(0, 10).map(({ message, ...p }) => (isSecret ? p : { ...p, message: oneLine(message).slice(0, 200) })),
          ...(problems.length > 10 && { moreProblems: problems.length - 10 }),
        }
      : { file: null, note: "The student has no file of the session in front." }),
    ...(screen.otherFiles.length > 0 && { alsoVisible: screen.otherFiles }),
    // The agent reads files from the disk, so it must know when the editor has newer text.
    ...(screen.unsaved.length > 0 && { notSaved: screen.unsaved }),
    changes: changes.length > 0 ? formatChanges(changes, screen.file ?? "") : "",
    differentFromLastCommit: sinceCommit.slice(0, 40),
  };
}

function numbered(lines: readonly string[], from: number): string {
  const width = String(from + lines.length - 1).length;
  return lines.map((text, i) => `${String(from + i).padStart(width)}  ${text.length > MAX_LINE ? `${text.slice(0, MAX_LINE)} [line cut]` : text}`).join("\n");
}
