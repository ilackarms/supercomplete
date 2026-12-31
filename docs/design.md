# Design: write a change together with your chat

The chat where you agreed on the change stays the agent. Two earlier designs did not work well: a long list of small tasks felt like homework, and a separate agent in VS Code did not know the discussion.

## The flow

1. You and the agent talk about the change in a normal chat. You agree on the main structural changes and on how to work: what comes first, what gets a TODO, and that code may not compile for a while.
2. You say that you are ready. The agent opens VS Code with every repository in one workspace, and with a plan that has only the top level.
3. You click Start. The editor moves to the first place. It is a high-level place: wiring, an interface, a main behaviour.
4. At a place, the agent's next block shows as a grey suggestion. You press Tab, change it, write something else, ask, or go on.
5. What you do and say goes back to the same chat. Its answers appear in VS Code.
6. The plan grows and changes while you go down into the details. TODO comments mark places to come back to.
7. At the end, the agent does the tests, the build and the rest in the chat, as you agreed.

Success: you wrote or accepted each block yourself, you understand the whole change, and there is no big diff to review at the end.

## The link

The extension opens a local socket. A small command, `pair`, connects to it. The agent runs `pair` in its shell, so this works with each agent that has a shell, and in a chat that already runs.

`pair wait` is the important part. The agent starts it in the background. It ends when something happens in VS Code and prints the events. In Claude Code, the end of a background command wakes the chat. An agent without that can run it in the foreground.

| Command | What it does |
|---|---|
| `pair start <folder>` | Opens the workspace of a session folder in VS Code, and returns when the extension is ready |
| `pair plan` | Replaces the plan. Reads JSON from standard input |
| `pair go` | Sets the next places, 1 to 5 of them. Reads JSON from standard input |
| `pair say` | Shows a message in VS Code. Reads text from standard input |
| `pair look` | Prints what the user sees: file, cursor, selection, visible lines, problems, and changes since the last look |
| `pair wait` | Waits for events and prints them as JSON |
| `pair end` | Ends the session. The window stays open |

Each command prints short JSON, says in plain words what is wrong, and has a useful `--help`. `pair wait --timeout <seconds>` ends with the events that wait, or with an empty list.

### Events

