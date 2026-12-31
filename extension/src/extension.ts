import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import * as vscode from "vscode";
import { homeFolder, installCommand, prepareHome } from "./core/home";
import { expandHome } from "./core/paths";
import { noteFolders, userFolderOf } from "./core/profile";
import { listSessions, readSession, workspaceFileOf, writeWorkspaceFile, type SessionInfo } from "./core/sessionFolder";
import { Panel } from "./panel";
import { PlanPage } from "./planPage";
import { PairSession } from "./session";
import { bringSkill } from "./skill";

/** What the tests can reach. */
export interface App {
  panel: Panel;
  page: PlanPage;
  readonly session: PairSession | undefined;
}

export async function activate(context: vscode.ExtensionContext): Promise<App | undefined> {
  const panel = new Panel(context.extensionUri);
  const page = new PlanPage(context.extensionUri);
  const home = homeFolder();
  let session: PairSession | undefined;
  context.subscriptions.push(
    panel,
    page,
    { dispose: () => session?.dispose() },
    vscode.commands.registerCommand("supercomplete.open", () => openSession(() => session)),
    vscode.commands.registerCommand("supercomplete.write", () => panel.focus()),
    vscode.commands.registerCommand("supercomplete.showPlan", () => page.reveal()),
    vscode.commands.registerCommand("supercomplete.next", () => session?.next()),
    vscode.commands.registerCommand("supercomplete.suggest", () => session?.suggest()),
    vscode.commands.registerCommand("supercomplete.suggestNow", () => session?.suggestNow()),
    vscode.commands.registerCommand("supercomplete.addSkill", () => bringSkill(context, home, true)),
  );

  try {
    prepareHome(home);
    const user = userFolderOf(context.globalStorageUri.fsPath);
    if (user) noteFolders(home, { user, extensions: path.dirname(context.extensionPath) });
    installCommand(home, context.asAbsolutePath("out/pair.js"), runtime());
    // Another home is for tests and for the example. They leave the skills of the user alone.
    if (!process.env.SUPERCOMPLETE_HOME) void bringSkill(context, home, false);
    const info = sessionOfWindow();
    if (info && (await isTrusted(context))) {
      await vscode.commands.executeCommand("setContext", "supercomplete.active", true);
      session = new PairSession(info, home, panel, page, context.extension.id);
      await session.open();
    }
  } catch (error) {
    void vscode.window.showErrorMessage(`Supercomplete cannot start. ${(error as Error).message}`);
  }
  const app: App = {
    panel,
    page,
    get session() {
      return session;
    },
  };
  return context.extensionMode === vscode.ExtensionMode.Test ? app : undefined;
}

/**
 * VS Code can open a new folder in Restricted Mode without a question, and then only a small label says so.
 * So this asks, and waits until the user trusts the folder. The agent sees nothing before that.
 */
async function isTrusted(context: vscode.ExtensionContext): Promise<boolean> {
  if (vscode.workspace.isTrusted) return true;
  const granted = new Promise<boolean>((resolve) => context.subscriptions.push(vscode.workspace.onDidGrantWorkspaceTrust(() => resolve(true))));
  const button = "Choose Trust...";
  const detail = `The agent of your chat can then see the code in this window. The next page has the button "Trust". You can also open it later with "Restricted Mode" at the bottom left.`;
  void vscode.window.showInformationMessage("The pair session starts when you trust this folder.", { modal: true, detail }, button).then((choice) => {
    if (choice === button) void vscode.commands.executeCommand("workbench.trust.manage");
  });
  return granted;
}

/** The program of VS Code. It can run a Node.js script, as the command `code` does. */
function runtime(): string {
  const { appRoot } = vscode.env;
  if (process.platform === "darwin") {
    // The name differs between versions. The folder has only this program.
    const folder = path.join(appRoot, "../../MacOS");
    return path.join(folder, fs.readdirSync(folder)[0]!);
  }
  return path.join(appRoot, "../..", process.platform === "win32" ? "Code.exe" : "code");
}

/** The session whose workspace file is open in this window. */
function sessionOfWindow(): SessionInfo | undefined {
  const file = vscode.workspace.workspaceFile;
  if (file?.scheme !== "file") return undefined;
  const folder = path.dirname(file.fsPath);
  if (file.fsPath !== workspaceFileOf(folder)) return undefined;
  const found = readSession(folder);
  return "info" in found && found.info.repos.length > 0 ? found.info : undefined;
}

type Choice = vscode.QuickPickItem & { folder?: string };

/** Opens a session without the agent, for example to go on on the next day. */
async function openSession(current: () => PairSession | undefined): Promise<void> {
  const parent = path.resolve(os.homedir(), expandHome(vscode.workspace.getConfiguration("supercomplete").get("sessionsFolder", "~/pair-sessions")));
  const choices: Choice[] = [
    ...listSessions(parent).map(({ folder, title }) => ({ label: title, description: path.basename(folder), folder })),
    { label: "$(folder-opened) Choose a session folder..." },
  ];
  const choice = await vscode.window.showQuickPick(choices, { title: "Open Pair Session", placeHolder: "Your agent makes a session when you are ready to code" });
  if (!choice) return;
  let { folder } = choice;
  if (!folder) {
    const picked = await vscode.window.showOpenDialog({ canSelectFolders: true, canSelectFiles: false, title: "Choose a session folder" });
    folder = picked?.[0]?.fsPath;
    if (!folder) return;
  }
  const found = readSession(folder);
  if ("problem" in found) return void vscode.window.showErrorMessage(found.problem);
  const { info } = found;
  if (info.repos.length === 0) {
    return void vscode.window.showErrorMessage(`No repository of this session is on this computer: ${info.missing.map((r) => `${r.id} (${r.root})`).join(", ")}.`);
  }
  if (current()?.info.folder === folder) return void vscode.commands.executeCommand("supercomplete.write");
  // An empty window becomes the window of the session. Other work stays open.
  const forceNewWindow = (vscode.workspace.workspaceFolders ?? []).length > 0;
  await vscode.commands.executeCommand("vscode.openFolder", vscode.Uri.file(writeWorkspaceFile(info)), { forceNewWindow });
}
