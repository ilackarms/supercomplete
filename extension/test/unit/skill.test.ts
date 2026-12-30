import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import { installSkill, rememberSkill, skillFolder, skillState } from "../../src/core/skill";
import { tempFolder, write } from "./helpers";

const text = (version: number): string => `---\nname: pair\n---\nhttps://github.com/ilackarms/supercomplete ${version}\n`;

function place(): { home: string; folder: string; file: string } {
  const base = tempFolder();
  const folder = path.join(base, "claude/skills/pair");
  fs.mkdirSync(path.join(base, "h"));
  return { home: path.join(base, "h"), folder, file: path.join(folder, "SKILL.md") };
}

test("the skill goes where Claude Code reads it", () => {
  assert.equal(skillFolder({}), path.join(os.homedir(), ".claude/skills/pair"));
  assert.equal(skillFolder({ CLAUDE_CONFIG_DIR: "/c" }), "/c/skills/pair");
});

test("a new version replaces the skill that the extension wrote", () => {
  const { home, folder, file } = place();
  assert.equal(skillState(home, folder, text(1)), "missing");
  installSkill(home, folder, text(1));
  assert.equal(fs.readFileSync(file, "utf8"), text(1));
  assert.equal(skillState(home, folder, text(1)), "same");
  assert.equal(skillState(home, folder, text(2)), "old");
  installSkill(home, folder, text(2));
  assert.equal(skillState(home, folder, text(2)), "same");
});

test("a skill that the user changed is not old", () => {
  const { home, folder, file } = place();
  installSkill(home, folder, text(1));
  fs.appendFileSync(file, "My own rule.\n");
  assert.equal(skillState(home, folder, text(1)), "changed");
  assert.equal(skillState(home, folder, text(2)), "changed");
});

test("a skill from the old install script updates after the extension saw it", () => {
  const { home, folder, file } = place();
  write(file, text(1));
  assert.equal(skillState(home, folder, text(2)), "changed");
  rememberSkill(home, text(1));
  assert.equal(skillState(home, folder, text(2)), "old");
});

test("another skill with this name stays", () => {
  const { home, folder, file } = place();
  write(file, "---\nname: pair\n---\nSomething else.\n");
  assert.equal(skillState(home, folder, text(1)), "other");
  fs.renameSync(file, path.join(folder, "notes.md"));
  assert.equal(skillState(home, folder, text(1)), "other");
  fs.rmSync(path.join(folder, "notes.md"));
  assert.equal(skillState(home, folder, text(1)), "missing");
});

test("a link stays, because its target can be in a repository", () => {
  const { home, folder } = place();
  const target = path.join(home, "../mine");
  write(path.join(target, "SKILL.md"), text(1));
  fs.mkdirSync(path.dirname(folder), { recursive: true });
  fs.symlinkSync(target, folder);
  assert.equal(skillState(home, folder, text(2)), "other");
  fs.rmSync(folder);
  fs.mkdirSync(folder);
  fs.symlinkSync(path.join(target, "SKILL.md"), path.join(folder, "SKILL.md"));
  assert.equal(skillState(home, folder, text(2)), "other");
  fs.rmSync(target, { recursive: true });
  assert.equal(skillState(home, folder, text(2)), "other");
});
