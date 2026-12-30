/** The draft: the code of the agent for the current place, in a file that Copilot reads as an example. */
import * as fs from "node:fs";
import * as path from "node:path";
import type { Place, Plan } from "./plan";
import { todoLine } from "./spot";
import { commentLine } from "./tokens";

const FOLDER = "drafts";

/** The draft has the extension of the target file, because Copilot prefers files of the same language. */
export const draftName = (place: Place): string => `now${path.extname(place.file)}`;

/** Without code, the draft says only what the place is about. That is so while a question comes first. */
export function draftText(place: Place, plan: Plan | undefined, hasCode: boolean, language: string): string {
  const header = [
    `Draft for ${place.repo}/${place.file}: ${place.title}`,
    place.why,
    ...(plan ? [`The goal: ${plan.goal}`, ...plan.agreed.map((a) => `Agreed: ${a}`)] : []),
    ...(hasCode ? ["The user can write it in another way. Continue from the code of the user, and keep the behaviour of this draft."] : []),
  ].map((line) => commentLine(language, line));
  const code = hasCode ? [...(place.todo ? [todoLine(place.todo, language)] : []), place.code.trim() && place.code.replace(/^(?:[^\S\n]*\n)+|\s+$/g, "")].filter(Boolean) : [];
  return [...header, ...(code.length > 0 ? ["", ...code] : []), ""].join("\n");
}

export const draftPath = (session: string, name: string): string => path.join(session, FOLDER, name);

/** Makes the folder of the drafts, and gives the path of one. A link could lead out of the session folder, so it is refused. */
export function draftFile(session: string, name: string): string {
  const file = draftPath(session, name);
  const folder = path.dirname(file);
  fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
  if (!fs.lstatSync(folder).isDirectory()) throw new Error(`${folder} is not a folder.`);
  if (fs.lstatSync(file, { throwIfNoEntry: false })?.isFile() === false) throw new Error(`${file} is not a file.`);
  return file;
}

export function removeDrafts(session: string): void {
  const folder = path.join(session, FOLDER);
  if (!fs.lstatSync(folder, { throwIfNoEntry: false })?.isDirectory()) return;
  for (const name of fs.readdirSync(folder)) if (/^now(\.|$)/.test(name)) fs.rmSync(path.join(folder, name), { force: true });
  // A person can have put something else there.
  if (fs.readdirSync(folder).length === 0) fs.rmdirSync(folder);
}
