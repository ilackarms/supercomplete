<h1><img src="https://raw.githubusercontent.com/ilackarms/supercomplete/main/docs/banner.png" alt="Supercomplete: your AI agent leads, you write the code" width="850"></h1>

AI agents can write a whole change for you. Then you must review a big diff of code that you do not know. Supercomplete takes the middle way between that and autocomplete:

1. You discuss the design with Claude Code in a normal chat.
2. The chat opens VS Code with all repositories of the change, and takes you to the first place. It says what to do there and why.
3. The next block shows as grey text. Press Tab, change it, or write something else.
4. You ask questions in VS Code, and the same chat answers.

At the end, you know the whole change, because you wrote or accepted each block yourself.

![You write your own first line, and the grey text continues from it](https://raw.githubusercontent.com/ilackarms/supercomplete/main/docs/demo.gif)

[Watch the full demo (2 minutes)](https://github.com/ilackarms/supercomplete/releases/latest/download/demo.mp4)

Status: early. It has only been tested on macOS.

## You need

- A Mac. Linux may work. Windows does not work yet.
- [Claude Code](https://code.claude.com/docs) with your own account, in the terminal or in the desktop app.
- Git.
- GitHub Copilot is optional. With it, the grey text continues also when you write a line in your own way. Copilot then reads a draft of the plan and the prepared code. Set `supercomplete.draftFile` to `false` to turn this off.

## Install

1. Install this extension.
2. VS Code asks to add the skill `/pair` to Claude Code. Click "Add". If the question is gone, click "Add /pair" at the bottom right.
3. Start a new Claude Code session. It knows `/pair` now.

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

## Safety

- The extension has no AI of its own, no telemetry, and it opens no network port. The chat talks to it through a local socket that only you can open.
- Your chat sees the code of a session only after you trust the session folder.
- Claude Code and Copilot send code to their services, as they always do.

## More

- [The full README](https://github.com/ilackarms/supercomplete#readme): how it works, known limits, what to do when something does not work, and how to uninstall
- [All details and settings](https://github.com/ilackarms/supercomplete/blob/main/docs/extension.md)
- [Report a problem](https://github.com/ilackarms/supercomplete/issues)

This project has no connection to Anthropic, GitHub or Microsoft, or to the Supercomplete mode of Windsurf Tab.
