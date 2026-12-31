/**
 * Each profile of VS Code has its own extensions. A new window takes the profile of the last active window, so a session
 * can open where this extension is not installed. Nothing of the extension runs there, so `pair start` must find it out.
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { replaceFile } from "./home";
import { asList, asObject, asText, parseObject, type Raw } from "./json";
import { realPathOr } from "./paths";

const EXTENSION = "ilackarms.supercomplete";
const DEFAULT = "__default__profile__";
const NOTE = "vscode.json";

/** Where this VS Code keeps its settings and its extensions. */
export interface Folders {
  user: string;
  extensions: string;
}

/** The extension knows the folders, and `pair` does not. */
export function noteFolders(home: string, folders: Folders): void {
  replaceFile(path.join(home, NOTE), JSON.stringify(folders), 0o600);
}

/** The folder "User" of this path in it, or undefined. Each profile has its own storage below "User/profiles". */
export function userFolderOf(storage: string): string | undefined {
  const parts = storage.split(path.sep);
  const i = parts.lastIndexOf("User");
  return i > 0 ? parts.slice(0, i + 1).join(path.sep) : undefined;
}

export function foldersOf(home: string): Folders {
  const noted = read(path.join(home, NOTE));
  const config = process.platform === "darwin" ? path.join(os.homedir(), "Library/Application Support") : (process.env.XDG_CONFIG_HOME ?? path.join(os.homedir(), ".config"));
  return { user: asText(noted?.user) || path.join(config, "Code/User"), extensions: asText(noted?.extensions) || path.join(os.homedir(), ".vscode/extensions") };
}

export interface ProfileState {
  /** The profile of the window with this workspace. */
  name: string;
  /** Undefined when the files do not tell. */
  isInstalled: boolean | undefined;
  /** The profiles that have the extension. */
  others: string[];
}

/** Undefined when VS Code did not note a profile for this workspace. */
export function profileOf(workspaceFile: string, { user, extensions }: Folders): ProfileState | undefined {
  const storage = read(path.join(user, "globalStorage/storage.json"));
  const workspaces = asObject(asObject(storage?.profileAssociations)?.workspaces) ?? {};
  const wanted = realPathOr(workspaceFile);
  const id = asText(Object.entries(workspaces).find(([uri]) => pathOf(uri) === wanted)?.[1]);
  if (!id) return undefined;
  const list = path.join(extensions, "extensions.json");
  const isInDefault = hasExtension(list);
  // "Apply Extension to all Profiles" notes this only in the list of the default profile.
  const isInAll = hasExtension(list, undefined, (entry) => asObject(entry.metadata)?.isApplicationScoped === true) === true;
  const profiles = asList(storage?.userDataProfiles).flatMap((entry) => {
    const profile = asObject(entry);
    const location = path.basename(asText(profile?.location));
    if (!profile || !location) return [];
    const usesDefault = asObject(profile.useDefaultFlags)?.extensions === true;
    return [{ id: location, name: asText(profile.name), isInstalled: isInAll || (usesDefault ? isInDefault : hasExtension(path.join(user, "profiles", location, "extensions.json"), false)) }];
  });
  const all = [{ id: DEFAULT, name: "Default", isInstalled: isInDefault }, ...profiles];
  const own = all.find((p) => p.id === id);
  return own && { name: own.name, isInstalled: own.isInstalled, others: all.filter((p) => p !== own && p.isInstalled).map((p) => p.name) };
}

/** What to do when the extension is missing in the profile of the window. */
export function profileProblem({ name, others }: ProfileState, folder: string): string {
  const [other] = others;
  const word = (text: string): string => (/^[\w./~-]+$/.test(text) ? text : `'${text.replace(/'/g, "'\\''")}'`);
  const way = other === undefined ? "" : ` Or close that window and open the session in the profile "${other}", which has the extension: pair start ${word(folder)} --code-arg --profile --code-arg ${word(other)}`;
  return `VS Code opened the session in the profile "${name}", and the extension "Supercomplete" is not installed in that profile. Each profile has its own extensions. Tell the user to install "Supercomplete" in the window that opened, and then run "pair start" again.${way}`;
}

/** VS Code makes the list of a profile with its first extension, so `missing` is the answer when there is no list. */
function hasExtension(file: string, missing?: boolean, fits: (entry: Raw) => boolean = () => true): boolean | undefined {
  let list: unknown;
  try {
    list = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? missing : undefined;
  }
  return asList(list).map(asObject).some((entry) => entry !== undefined && asText(asObject(entry.identifier)?.id).toLowerCase() === EXTENSION && fits(entry));
}

function pathOf(uri: string): string | undefined {
  try {
    return realPathOr(fileURLToPath(uri));
  } catch {
    return undefined;
  }
}

function read(file: string): Raw | undefined {
  try {
    return parseObject(fs.readFileSync(file, "utf8"));
  } catch {
    return undefined;
  }
}
