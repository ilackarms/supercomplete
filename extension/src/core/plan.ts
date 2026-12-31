/** What the agent sends: the plan and the next places. The limits keep both small. */
import { asList, asObject, asText, oneLine, type Raw } from "./json";

export type PartState = "later" | "now" | "done";

export interface Part {
  id: string;
  title: string;
  repo: string;
  state: PartState;
  to: string[];
  details: string[];
}

export interface Plan {
  goal: string;
  parts: Part[];
  agreed: string[];
  open: string[];
}

export type Where = "before" | "after" | "replace" | "delete";

export interface Place {
  id: string;
  title: string;
  why: string;
  repo: string;
  /** Relative to the repository. */
  file: string;
  /** Not there for a new file. Lines count from 1. */
  at?: { text: string; line: number };
  where: Where;
  /** For "replace" and "delete": how many lines, with the line of `at`. */
  lines: number;
  todo: string;
  ask: string;
  code: string;
  /** The code goes on after what the user wrote at this place. */
  continues?: boolean;
}

export const LIMITS = { goal: 200, parts: 6, title: 60, details: 5, detail: 90, points: 8, point: 140, places: 5, why: 400, todo: 200, ask: 300, code: 8000, lines: 300 };

export type Checked<T> = { value: T } | { problems: string[] };

/** Collects every problem, so that the agent can correct all of them in one go. */
class Checker {
  readonly problems: string[] = [];

  text(value: unknown, max: number, name: string, needed = false): string {
    const line = oneLine(asText(value));
    if (needed && !line) this.problems.push(`${name} is missing.`);
    if (value !== undefined && typeof value !== "string") this.problems.push(`${name} must be a text.`);
    if (line.length > max) this.problems.push(`${name} has ${line.length} characters. The limit is ${max}.`);
    return line;
  }

  list(value: unknown, max: number, name: string): unknown[] {
    if (value !== undefined && !Array.isArray(value)) this.problems.push(`${name} must be a list.`);
    const all = asList(value);
    if (all.length > max) this.problems.push(`${name} has ${all.length} entries. The limit is ${max}.`);
    return all;
  }

  texts(value: unknown, max: number, length: number, name: string): string[] {
    return this.list(value, max, name).map((v, i) => this.text(v, length, `${name}[${i}]`)).filter(Boolean);
  }

  id(value: unknown, name: string): string {
    const id = asText(value);
    if (!/^[\w.-]{1,60}$/.test(id)) this.problems.push(`${name} must be a short name with letters, digits, ".", "-" or "_".`);
    return id;
  }

  result<T>(value: T): Checked<T> {
    return this.problems.length > 0 ? { problems: this.problems } : { value };
  }
}

export function parsePlan(raw: Raw, repos: readonly string[]): Checked<Plan> {
  const check = new Checker();
  const parts = check.list(raw.parts, LIMITS.parts, "parts").map((entry, i): Part => {
    const part = asObject(entry) ?? {};
    const at = `parts[${i}]`;
    const state = part.state ?? "later";
    if (state !== "later" && state !== "now" && state !== "done") check.problems.push(`${at}.state must be "later", "now" or "done".`);
    const details = check.texts(part.details, LIMITS.details, LIMITS.detail, `${at}.details`);
    if (details.length > 0 && state !== "now") check.problems.push(`${at}.details is only for the part that is "now".`);
    const repo = check.text(part.repo, 60, `${at}.repo`);
    if (repo && !repos.includes(repo)) check.problems.push(`${at}.repo is "${repo}". The repositories are: ${repos.join(", ")}.`);
    return {
      id: check.id(part.id, `${at}.id`),
      title: check.text(part.title, LIMITS.title, `${at}.title`, true),
      repo,
      state: state as PartState,
      to: check.texts(part.to, LIMITS.parts, 60, `${at}.to`),
      details,
    };
  });
  if (parts.length < 2) check.problems.push("parts needs 2 to 6 entries.");
  const ids = new Set(parts.map((p) => p.id));
  if (ids.size < parts.length) check.problems.push("Two parts have the same id.");
  if (parts.filter((p) => p.state === "now").length > 1) check.problems.push('At most one part is "now".');
  parts.forEach((part, i) => {
    for (const id of part.to) if (!ids.has(id)) check.problems.push(`parts[${i}].to names "${id}", which is not a part.`);
  });
  return check.result({
    goal: check.text(raw.goal, LIMITS.goal, "goal", true),
    parts: parts.map((p) => ({ ...p, to: p.to.filter((id) => id !== p.id) })),
    agreed: check.texts(raw.agreed, LIMITS.points, LIMITS.point, "agreed"),
    open: check.texts(raw.open, LIMITS.points, LIMITS.point, "open"),
  });
}

