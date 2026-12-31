// Runs the tests in a real VS Code window with its own profile in a temporary folder.
// Your normal profile, settings and extensions are not used or changed.
import { execFileSync, spawn } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const extension = join(dirname(fileURLToPath(import.meta.url)), "../..");
const app = process.env.CODE_APP ?? "/Applications/Visual Studio Code.app/Contents/MacOS/Code";
if (!existsSync(app)) throw new Error(`VS Code is not at ${app}. Set CODE_APP to its program file.`);

// Keep the names short. macOS limits the length of the socket path in the profile.
const base = realpathSync(mkdtempSync(join(tmpdir(), "gt-")));
const session = join(base, "sessions/rate-limit");
const workspace = join(session, "rate-limit.code-workspace");
const portable = join(base, "p");
const home = join(base, "h");

function prepare() {
  cpSync(join(extension, "../examples/rate-limit"), session, { recursive: true });
  for (const repo of ["gateway", "agent"]) {
    const git = (...args) => execFileSync("git", ["-C", join(session, repo), "-c", "user.name=Test", "-c", "user.email=test@localhost", "-c", "commit.gpgsign=false", ...args]);
    git("init", "-q");
    git("add", "-A");
    git("commit", "-qm", "first");
  }
  // One repository of the session is not on this computer.
  const info = JSON.parse(readFileSync(join(session, "session.json"), "utf8"));
  info.repos.push({ id: "console", path: "console" });
  writeFileSync(join(session, "session.json"), JSON.stringify(info));
  const settingsOfWorkspace = { "editor.smoothScrolling": true, "workbench.secondarySideBar.defaultVisibility": "hidden", "editor.inlineSuggest.suppressSuggestions": true };
  writeFileSync(workspace, JSON.stringify({ folders: [{ path: "gateway" }, { path: "agent" }], settings: settingsOfWorkspace }));
  mkdirSync(join(base, "empty"));
  mkdirSync(join(portable, "user-data/User"), { recursive: true });
  const settings = {
    "security.workspace.trust.enabled": false,
    "telemetry.telemetryLevel": "off",
    "update.mode": "none",
    "workbench.startupEditor": "none",
    "supercomplete.sessionsFolder": join(base, "sessions"),
  };
  if (process.env.SUPERCOMPLETE_THEME === "light") settings["workbench.colorTheme"] = "Default Light Modern";
  writeFileSync(join(portable, "user-data/User/settings.json"), JSON.stringify(settings));
}

function freePort() {
  return new Promise((resolve) => {
    const server = createServer().listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

function environment(more) {
  const env = { ...process.env, VSCODE_PORTABLE: portable, COPILOT_HOME: join(base, "copilot"), SUPERCOMPLETE_HOME: home, SUPERCOMPLETE_BASE: base, ...more };
  for (const name of ["ELECTRON_RUN_AS_NODE", "VSCODE_IPC_HOOK_CLI", "NODE_OPTIONS", "SUPERCOMPLETE_CODE"]) delete env[name];
  return env;
}

/** Installs the package in the temporary profile, and lets `pair start` open it from outside. */
async function outside(test) {
  const code = join(base, "code");
  const program = join(dirname(app), "../Resources/app/bin/code");
  writeFileSync(code, `#!/bin/sh\nexec "${program}" --user-data-dir "${portable}/user-data" --extensions-dir "${portable}/extensions" --sync off --skip-welcome --skip-release-notes "$@"\n`);
  // The first command before the extension ran. After that, the extension writes its own.
  writeFileSync(join(base, "pair"), `#!/bin/sh\nexec "${process.execPath}" "${join(extension, "out/pair.js")}" "$@"\n`);
  for (const file of [code, join(base, "pair")]) chmodSync(file, 0o755);
  rmSync(home, { recursive: true, force: true });
  for (const file of ["state.json", "talk.jsonl"]) rmSync(join(session, file), { force: true });
  for (const repo of ["gateway", "agent"]) {
    for (const args of [["checkout", "-q", "."], ["clean", "-qfd"]]) execFileSync("git", ["-C", join(session, repo), ...args]);
  }
  const env = environment({ SUPERCOMPLETE_PORT: String(await freePort()) });
  const vsix = join(base, "x.vsix");
  execFileSync(join(extension, "node_modules/.bin/vsce"), ["package", "--no-dependencies", "--skip-license", "--allow-missing-repository", "--out", vsix], { cwd: extension, stdio: "ignore" });
  execFileSync(code, ["--install-extension", vsix], { env, stdio: "ignore" });
  await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [join(extension, `out-test/vscode/${test}.js`)], { env, stdio: "inherit" });
    child.on("error", reject);
    child.on("exit", (status) => (status === 0 ? resolve() : reject(new Error(`"${test}" failed.`))));
  });
}

async function run(phase, open) {
  // The tests use this port to press keys and to see where the keyboard focus is.
  const port = await freePort();
  const env = environment({ SUPERCOMPLETE_PHASE: phase, SUPERCOMPLETE_PORT: String(port) });
  const others = phase === "write" ? [`--extensionDevelopmentPath=${join(extension, "test/vscode/other")}`] : [];
  const args = [
    "--new-window",
    `--remote-debugging-port=${port}`,
    "--skip-welcome",
    "--skip-release-notes",
    "--disable-extensions",
    "--sync=off",
    `--user-data-dir=${join(portable, "user-data")}`,
    `--extensions-dir=${join(portable, "extensions")}`,
    `--extensionDevelopmentPath=${extension}`,
    ...others,
    `--extensionTestsPath=${join(extension, "out-test/vscode/suite.js")}`,
    open,
  ];
  return new Promise((resolve, reject) => {
    const child = spawn(app, args, { env, stdio: ["ignore", "pipe", "pipe"] });
    const timer = setTimeout(() => child.kill("SIGKILL"), 600_000);
    const show = (chunk) => {
      for (const line of chunk.toString().split("\n")) if (/^\s*(ok|not ok|#|\|)/.test(line)) console.log(line);
    };
    child.stdout.on("data", show);
    child.stderr.on("data", show);
    child.on("error", reject);
    child.on("exit", (code) => {
      clearTimeout(timer);
      if (code === 0) resolve();
      else reject(new Error(`The phase "${phase}" failed with exit code ${code}.`));
    });
  });
}

try {
  prepare();
  // "first" and "again" open the session. "write" opens it as a new one, together with another extension that gives suggestions. "command" starts in another folder, without a session.
  const only = process.argv[2];
  if (!only || only === "first") await run("first", workspace);
  if (!only || only === "first") await run("again", workspace);
  if (!only || only === "write") {
    rmSync(join(session, "state.json"), { force: true });
    rmSync(join(session, "talk.jsonl"), { force: true });
    await run("write", workspace);
  }
  if (!only || only === "command") await run("command", join(base, "empty"));
  if (!only || only === "whole") await outside("whole");
  if (!only || only === "example") await outside("example");
  console.log("# all tests in VS Code passed");
} catch (error) {
  console.error(`# ${error.message}`);
  process.exitCode = 1;
} finally {
  rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}