`started`, `message` (the user wrote something), `suggest` (asks for code or a hint at a place), `next` (goes on), `finished` (a place is complete, or the user went on; with the user's code when it is not the suggested code), `closed`.

Each wake makes the agent read its whole context again. So most events wait, and only these end a `pair wait`:

- `message` and `suggest`: the user wants something from the agent.
- The user wants to go on, and no place waits.
- One place or none waits, for the first time since the last `pair go`. The agent then has the time of one place to prepare more.
- The agent sends places that do not fit a change of the user, and it does not have the event with this change yet.

The events that waited come with the next one that ends the wait. A change in the code never wakes the agent.

- The extension keeps events until a `pair wait` has printed them. No event is lost when nobody waits. Each event has a number.
- A message arrives at once. Other events that happen close together arrive together.
- Only one `pair wait` is active. A new one replaces the old one, and the old one ends with a clear message.

### What the user sees about the link

One line in the panel: "Claude is listening", "Claude is working", or "Claude is not connected". The last one says what to do: write "continue" in the chat. Messages are kept until then.

## The plan

```jsonc
{
  "goal": "One sentence.",
  "parts": [                       // 2 to 6
    {
      "id": "decide",
      "title": "Decide if a message may leave",
      "repo": "gateway",
      "state": "now",              // "later", "now" or "done". At most one is "now".
      "to": ["reader"],            // optional: connections for the picture
      "details": ["Wire it into the request path", "..."]   // at most 5, only for the part that is "now"
    }
  ],
  "agreed": ["..."],               // short decisions
  "open": ["..."]                  // open questions and TODOs
}
```

The extension refuses more parts or details. The plan is a picture in the panel, or on a page when the user opens it. It is never a list of all places.

## A place

```jsonc
{
  "id": "gateway-loop",
  "title": "Call the new decision",
  "why": "One or two sentences.",
  "repo": "gateway", "file": "src/gateway.mjs",
  "at": { "text": "deliver(message);", "line": 25 }, "where": "before",  // before, after, replace or delete ("lines": how many, counted from "at")
  "todo": "wire up the retry here when the agent side is ready",        // optional
  "ask": "Who should win when both say something?",                      // optional: a key decision
  "code": "..."                                                          // optional: the block that the agent suggests
}
```

- The editor glides to the place, marks it and puts the cursor there. It does not move while the user types.
- `todo`: the extension offers the comment as a suggestion like all other code. The user accepts it with Tab. The extension never writes in a file of a repository by itself, with one exception: before the first key on an empty line at a place, it adds the indentation, as an editor does after Enter.
- `ask`: a key decision. The panel shows the question first, and the keyboard goes to the text box. The suggestion appears after the agent replied to what the user wrote, or when the user clicks "Show me". The message can be a question back, so it does not show the code by itself. With `pair say --keep-question`, the talk goes on and the code still waits. A message of the agent that crossed with the one of the user is not a reply. The keyboard goes to the code with the reply, but not while the user writes or looks at another file.
- When a place is complete and the next one is ready, "Next" moves at once, without waiting for the agent.

## Suggestions

The extension has its own provider for inline suggestions.

- While the text of the user agrees with the start of `code`, it suggests the rest: to the end of the block, or one line with the setting `supercomplete.suggest`. A block ends at an empty line or when its brackets close.
- After Tab, the next block of the same place appears.
- When the user writes something different, the suggestion goes away at once, and other tools fill the gap (see the next part). When the text agrees again, the suggestion comes back.
- Small differences do not count: spaces, a different name that the user uses consistently after it. For a new name, use the new name in the rest of the suggestion.
- It shows only at the current place. Everywhere else, the other tools of the user work as before.

## Copilot adapts the draft

The code of the agent is exact, but it fits only one way to write a place. GitHub Copilot is fast, but it does not know the plan. Together: our provider shows the exact code while it fits, and Copilot continues from the user's own version, with the code of the agent as its example.

Copilot puts files that were edited a short time ago in its prompt. So the extension keeps a draft file: `drafts/now.<ext>` in the session folder, with the extension of the target file. It holds, as comments, the target file, `why`, the goal and what was agreed, and then the code of the current place.

What we measured with VS Code 1.149 and the example, one run for each case: without a draft, Copilot's code failed tests in 6 of 6 cases. With a draft, it passed all tests in 6 of 6. The first text came after 0.4 to 1.1 seconds. These did not work: Copilot's interface for context (its newer model asks only the providers of Microsoft), a file that was opened but not edited, and a Markdown file.

- The draft file has no tab. The extension opens it as a document, edits it and saves it. It is the only file that the extension writes in, and it is not in a repository.
- Copilot must know the document before the edit. So the extension opens it early.
- While a place hides its code behind a question, the draft file has no code. If it had, Copilot would show the answer.
- At the end of a session, the extension deletes the drafts. The setting `supercomplete.draftFile` turns them off.
- At a `replace` place, Copilot shows the old lines in red and the new ones in green, and Tab takes them.
- Without Copilot, everything else works as before. The user can ask the agent for new code.

**Places that wait.** The agent prepared them before the user went another way, so their code can be wrong now. When the user leaves a place with other code, each place that waits becomes "adapted": our provider is silent there, and Copilot starts from the draft and from what the user really wrote. The same happens to a place that uses a name that the user changed. The panel says so, and "Show the draft" brings back the exact code. A new `pair go` replaces these places, if the agent saw the code of the user before it. When Copilot does not run or is off for the language, no place is adapted. A place in an empty file is not adapted, because Copilot gives nothing in an empty file.

**Keys.** `Alt+\` (`Option+\`) asks for a suggestion now: ours when it fits, else from the other tools. "Suggest something" (`Ctrl+Alt+K`) asks the agent in the chat, for a better answer.

## Safety

- Text from the agent cannot make HTML or command links.
- A place must be in a repository of the session.
- There is no telemetry, and no session in an untrusted workspace. There, the extension only asks for trust.
- The socket is in a folder that only the user can open. There is no network port.
- `pair` cannot run commands, and it cannot write in a repository. All text in a file of a repository comes from the user's own keys. The one exception is the indentation before the first key at a place.
- Copilot sends the draft to its service, like all code that it reads.
