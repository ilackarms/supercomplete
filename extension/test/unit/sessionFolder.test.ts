import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";
import { appendTalk, readSession, readState, readTalk, writeState, writeWorkspaceFile, type State } from "../../src/core/sessionFolder";
import { wakes } from "../../src/core/wake";
import { tempFolder, write } from "./helpers";

function session(): string {
  const folder = tempFolder();
  fs.mkdirSync(path.join(folder, "gateway"));
  write(path.join(folder, "session.json"), JSON.stringify({ version: 1, title: "T", repos: [{ id: "gateway", path: "gateway" }, { id: "agent", path: "agent" }] }));
  return folder;
}
const infoOf = (folder: string) => {
  const found = readSession(folder);
  if ("problem" in found) throw new Error(found.problem);
  return found.info;
};

test("a session names the repositories that are missing", () => {
  const info = infoOf(session());
  assert.deepEqual([info.repos.map((r) => r.id), info.missing.map((r) => r.id)], [["gateway"], ["agent"]]);
  assert.ok("problem" in readSession(tempFolder()));
});

test("the workspace file keeps what a person added", () => {
  const folder = session();
  const file = writeWorkspaceFile(infoOf(folder));
  const first = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.equal(first.settings["editor.smoothScrolling"], true);
  write(file, JSON.stringify({ folders: [...first.folders, { path: "extra" }], settings: { "editor.smoothScrolling": false, "editor.tabSize": 3 } }));
  writeWorkspaceFile(infoOf(folder));
  const second = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.equal(second.folders.length, 2);
  assert.equal(second.settings["editor.smoothScrolling"], false);
  assert.equal(second.settings["editor.tabSize"], 3);
});

test("the state survives, and a damaged file gives an empty state", () => {
  const folder = tempFolder();
  const place = { id: "p", title: "T", why: "W", repo: "gateway", file: "a", where: "after" as const, lines: 1, todo: "", ask: "", code: "" };
  const state: State = {
    started: true,
    ended: false,
    plan: { goal: "G", parts: [{ id: "a", title: "A", repo: "gateway", state: "now", to: ["b"], details: ["d"] }, { id: "b", title: "B", repo: "", state: "later", to: [], details: [] }], agreed: ["x"], open: [] },
    current: place,
    next: [{ ...place, id: "q", at: { text: "x", line: 2 } }],
    answered: "shown",
    finished: true,
    wantsNext: false,
    adapted: ["q"],
    events: [{ number: 4, time: "t", type: "message", text: "hi" }],
    lastEvent: 4,
    low: 3,
  };
  writeState(folder, state);
  assert.deepEqual(readState(folder, ["gateway"]), state);
  write(path.join(folder, "state.json"), "{ no");
  assert.deepEqual(readState(folder, ["gateway"]).events, []);
});

test("the state of an older version loses the event that is gone, and its events can still wake the agent", () => {
  const folder = tempFolder();
  const events = [{ number: 1, time: "t", type: "finished" }, { number: 2, time: "t", type: "changed" }];
  write(path.join(folder, "state.json"), JSON.stringify({ started: true, wantsNext: false, next: [], events, lastEvent: 2 }));
  const state = readState(folder, []);
  assert.deepEqual([state.events.map((e) => e.number), state.lastEvent, state.low, state.adapted], [[1], 2, 1, []]);
  assert.equal(wakes(state.events, state), true);
  // The student waits already.
  write(path.join(folder, "state.json"), JSON.stringify({ started: true, wantsNext: true, next: [], events: [{ number: 3, time: "t", type: "next" }], lastEvent: 3, low: 1 }));
  const stuck = readState(folder, []);
  assert.equal(wakes(stuck.events, stuck), true);
});

test("the conversation survives, and a line that is not complete does not hide the others", () => {
  const folder = tempFolder();
  appendTalk(folder, { time: "1", type: "student", text: "a\n\"b\" 🙂" });
  fs.appendFileSync(path.join(folder, "talk.jsonl"), '{"time":"2","ty\n');
  appendTalk(folder, { time: "3", type: "agent", text: "c" });
  assert.deepEqual(readTalk(folder, []).map((t) => t.type !== "place" && t.text), ['a\n"b" 🙂', "c"]);
});
