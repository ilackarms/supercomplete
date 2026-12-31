import { LIMITS } from "../core/plan";

const GENERAL = `pair: write a code change together with the user in VS Code

  pair start <folder>   Open the session folder in VS Code
  pair plan             Replace the plan (JSON from standard input)
  pair go               Set the next 1 to ${LIMITS.places} places (JSON from standard input)
  pair say              Show a message in VS Code (text from standard input)
  pair look             Print what the user sees and what changed since the last look
  pair wait             Wait for events and print them. Run it in the background.
  pair end              End the session. The window stays open.

  --session <folder>    Name the session when several are open
  --help                Show this, or the format of one command: pair go --help

Each command prints one JSON object. "ok" is false when something is wrong, and "problem" says what.`;

const HELP: Record<string, string> = {
  start: `pair start <folder>

Opens every repository of the session in one VS Code window, and returns when the window is ready.
The folder needs a session.json:

  { "version": 1, "title": "Limit how fast a client can send",
    "repos": [{ "id": "gateway", "path": "~/code/gateway" }] }

A path can be absolute, start with "~/", or be relative to the folder.

  --code <path>       Another VS Code command than the usual one
  --code-arg <arg>    An argument for that command. You can repeat it.
  --timeout <seconds> How long to wait for the window. The default is 60.`,
  plan: `pair plan < plan.json

Replaces the plan. Send the whole plan each time.

  { "goal": "One sentence.",
    "parts": [
      { "id": "decide", "title": "Decide if a message may leave", "repo": "gateway",
        "state": "now", "to": ["refuse"], "details": ["Wire it into the request path"] },
      { "id": "refuse", "title": "Refuse, and say when to come back", "repo": "gateway", "state": "later" }
    ],
    "agreed": ["The gateway decides, not the client"],
    "open": ["When do we forget a client?"] }

  parts     2 to ${LIMITS.parts}. title: at most ${LIMITS.title} characters.
  state     "later" (the default), "now" or "done". At most one part is "now".
  to        ids of the parts that use this part. It draws the arrows.
  details   at most ${LIMITS.details}, each at most ${LIMITS.detail} characters, only for the part that is "now".
  agreed, open   at most ${LIMITS.points} each, each at most ${LIMITS.point} characters.`,
  go: `pair go < places.json

Sets the next places: one object, or a list of 1 to ${LIMITS.places}. They replace the places that wait.
A place with the id of the current place changes the current place. Send ${LIMITS.places - 2} to ${LIMITS.places}, so that the user does not wait for you.

  { "id": "gateway-loop", "title": "Call the new decision", "why": "One or two sentences.",
    "repo": "gateway", "file": "src/gateway.mjs",
    "at": { "text": "deliver(message);", "line": 25 }, "where": "before",
    "todo": "wire up the retry here when the agent side is ready",
    "ask": "Who should win when both say something?",
    "code": "the block that you suggest" }

  at        text: one line of the file as it is. line: its number, from 1. If the text moved, the nearest match counts.
            Leave "at" out for a file that does not exist yet.
  where     "before", "after" (the default), "replace" or "delete". For the last two, "lines" is the number of lines that go
            away, from the line in "at". For "delete", leave "code" and "todo" out. The user sees the lines with a line
            through them, and Tab deletes them.
  why       at most ${LIMITS.why} characters.
  code      optional: the code that shows as grey text. Tab takes it block by block. A block ends at an empty line or
            where its brackets close. Write it as it must be in the file, with the empty lines at its start or end.
            Indentation is not necessary: the extension adds the one of the place.
  todo      optional: a TODO comment. It shows as grey text, before the code.
  ask       optional: a question. The user answers in the panel. The code shows after your reply, or when the user clicks
            "Show me". See "pair say --help".

To give new code for the current place, send the same id again. What you send depends on what the user has there already:
  nothing yet               all code, with the same "at".
  the start of your code    all code, with the same "at". The grey text shows what is not there yet.
  something else            only the rest, with the same "at" and "continues": true. It goes on after the code of the user.
                            Or all code, with "where": "replace" and the lines of the user in "at" and "lines". That
                            changes their code.
You do not always know what the user has. If the new code would come beside theirs, nothing changes: "suggestion" in the
answer starts with "refused", "theirs" has their code with its lines, and "notes" says what you can send. For a file that
can hold secrets, "theirs" has only the lines.

"suggestion" in the answer tells what the user sees at the current place. "adapted: Copilot starts from this code" means
that the user wrote a place before it in another way. "adapted" is the list of the places that wait and have the same
problem. Send them again with code that fits, and they show as usual. When the user wrote something in another way and you
do not have that event yet, the places stay adapted, and "notes" says so.

The first place opens when the user clicks Start. After that, a new place opens when the user clicks Next, or at once
when the user already waits for it. The view does not move while the user types.`,
  say: `pair say [--keep-question] < message.txt

Shows a message in the conversation in VS Code. It can have simple Markdown: code, lists, bold text and web links.

When the user wrote something about the question of a place, the code there waits for your reply. This command is the
reply: the code shows, and the keyboard goes to it. If the answer changes the code, send the place again with "pair go"
first. New code with the same question, or without a question, is a reply too.

  --keep-question   The talk about the question goes on, for example because the user asked something back. The code
                    waits for your reply to their next message.`,
  look: `pair look

Prints the file, the cursor, the selection, the visible lines, the problems from the language tools, and:

  suggestion, written       what the user sees of your code, and what they did with it: "nothing", "part", "all" or
                            "other". "code" is their code, "expected" is what is not there or did not fit. For a file
                            that can hold secrets, such as .env, no command or event has the code.
  adapted                   the places that wait and do not fit the code of the user. See "pair go --help".
  changes                   what the user changed since the last look
  notSaved                  files with newer text in the editor than on the disk
  differentFromLastCommit   files that Git shows as changed`,
  wait: `pair wait [--timeout <seconds>]

Waits until the user needs you. Then it prints all events since the last time and ends. Without --timeout, it waits for days.
These end it: a message or a suggest, the user cannot go on because no place waits, and the first event after which one
place or none waits. The last one comes one time after each "pair go". A change in the code does not end it.
It also ends when "pair go" says that your code can be wrong because of an event that you do not have. At the end of
--timeout, it prints the events that wait.

  { "events": [{ "number": 7, "time": "...", "type": "message", "text": "Why there?", "at": "gateway/src/gateway.mjs:25" }] }

  started    the user clicked Start
  message    the user wrote something. "at" is the file and the line in front. "answers" is the place whose question it is
             about. The code there waits for your reply, see "pair say --help".
  suggest    the user asks for code or a hint at the current place
  finished   the code of the place is there ("complete": true), or the user goes on with other code (false).
             "code" is their code of the place, when it is not your code, and "expected" is your code that is not there.
             "written" says if they wrote a "part" of your code or "other" code.
             "names" are names that the user changed, for example { "limiter": "gate" }.
  next       the user goes on. "place" is the place that they leave, and "to" is the next one, if it was ready.
  closed     VS Code closed the session

No event is lost when no pair wait runs: the next one prints it at once. Only one runs at a time. If a new one takes
over, the old one ends with "replaced": true. When the session has ended, it ends with "ended": true.`,
  end: `pair end

Ends the session. The window and the code stay open. "pair start" opens the session again.`,
};

export function helpFor(command: string | undefined): string {
  return HELP[command ?? ""] ?? GENERAL;
}

export const COMMANDS = Object.keys(HELP);