/** Reads 1 to 5 places. The agent can send a list, or one place alone. */
export function parsePlaces(raw: unknown, repos: readonly string[]): Checked<Place[]> {
  const check = new Checker();
  const entries = Array.isArray(raw) ? raw : [raw];
  if (entries.length < 1 || entries.length > LIMITS.places) check.problems.push(`Send 1 to ${LIMITS.places} places. These are ${entries.length}.`);
  const places = entries.slice(0, LIMITS.places).map((entry, i): Place => {
    const at = entries.length > 1 ? `[${i}].` : "";
    const place = asObject(entry);
    if (!place) check.problems.push(`${at || "The place "}must be an object.`);
    const { repo, file, where = "after", lines = 1, at: anchor, continues } = place ?? {};
    if (!repos.includes(asText(repo))) check.problems.push(`${at}repo is ${JSON.stringify(repo)}. The repositories are: ${repos.join(", ")}.`);
    if (where !== "before" && where !== "after" && where !== "replace" && where !== "delete") check.problems.push(`${at}where must be "before", "after", "replace" or "delete".`);
    if (!Number.isInteger(lines) || (lines as number) < 1 || (lines as number) > LIMITS.lines) {
      check.problems.push(`${at}lines is the number of lines to replace or delete, from 1 to ${LIMITS.lines}.`);
    }
    const spot = asObject(anchor);
    if (anchor !== undefined && (!asText(spot?.text).trim() || !Number.isInteger(spot?.line) || (spot!.line as number) < 1)) {
      check.problems.push(`${at}at needs "text", which is one line of the file, and "line", which counts from 1.`);
    }
    if (asText(spot?.text).trim().includes("\n")) check.problems.push(`${at}at.text must be one line of the file.`);
    const code = asText(place?.code);
    if (where === "delete") {
      if (anchor === undefined) check.problems.push(`${at}where is "delete", so "at" must name the first line that goes away.`);
      if (code.trim() || asText(place?.todo).trim()) check.problems.push(`${at}where is "delete", so there can be no code and no todo. To put other lines there, use "replace".`);
    }
    if (continues !== undefined && typeof continues !== "boolean") check.problems.push(`${at}continues must be true or false.`);
    if (code.length > LIMITS.code) check.problems.push(`${at}code has ${code.length} characters. The limit is ${LIMITS.code}. Make the place smaller.`);
    return {
      id: check.id(place?.id, `${at}id`),
      title: check.text(place?.title, LIMITS.title + 20, `${at}title`, true),
      why: check.text(place?.why, LIMITS.why, `${at}why`, true),
      repo: asText(repo),
      file: check.text(file, 500, `${at}file`, true),
      ...(spot && { at: { text: asText(spot.text).trim(), line: Number(spot.line) } }),
      where: where as Where,
      lines: Number(lines),
      todo: check.text(place?.todo, LIMITS.todo, `${at}todo`),
      ask: check.text(place?.ask, LIMITS.ask, `${at}ask`),
      code,
      ...(continues === true && { continues }),
    };
  });
  if (new Set(places.map((p) => p.id)).size < places.length) check.problems.push("Two places have the same id.");
  return check.result(places);
}

// ---- The picture ----

/** Where each part goes. A part is 2 units wide and 2 units high, so that a row can sit in the middle of another. */
export interface Layout {
  columns: number;
  cells: { column: number; row: number }[];
}

/**
 * Places the parts for a page that has room for `columns` boxes in a row. A chain runs left to right,
 * and the next row runs back. Other shapes go in ranks: a part comes after every part that leads to it.
 */
export function layoutOf(parts: readonly Pick<Part, "id" | "to">[], columns: number): Layout {
  const ranks = groupByRank(parts);
  const hasLinks = parts.some((p) => p.to.length > 0);
  const widest = Math.max(...ranks.map((r) => r.length));
  const cells: Layout["cells"] = [];
  const put = (index: number, column: number, row: number): void => void (cells[index] = { column, row });
  if (widest === 1 || !hasLinks) {
    const order = ranks.flat();
    const width = Math.min(columns, order.length);
    order.forEach((part, i) => {
      const row = Math.floor(i / width);
      const step = i % width;
      put(part, 2 * (row % 2 === 1 && hasLinks ? width - 1 - step : step), 2 * row);
    });
    return { columns: width, cells };
  }
  if (ranks.length <= columns) {
    ranks.forEach((rank, column) => rank.forEach((part, i) => put(part, 2 * column, widest - rank.length + 2 * i)));
    return { columns: ranks.length, cells };
  }
  const width = Math.min(columns, widest);
  let row = 0;
  for (const rank of ranks) {
    for (let i = 0; i < rank.length; i += width, row += 2) {
      const line = rank.slice(i, i + width);
      line.forEach((part, j) => put(part, width - line.length + 2 * j, row));
    }
  }
  return { columns: width, cells };
}

/** Indexes of parts. The rank is the length of the longest way to the part. A link that closes a circle does not count. */
function groupByRank(parts: readonly Pick<Part, "id" | "to">[]): number[][] {
  const before = parts.map((p) => parts.flatMap((other, i) => (other.to.includes(p.id) ? [i] : [])));
  const rank: number[] = [];
  const visit = (i: number, path: readonly number[]): number => {
    if (rank[i] !== undefined) return rank[i];
    const from = before[i]!.filter((b) => b !== i && !path.includes(b)).map((b) => visit(b, [...path, i]) + 1);
    return (rank[i] = Math.max(0, ...from));
  };
  parts.forEach((_, i) => visit(i, []));
  const groups: number[][] = [];
  rank.forEach((r, i) => (groups[r] ??= []).push(i));
  return groups.filter((g) => g !== undefined);
}
