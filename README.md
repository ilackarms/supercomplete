<h1><img src="docs/banner.png" alt="Supercomplete: your AI agent leads, you write the code" width="850"></h1>

AI agents can write a whole change for you. Then you must review a big diff of code that you do not know. Supercomplete takes the middle way between that and autocomplete:

1. You discuss the design with Claude Code in a normal chat.
2. The chat opens VS Code with all repositories of the change, and takes you to the first place. It says what to do there and why.
3. The next block shows as grey text. Press Tab, change it, or write something else.
4. You ask questions in VS Code, and the same chat answers.

At the end, you know the whole change, because you wrote or accepted each block yourself.

![You write your own first line, and the grey text continues from it](docs/demo.gif)

[Watch the full demo (2 minutes)](https://github.com/ilackarms/supercomplete/releases/latest/download/demo.mp4)

Status: early. One person has used it. It has only been tested on macOS.

## You need

- A Mac. Linux may work. Windows does not work yet.
- VS Code 1.106 or newer. The full tests ran on 1.149.
- [Claude Code](https://code.claude.com/docs) with your own account, in the terminal or in the desktop app.
- Git.
- GitHub Copilot is optional. See [With and without Copilot](#with-and-without-copilot).

## Install

1. Install [Supercomplete](https://marketplace.visualstudio.com/items?itemName=ilackarms.supercomplete) from the VS Code Marketplace. Or search for "Supercomplete" by ilackarms in the Extensions view.
2. VS Code asks to add the skill `/pair` to Claude Code. Click "Add". If the question is gone, click "Add /pair" at the bottom right.
3. Start a new Claude Code session. It knows `/pair` now.

You can also download `supercomplete.vsix` from the [latest release](https://github.com/ilackarms/supercomplete/releases/latest), and run "Extensions: Install from VSIX..." in VS Code.

The extension writes two things outside VS Code: the skill in `~/.claude/skills/pair`, and the command that the chat uses to talk to VS Code in `~/.supercomplete`. An update of the extension also updates both. If you changed the skill yourself, it asks first.

To uninstall, remove the extension in VS Code. Then delete the folders `~/.claude/skills/pair` and `~/.supercomplete`. Your old sessions are in `~/pair-sessions`.

## Your first session

1. Start a new Claude Code session in a folder with your code. Choose a real change of 50 to 200 lines, and describe it with `/pair`:

   ```text
   /pair I want to add a rate limit to the API in ~/code/server. The client in ~/code/client must wait and try again.
   ```

2. The chat discusses the design with you first: the big parts, where to start, and what it does alone at the end. Say when you do not agree.
3. Say that you are ready. The chat opens VS Code. The panel "Pair Session" is on the right side.
4. A new folder needs your trust. Click "Choose Trust..." and then "Trust". The session does not start without it.
5. Click "Start". The editor moves to the first place.
6. Write the code, or press Tab. Click "Next" to go on.
7. Ask in the text box of the panel at any time.
8. At the end, the chat runs the tests and the build, as you agreed.

Claude Code asks for permission to run the command `pair`. You can allow it for the whole session.

| Key | |
|---|---|
| Tab | Takes the grey block |
| Ctrl+Alt+L | Next place |
| Option+\\ | Shows a suggestion now |
| Ctrl+Alt+K | Asks the chat for a suggestion |
| Ctrl+Alt+O | Goes to the text box |

## Try it with the example first

This uses a small example and a separate VS Code profile in a temporary folder. It does not touch your own VS Code. It needs Node.js 20.12 or newer.

```sh
extension/scripts/try.sh open
```

The script prints a message that you paste in a Claude Code session. `extension/scripts/try.sh clean` deletes everything.

## With and without Copilot

Without Copilot, you see the code that the chat prepared. When you write something else, the grey text goes away until you ask the chat for a new suggestion.

With Copilot, the extension also writes the prepared code to a draft file outside your repositories. Copilot reads this file. So when you write a line in your own way, Copilot continues from your version and still follows the plan. This is fast, and it does not wake the chat.

Copilot sends the draft to its service, like your other code. The draft has the goal, the decisions and the prepared code. Set `supercomplete.draftFile` to `false` to turn it off.

## How it works

```mermaid
flowchart LR
  you([You]) <--> vscode[VS Code extension]
  you <--> chat[Claude Code chat]
  chat <-- "pair command, local socket" --> vscode
  vscode -- "draft file" --> copilot[GitHub Copilot, optional]
```

The extension has no AI of its own. The chat that knows the design stays the agent. It prepares the next few places and then sleeps. It wakes when you write to it, when you ask for a suggestion, or when almost no prepared place is left. Your edits do not wake it, so a session does not use tokens for each line. In the demo, the chat woke 3 times for 5 places.

A session has a folder in `~/pair-sessions`, outside your repositories. You can close VS Code and go on later: run "Open Pair Session..." in VS Code, and write "continue" in the chat.

## Known limits

- The suggestions are as good as the chat's knowledge of your code. They can be wrong.
- Copilot suggests nothing in an empty file. There you see only the code of the chat.
- When you sign in to Copilot during a session, the first suggestion can be missing. Press Option+\\.
- Only Claude Code has been tested. Another agent with a shell can use the `pair` command, but it may not wake by itself.
- With Copilot, only JavaScript has been tested in detail.

## If something does not work

| Problem | Do this |
|---|---|
| VS Code opens, but the panel "Pair Session" is not there | Click "Restricted Mode" at the bottom left, and then "Trust". Then write "continue" in the chat. |
| The window has another VS Code profile, and Supercomplete is not in it | Install "Supercomplete" in the profile of that window too. The gear at the bottom left shows the profile. Then write "continue" in the chat. |
| "Claude is not connected" | Write "continue" in the chat. Your messages are kept. |
| "Claude is working" for a long time | Look at the chat. It may wait for a permission. |
| Claude Code does not know `/pair` | Run "Supercomplete: Add the Skill /pair to Claude Code" in VS Code. Then start a new Claude Code session. |
| The chat does not find `~/.supercomplete/bin/pair` | Quit VS Code and open it again. |
| No grey text | Put the cursor at the marked place and press Option+\\. |

Please [open an issue](https://github.com/ilackarms/supercomplete/issues) for everything else. Say what you did and what you expected. Do not put private code in it.

## Safety

- The extension has no telemetry and opens no network port. The chat talks to it through a local socket that only you can open.
- The extension writes nothing in your code files, except the indentation before your first key at a place. All other changes come from your keys.
- The `pair` command cannot run other commands. The chat itself is a normal Claude Code session, with the permissions that you give it.
- Claude Code and Copilot send code to their services, as they always do.

## More

- [docs/extension.md](docs/extension.md): all details, the settings, and how to work on the extension
- [docs/design.md](docs/design.md): why it works this way
- [skills/pair/SKILL.md](skills/pair/SKILL.md): how the chat leads

## Contribute

Ideas, problems and pull requests are welcome. Please open an issue before a big change. `npm test` and `npm run test:vscode` in `extension/` run the tests.

## License

[MIT](LICENSE). This project has no connection to Anthropic, GitHub or Microsoft, or to the Supercomplete mode of Windsurf Tab.
