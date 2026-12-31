import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import { contains, realPathOr, repoRoot, resolveInside } from "../../src/core/paths";
import { tempFolder, write } from "./helpers";

test("the path of a repository can be absolute, in the home folder, or beside the plan", () => {
  assert.equal(repoRoot("/plans/a", "/code/x"), "/code/x");
  assert.equal(repoRoot("/plans/a", "~/code/x"), path.join(os.homedir(), "code/x"));
  assert.equal(repoRoot("/plans/a", "../x"), "/plans/x");
  assert.equal(repoRoot("/plans/a", "~other/x"), "/plans/a/~other/x");
});

test("the real path of a new file is the same before and after the first save", () => {
  const base = fs.realpathSync(tempFolder());
  write(path.join(base, "real/src/a.js"), "");
  fs.symlinkSync("real", path.join(base, "link"));
  fs.symlinkSync("nowhere", path.join(base, "broken"));
  for (const name of ["src/new.js", "new/deep/b.js"]) {
    assert.equal(realPathOr(path.join(base, "link", name)), path.join(base, "real", name));
    write(path.join(base, "real", name), "");
    assert.equal(realPathOr(path.join(base, "link", name)), path.join(base, "real", name));
  }
  assert.equal(realPathOr(path.join(base, "broken/a.js")), path.join(base, "broken/a.js"));
});

test("a file must stay in its repository", () => {
  const base = tempFolder();
  const repo = path.join(base, "repo");
  write(path.join(repo, "src/a.js"), "");
  write(path.join(base, "secret/key"), "");
  fs.mkdirSync(path.join(base, "repo-other"));
  fs.symlinkSync("../secret", path.join(repo, "out"));
  fs.symlinkSync("../secret/key", path.join(repo, "file-link"));
  fs.symlinkSync("../secret/not-there-yet", path.join(repo, "broken-link"));
  fs.symlinkSync("loop", path.join(repo, "loop"));
  fs.symlinkSync("src", path.join(repo, "inside"));

  for (const good of ["src/a.js", "src/new/deep/b.js", "inside/a.js", "./src/a.js", "..a/b", "a..b"]) {
    assert.deepEqual(resolveInside(repo, good), { ok: true, path: path.join(repo, good) }, good);
  }
  for (const bad of [
    "",
    ".",
    "..",
    "../secret/key",
    "src/../../secret/key",
    "src\\..\\..\\secret",
    "/etc/passwd",
    "C:\\x",
    "C:x",
    "\\\\server\\x",
    "a\0b",
    "out/key",
    "out/new-file",
    "file-link",
    "broken-link",
    "loop",
    "loop/x",
    "../repo-other/x",
  ]) assert.equal(resolveInside(repo, bad).ok, false, JSON.stringify(bad));
});

test("a repository behind a link works", () => {
  const base = tempFolder();
  write(path.join(base, "real/a.js"), "");
  fs.symlinkSync("real", path.join(base, "link"));
  assert.deepEqual(resolveInside(path.join(base, "link"), "a.js"), { ok: true, path: path.join(base, "link/a.js") });
});

test("a folder with a similar name is not inside", () => {
  assert.equal(contains("/a/b", "/a/b"), true);
  assert.equal(contains("/a/b", "/a/b/..c"), true);
  assert.equal(contains("/a/b", "/a/bc"), false);
  assert.equal(contains("/a/b", "/a"), false);
});
