import * as fs from "node:fs";
import * as os from "node:os";
import * as vscode from "vscode";
import { hashOf, installSkill, rememberSkill, skillFolder, skillState } from "./core/skill";

const ANSWER = "skill.answer";

/** VS Code hides a question after some seconds. This stays at the bottom until there is an answer. */
let reminder: vscode.StatusBarItem | undefined;

async function whileReminding<T>(context: vscode.ExtensionContext, question: Thenable<T>): Promise<T> {
  hideReminder();
  const item = (reminder = vscode.window.createStatusBarItem("supercomplete.skill", vscode.StatusBarAlignment.Right));
  context.subscriptions.push(item);
  item.name = "Supercomplete";
  item.text = "$(add) Add /pair";
  item.tooltip = "Supercomplete needs the skill /pair in Claude Code. Click to add it.";
  item.command = "supercomplete.addSkill";
  item.show();
  const answer = await question;
  // The user closed the question. It comes again when VS Code starts.
  if (reminder === item) hideReminder();
  return answer;
}

function hideReminder(): void {
  reminder?.dispose();
  reminder = undefined;
}

/**
 * Brings the skill `pair` to Claude Code. It asks before it adds the skill, and before it replaces one that
 * the user changed. An answer counts until the skill changes. The command asks for nothing: it is the answer.
 */
export async function bringSkill(context: vscode.ExtensionContext, home: string, byCommand: boolean): Promise<void> {
  try {
    const text = fs.readFileSync(context.asAbsolutePath("out/SKILL.md"), "utf8");
    const folder = skillFolder();
    const shown = folder.replace(os.homedir(), "~");
    const state = skillState(home, folder, text);
    const install = (): void => {
      // The question can stay open for a long time.
      if (skillState(home, folder, text) === "other") throw new Error(`There is another skill in ${shown}.`);
      installSkill(home, folder, text);
      hideReminder();
    };
    const added = (): void => void vscode.window.showInformationMessage(`The skill is in ${shown}. Start a new Claude Code session, and describe a change with /pair.`);
    // "no" is the answer to the first question. The others belong to one text of the skill.
    const answer = context.globalState.get<string>(ANSWER);
    const remember = (value: string) => context.globalState.update(ANSWER, value);

    switch (state) {
      case "same":
        rememberSkill(home, text);
        hideReminder();
        if (byCommand) added();
        return;
      case "old":
        install();
        if (byCommand) added();
        return;
      case "missing": {
        if (!byCommand) {
          if (answer === "no") return;
          const choice = await whileReminding(
            context,
            vscode.window.showInformationMessage(`Supercomplete needs the skill /pair in Claude Code. Add it to ${shown}?`, "Add", "Not Now"),
          );
          if (choice === "Not Now") await remember("no");
          if (choice !== "Add") return;
        }
        install();
        return added();
      }
      case "changed": {
        if (!byCommand && answer === hashOf(text)) return;
        const choice = await whileReminding(
          context,
          vscode.window.showWarningMessage(`This version of Supercomplete has a new skill /pair, but yours in ${shown} was changed. Replace it?`, "Replace", "Keep Mine"),
        );
        if (choice === "Keep Mine") await remember(hashOf(text));
        if (choice !== "Replace") return;
        install();
        return added();
      }
      case "other":
        if (!byCommand && answer === "other") return;
        await remember("other");
        return void vscode.window.showWarningMessage(`You have another skill in ${shown}, so Supercomplete did not add its own. Move yours, and run "Supercomplete: Add the Skill /pair to Claude Code".`);
    }
  } catch (error) {
    void vscode.window.showErrorMessage(`Supercomplete cannot add the skill /pair. ${(error as Error).message}`);
  }
}
