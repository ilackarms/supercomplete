import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { foldersOf, noteFolders, profileOf, profileProblem, userFolderOf } from "../../src/core/profile";
import { tempFolder, write } from "./helpers";

const base = tempFolder();
const user = path.join(base, "User");
const extensions = path.join(base, "extensions");
const workspace = write(path.join(base, "a session/a session.code-workspace"), "{}");
const list = (...ids: string[]): string => JSON.stringify(ids.map((id) => ({ identifier: { id }, version: "1.0.0" })));

/** The files as VS Code writes them. */
function setUp(id: string | undefined, inDefault: string[], inWork: string[] | undefined, more: object = {}): void {
  const workspaces = { "file:///other/x.code-workspace": "aaaa", "not a link": "aaaa", ...(id && { [pathToFileURL(workspace).href]: id }) };
  const userDataProfiles = [{ location: "aaaa", name: "Work", ...more }, { location: "bbbb", name: "My notes" }];
  write(path.join(user, "globalStorage/storage.json"), JSON.stringify({ userDataProfiles, profileAssociations: { workspaces, emptyWindows: {} } }));
  write(path.join(extensions, "extensions.json"), list(...inDefault));
  write(path.join(user, "profiles/aaaa/extensions.json"), inWork ? list(...inWork) : "?");
  write(path.join(user, "profiles/bbbb/extensions.json"), list("Ilackarms.Supercomplete"));
}
const state = (): ReturnType<typeof profileOf> => profileOf(workspace, { user, extensions });

test("the profile of the session window, and the profiles with the extension", () => {
  setUp("aaaa", ["ilackarms.supercomplete"], ["other.thing"]);
  assert.deepEqual(state(), { name: "Work", isInstalled: false, others: ["Default", "My notes"] });
  setUp("aaaa", [], ["ilackarms.supercomplete"]);
  assert.deepEqual(state(), { name: "Work", isInstalled: true, others: ["My notes"] });
  setUp("__default__profile__", ["other.thing"], []);
  assert.deepEqual(state(), { name: "Default", isInstalled: false, others: ["My notes"] });
  setUp("aaaa", ["ilackarms.supercomplete"], [], { useDefaultFlags: { extensions: true } });
  assert.equal(state()!.isInstalled, true, "this profile uses the extensions of the default one");
});

test("an extension for all profiles is only in the list of the default one", () => {
  setUp("aaaa", [], ["other.thing"]);
  write(path.join(extensions, "extensions.json"), JSON.stringify([{ identifier: { id: "ilackarms.supercomplete" }, metadata: { isApplicationScoped: true } }]));
  assert.equal(state()!.isInstalled, true);
});

test("files that do not tell are no problem of a profile", () => {
  setUp("aaaa", [], undefined);
  assert.equal(state()!.isInstalled, undefined);
  fs.rmSync(path.join(user, "profiles/aaaa/extensions.json"));
  assert.equal(state()!.isInstalled, false, "a new profile has no list before its first extension");
  setUp(undefined, [], []);
  assert.equal(state(), undefined);
  assert.equal(profileOf(workspace, { user: path.join(base, "nothing"), extensions }), undefined);
});

test("the message names the profiles and a command that works in a shell", () => {
  const text = profileProblem({ name: "Work", isInstalled: false, others: ["My notes"] }, "/tmp/a b");
  assert.match(text, /in the profile "Work"/);
  assert.match(text, /pair start '\/tmp\/a b' --code-arg --profile --code-arg 'My notes'$/);
  assert.doesNotMatch(profileProblem({ name: "Work", isInstalled: false, others: [] }, "/tmp/a"), /--code-arg/);
});

test("the extension notes the folders of its VS Code", () => {
  const home = tempFolder();
  assert.match(foldersOf(home).user, /Code\/User$/);
  noteFolders(home, { user, extensions });
  assert.deepEqual(foldersOf(home), { user, extensions });
  assert.equal(userFolderOf("/x/User Data/User/globalStorage/a.b"), "/x/User Data/User");
  assert.equal(userFolderOf("/x/User/profiles/aaaa/globalStorage/a.b"), "/x/User");
  assert.equal(userFolderOf("/x/globalStorage/a.b"), undefined);
});
