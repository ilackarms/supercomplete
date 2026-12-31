# The extension in detail

Write a change in several repositories together with the agent of your chat. You discuss the design in the chat. When you are ready to code, the agent opens VS Code, shows a small plan, and leads you from place to place. At each place, the next block shows as grey text: you press Tab, or you write something else. Your messages in VS Code go back to the same chat.

The extension starts no AI and opens no network port. The agent talks to it with a small command, `pair`, over a local socket. The [design](design.md) explains why, and the [skill `pair`](../skills/pair/SKILL.md) tells the agent how to lead.

## Try the example

You need VS Code, Node.js 20.12 or newer, and Git.

```sh
extension/scripts/try.sh open
```

The script prepares a copy of `examples/rate-limit/` and a separate VS Code profile in a temporary folder. It prints the command that opens the window, and a message that you can paste in a chat. It does not touch your own VS Code. `try.sh reset` starts the example again. `try.sh clean` deletes everything. For a second example beside the first one, put `SUPERCOMPLETE_TRY=<another name>` before each command.

## Install

The [README](../README.md#install) says how to install the extension from the Marketplace. To install your own build:

```sh
cd extension
npm ci
npm run package
code --install-extension supercomplete.vsix
```

When it starts, the extension writes the command to `~/.supercomplete/bin/pair`. The command runs with the runtime of VS Code, so it needs no Node.js on the PATH.

It also has the skill `pair` for Claude Code. It asks one time before it copies the skill to `~/.claude/skills/pair`, or to `skills/pair` in `CLAUDE_CONFIG_DIR` when VS Code has this variable. A new version replaces the skill without a question only when nobody changed the copy. It never replaces another skill with this name, or a link. "Not Now" stops the question. "Supercomplete: Add the Skill /pair to Claude Code" adds the skill later.

Each profile of VS Code has its own extensions, and a new window takes the profile of the last active window. If a session opens in a profile without the extension, `pair start` says so and names the profiles. Install the extension in that profile too, or choose another one:

```sh
~/.supercomplete/bin/pair start <folder> --code-arg --profile --code-arg Default
```

## What you see

The panel "Pair Session" is in the right side bar:

- The plan, with the current part. After the start it is one line. A click opens all parts, and "Open the picture" shows them with arrows, the decisions and the open questions.
- The conversation.
- The current place: what to do here and why. A click on the title goes back there.
- A text box. Enter sends, Shift+Enter makes a new line, and Escape goes back to the code.
- "Start", and then "Next" and "Suggest something".
- The state of the link.

| Link | Meaning |
|---|---|
| Claude is listening | The agent waits for you. |
| Claude is working | It got your message or your click. After 3 minutes without a sign, the panel says that it may need "continue" in the chat. |
| Claude is not connected | Write "continue" in the chat. Your messages wait until then. |

The editor does not move while you write code. Then the panel shows "Go there". The extension writes one thing in your files by itself: the indentation before the first key that you type at a place, as the editor does after Enter. `editor.autoIndent` set to `none` turns it off.

## The grey text

- Tab takes one block, and the next block of the place shows at once. One undo takes back one block. `supercomplete.suggest` set to `line` gives one line each time.
- Write the code yourself, and the grey text shows the rest. Spaces do not count. When you give a variable, a parameter or a function another name, the rest uses your name.
- Write something else, and the grey text goes away. It comes back when you go back to that text. Copilot can continue from your version, see below.
- Lines that will go away have a red background and a line through them. Tab puts the new lines in and removes the old ones. When the agent suggests only a deletion, there is no grey code: "Tab deletes these lines" shows at the end of the lines, and Tab does that while the cursor is in them.
- When the agent changes its mind about a place where you accepted a block already, its new code does not come beside yours. The extension refuses it and tells the agent what you have. Then the agent sends only the rest, or it suggests a change of your lines, and you decide with Tab.
- At a key decision, the panel asks first, and the keyboard is in the text box. Answer, or ask something back. The code shows when the agent replies, or at once with "Show me". Escape goes back to the editor.
- When all code of a place is there, the panel says so. You decide when to go on.

The grey text shows only at the current place. While your code fits, the extension asks VS Code for its own suggestion only, so another assistant does not get in between. When you write something else, and everywhere else, other assistants work as before.

| Command | Key | |
|---|---|---|
| Go to the Next Place | Ctrl+Alt+L | |
| Suggest Now | Alt+\ (Option+\) | Shows the agent's grey text when it fits at the cursor, and else asks the other assistants |
| Suggest Something | Ctrl+Alt+K | Asks the agent in the chat |
| Write to the Agent | Ctrl+Alt+O | Puts the keyboard in the text box |
| Show the Plan | | Opens the picture |
| Open Pair Session... | | Opens an old session from `supercomplete.sessionsFolder` |
| Add the Skill /pair to Claude Code | | Copies the skill, also after "Not Now" |

## With GitHub Copilot

The agent knows the plan, but its code fits only one way to write a place. Copilot is fast, but it does not know the plan. So they work together:

- The extension writes the agent's code for the current place to a small draft file, `drafts/now.<ext>` in the session folder. Copilot reads files that changed a short time ago, so it uses the draft as its example.
- When you write a place in your own way, Copilot continues from your version. The chat does not wake for that.
- The agent prepared the next places before you did that, so their code can be wrong now. At these places, the panel says "You changed something before this place. Copilot adapts the code to it." The extension is silent there, and Copilot suggests. "Show the draft" brings back the agent's own code, as long as you wrote nothing else at the place.
- When you gave something a new name, this happens only at the places that use the old name.
- "Suggest Something" still asks the agent in the chat. It is slower, and it knows more.

Copilot sends the draft to its service, like other code that it reads. The draft has the goal, the decisions, the reason for the place and the code. While a question waits for your answer, the draft has no code. The setting `supercomplete.draftFile` set to `false` turns the draft off. `pair end` deletes it.

Without Copilot, the extension works as before. It is the same for a deletion, for a language where `github.copilot.enable` is off, and for an empty file, where Copilot suggests nothing.

## The command `pair`

`pair --help` lists the commands, and `pair go --help` shows the format of one of them.

| Command | |
|---|---|
| `pair start <folder>` | Opens the session folder and returns when the window is ready |
| `pair plan` | Replaces the plan (JSON on standard input) |
| `pair go` | Sets the next 1 to 5 places (JSON on standard input) |
| `pair say` | Shows a message (text on standard input) |
| `pair look` | Prints the file, the cursor, the selection, the visible lines, the problems, and the changes since the last look |
| `pair wait` | Waits until you need the agent, prints all events and ends |
| `pair end` | Ends the session. The window stays open. |

Each wake makes the agent read its whole context again, so most events wait for the next one that wakes it. These wake it: your message, "Suggest Something", a "Next" when no place waits, and the first event after which one place or none waits. A change in the code is no event.

An event stays on the disk until a `pair wait` has printed it. So nothing is lost when the agent works, when a wait is stopped, or when the window reloads. In a rare case an event can arrive two times; it has the same `number`. When several sessions are open, `pair` uses the one of the current folder, or you name it with `--session`.

## Files

| Place | Content |
|---|---|
| `<session>/session.json` | The title and the repositories. The agent writes it. |
| `<session>/<name>.code-workspace` | The workspace. It turns on smooth scrolling, it keeps the Chat view of VS Code closed at the start, and it keeps the list of words closed while a grey text shows. You can change each setting there. |
| `<session>/state.json`, `talk.jsonl` | The plan, the places, the events that wait, and the conversation |
| `<session>/drafts/` | The draft for Copilot. Only you can open this folder. |
| `~/.supercomplete/` | The command, the folders of your VS Code, a check value of the skill, and one socket for each open window. Only you can open this folder. |
| `~/.claude/skills/pair/SKILL.md` | The skill, after you clicked "Add" |

`SUPERCOMPLETE_HOME` names another folder than `~/.supercomplete`, and `SUPERCOMPLETE_CODE` another VS Code command.

## Safety

- Text from the agent shows as text. It cannot make HTML, images or command links.
- A place must be in a repository of the session, also after links in the file system are resolved.
- `pair` cannot run a command or write in a repository. The agent does not get the content of files that can hold secrets, such as `.env`, from `pair look` or from an event.
- In a workspace that you do not trust, the extension only asks for trust. The session does not open, and the agent sees nothing. There is no telemetry.

## Work on the extension

```sh
npm test             # the parts, and the command with a socket
npm run test:vscode  # a real VS Code window with its own profile, and the real command
npm run package      # supercomplete.vsix
```
