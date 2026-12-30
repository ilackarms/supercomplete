// Gives an inline suggestion at every position, as an assistant such as Copilot does. The tests decide when it answers.
const vscode = require("vscode");

let registration;
let calls = [];

exports.activate = (context) => {
  context.subscriptions.push(
    vscode.commands.registerCommand("other.start", ({ delay = 0, text = "OTHER();" } = {}) => {
      registration?.dispose();
      calls = [];
      registration = vscode.languages.registerInlineCompletionItemProvider({ pattern: "**" }, {
        async provideInlineCompletionItems(_document, position, { triggerKind }) {
          const isAutomatic = triggerKind === vscode.InlineCompletionTriggerKind.Automatic;
          calls.push({ isAutomatic });
          if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay));
          return [new vscode.InlineCompletionItem(text, new vscode.Range(position, position))];
        },
      });
    }),
    vscode.commands.registerCommand("other.stop", () => registration?.dispose()),
    /** Each question since the last call of this command. */
    vscode.commands.registerCommand("other.calls", () => calls.splice(0)),
  );
};
