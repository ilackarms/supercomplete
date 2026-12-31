import * as vscode from "vscode";
import { inTime } from "./draft";
import type { Written } from "./core/adapt";
import { findLine, type LineRange } from "./core/anchor";
import { looksSecret } from "./core/changes";
import { realPathOr } from "./core/paths";
import type { Place } from "./core/plan";
import { aroundOf, deletionAt, emptyLinesAfter, codeOf, findSpot, hashOf, hasCode, makeCode, moveSpot, smallEdit, spaceAround, todoLine, writtenAt, type Code, type Deletion, type FileStyle, type Kept, type Spot } from "./core/spot";
import { indentOf, progress, suggest, type Progress, type Suggestion, type Target } from "./core/suggestion";

/** After an undo or a deletion, the other tools are asked when the student rests this long. */
const REST_MS = 300;
/** A list of words that comes this soon after a key opened by itself. */
const OWN_LIST_MS = 1_000;
const MAX_CODE = 8_000;
const KEEP_MS = 500;
/** Copilot is asked after this also when its draft is not ready. */
const READY_MS = 5_000;
/** One key, also when the editor adds the second bracket or quote. After a closing bracket or a space, the student indents. */
const ONE_KEY = /^(?:[^\s)\]}]|\(\)|\[\]|\{\}|""|''|``)$/u;

/** What the session knows about a place. */
interface PlaceState {
  /** A question comes first. */
  isHidden: boolean;
  isFinished: boolean;
  /** The code can be wrong now, so this extension is silent and Copilot starts from the draft. */
  isAdapted: boolean;
  /** From before a reload. */
  kept?: Kept;
}

interface Active extends PlaceState {
  place: Place;
  /** The real path of the file. */
  key: string;
  spot?: Spot;
  /** All code of the place, when the spot is only the part after what the student wrote. */
  whole?: Spot;
  /** How the code of that part was made. */
  made?: Pick<Kept, "base" | "hasTodo">;
  code?: Code;
  style?: string;
  /** The text that the spot belongs to. */
  text: string;
}

/** What happens after the text of a suggestion is in the file. */
interface Accepted {
  skips: number;
  adds: string;
}

/** A suggestion that the editor got. */
interface Shown {
  offset: number;
  insert: string;
  /** The text of the file behind it. */
  after: string;
}

/** Where things are at the place, for the marks and the cursor. */
export interface PlaceLines {
  cursor: vscode.Position;
  /** What the student wrote. */
  written: LineRange | undefined;
  old: LineRange | undefined;
}

/** The lines with the code of the student, as a place that changes them. */
export interface Theirs {
  code: string;
  at: { text: string; line: number };
  lines: number;
}

/** True while Tab deletes the lines of the place. */
const CAN_DELETE = "supercomplete.canDelete";

/**
 * Shows the code of the agent as a grey suggestion at the current place, and follows what the student does with it.
 * All text comes from a key of the student. The one thing that it writes is the indentation before the first key.
 */
export class Suggester implements vscode.Disposable {
  private active: Active | undefined;
  private provider: vscode.Disposable | undefined;
  private rest: NodeJS.Timeout | undefined;
  private keeping: NodeJS.Timeout | undefined;
  private soon: NodeJS.Timeout | undefined;
  /** Runs when no new cursor comes after an edit, for example after a deletion to the right. */
  private edited: NodeJS.Timeout | undefined;
  private lastEdit = Number.NEGATIVE_INFINITY;
  /** VS Code asks the other tools after typing. It does not after an undo and some deletions. A second question does no harm. */
  private isTyping = false;
  /** The last suggestion, and where it started. */
  private shown: Shown | undefined;
  /** What the agent knows about the code of the student, after its new code was refused. */
  private told: Theirs | undefined;
  private canDelete = false;
  /** There is no grey text for a deletion, so this says what Tab does. */
  private readonly hint = vscode.window.createTextEditorDecorationType({
    after: { color: new vscode.ThemeColor("editorGhostText.foreground"), margin: "0 0 0 2em" },
    rangeBehavior: vscode.DecorationRangeBehavior.ClosedClosed,
  });
  private readonly subscriptions: vscode.Disposable[];
  onFinished: (written: Written) => void = () => {};
  /** See `Kept`. It comes a moment after the last change. */
  onKept: (kept: Kept | undefined) => void = () => {};
  /** The student changed something at the place. */
  onEdited: () => void = () => {};
  /** The other tools must not be asked before this. */
  ready: () => Promise<void> = async () => {};

  constructor(private readonly extensionId: string) {
    this.subscriptions = [
      this.hint,
      vscode.commands.registerCommand("supercomplete.deleteLines", () => this.deleteLines()),
      vscode.window.onDidChangeVisibleTextEditors(() => this.offerDeletion()),
      vscode.workspace.onDidChangeTextDocument((event) => this.changed(event)),
      vscode.workspace.onDidOpenTextDocument((document) => {
        // A new file gets another document when the student saves it, and the first one becomes empty.
        if (this.active?.spot && this.isHere(document) && document.getText() !== this.active.text) {
          this.keep();
          this.find(document, true);
        }
      }),
      vscode.window.onDidChangeTextEditorSelection(({ textEditor, kind }) => {
        if (!this.isHere(textEditor.document)) return;
        this.offerDeletion();
        // After an edit, the cursor comes a moment later.
        if (this.edited) this.judge(textEditor.document);
        // The editor does not ask when the student comes back with the mouse or the arrows. In a new file that was just
        // saved, VS Code can set the cursor after we looked for a suggestion.
        else if (kind !== undefined || !this.shown) this.showSoon();
      }),
      vscode.window.onDidChangeActiveTextEditor((editor) => {
        this.offerDeletion();
        if (editor && this.isHere(editor.document)) this.showSoon();
      }),
      vscode.commands.registerCommand("supercomplete.accepted", (accepted: Accepted) => this.accepted(accepted)),
    ];
  }

  // ---- The place ----

  /** Another place, or new code for the same one. */
  set(place: Place | undefined, key = "", state: PlaceState = { isHidden: false, isFinished: false, isAdapted: false }): void {
    const old = this.active;
    if (!place || !hasCode(place)) {
      if (this.keeping) this.keep();
      this.active = undefined;
      this.provider?.dispose();
      this.provider = undefined;
      this.offerDeletion();
      return this.hide();
    }
    const document = old?.key === key ? this.document() : undefined;
    const theirs = old?.place.id === place.id && document ? this.theirs(document) : undefined;
    const isSameCode = old !== undefined && hasSameCode(old.place, place);
    // The code of the student stays the start of the place, also when the agent names another line for the rest.
    const goesOn = theirs !== undefined && place.where !== "delete" && (isSameCode || place.continues === true);
    // Before the first key, another line number is a correction: several lines can have the same text.
    const isMoved = theirs === undefined && old?.place.at?.line !== place.at?.line;
    const isSame = old?.place.id === place.id && old.key === key && old.spot && !isMoved && !(theirs && document && this.isAbout(theirs, place, document)) && (isAtSame(old.place, place) || goesOn);
    if (old?.place.id !== place.id) this.told = undefined;
    if (isSame && isSameCode && (goesOn || old.place.lines === place.lines)) {
      // The agent often sends the current place again with the next ones. The student can be in the middle of a Tab.
      // The editor keeps the grey text that shows now, also when it comes from the wrong side.
      if (state.isAdapted !== old.isAdapted) this.hide();
      Object.assign(old, { place, ...state });
      this.keep();
      this.offerDeletion();
      return state.isAdapted ? void this.askOthers() : this.showSoon();
    }
    clearTimeout(this.rest);
    this.active = { place, key, text: "", ...state };
    if (isSame && document && place.where !== "delete") this.continueFrom(old, document);
    this.register();
    clearTimeout(this.edited);
    this.edited = undefined;
    if (old?.place.id === place.id) {
      this.hide();
      this.showSoon();
    }
    // The cursor can be in the lines already, and then it does not move.
    const here = place.where === "delete" ? this.document() : undefined;
    if (here) this.find(here);
    this.offerDeletion();
  }

  // ---- New code for a place where the student wrote already ----

  /**
   * What the student has at the place, when the new code of the agent would come a second time beside it. The agent
   * then says if its code goes on after that, or changes it.
   */
  conflict(place: Place, key: string): Theirs | undefined {
    const { active, told } = this;
    const document = this.document();
    if (!active || !document || active.place.id !== place.id || active.key !== key || !hasCode(place) || place.where === "delete") return undefined;
    this.find(document);
    const theirs = this.theirs(document);
    if (!theirs || isUnchanged(active.place, place)) return undefined;
    // The student can take more of the old code while the agent prepares the answer to the last refusal.
    const isOutdated = told !== undefined && told.code !== theirs.code;
    const isGood = this.isAbout(theirs, place, document)
      ? !isOutdated || !isAt(told, place)
      : hasSameCode(active.place, place) || (place.continues && !isOutdated) || (isAtSame(active.place, place) && this.startOf(place, active, document)?.isWhole);
    this.told = isGood ? undefined : theirs;
    return this.told;
  }

  /** The lines at the place, when the student wrote something there. */
  private theirs(document: vscode.TextDocument): Theirs | undefined {
    const { spot, whole = spot, text } = this.active!;
    if (!whole || text !== document.getText()) return undefined;
    const { from, hasOld } = writtenAt(text, whole);
    const written = text.slice(from, whole.to);
    if (!written.trim()) return undefined;
    const start = hasOld ? whole.from : from + written.length - written.trimStart().length;
    let first = Math.max(0, document.positionAt(start).line - (whole.above ?? 0));
    // The cursor often waits on an empty line after the last block. With that line, the new code shows at the cursor.
    const end = document.positionAt(whole.to).line;
    const isEmptyEnd = whole.below || document.lineAt(end).isEmptyOrWhitespace;
    const last = Math.min(document.lineCount - 1, (isEmptyEnd ? end : document.positionAt(from + written.trimEnd().length).line) + (whole.below ?? 0));
    while (first < last && document.lineAt(first).isEmptyOrWhitespace) first++;
    const code = clean(document.getText(new vscode.Range(first, 0, last, Number.MAX_SAFE_INTEGER)));
    return { code: code.slice(0, MAX_CODE), at: { text: document.lineAt(first).text.trim(), line: first + 1 }, lines: last - first + 1 };
  }

  /** The agent wants to change or delete lines that the student wrote, and it knows them. */
  private isAbout(theirs: Theirs, place: Place, document: vscode.TextDocument): boolean {
    const { at, where } = place;
    if (!at || (where !== "replace" && where !== "delete") || isUnchanged(this.active!.place, place)) return false;
    const lines = document.getText().split(/\r?\n/);
    const line = findLine(lines, at.text, at.line - 1);
    // A line that only contains the text is not the one that the agent knows.
    if (line === undefined || lines[line]!.trim() !== at.text.trim() || line + 1 < theirs.at.line || line + 1 >= theirs.at.line + theirs.lines) return false;
    // The same place as before says nothing about the new lines, also when a new one has the text of the old one.
    const { place: old } = this.active!;
    const isOld = isAtSame(old, place) && old.at?.line === at.line && old.lines === place.lines;
    return !isOld || (line + 1 === theirs.at.line && place.lines === theirs.lines);
  }

  /** The code of a place at what the student wrote. `isWhole`: that is the start of the code. */
  private startOf(place: Place, { spot, whole = spot, text }: Active, document: vscode.TextDocument): { from: number; written: string; whole: Spot; code: Code; made: Pick<Kept, "base" | "hasTodo">; isWhole: boolean } | undefined {
    if (!whole || text !== document.getText()) return undefined;
    const { from, hasOld } = writtenAt(text, whole);
    const written = text.slice(from, whole.to);
    if (!written.trim()) return undefined;
    const first = document.lineAt(document.positionAt(from + written.length - written.trimStart().length).line).text;
    const style = this.styleOf(document);
    const made = { base: /^\s*/.exec(first)![0], hasTodo: false };
    const code = makeCode(place, made.base, style);
    const cursor = this.cursorIn(document);
    const at = cursor !== undefined && cursor >= from && cursor <= whole.to ? clean(written.slice(0, cursor - from)).length : undefined;
    const isStart = [code.target, code.short].some((t) => {
      if (!t) return false;
      const { state, names } = progress(t, clean(written), at);
      // The rest of the code can look like the start of it with other names.
      return state !== "different" && !(place.continues && (names.size > 0 || state === "unfinished"));
    });
    return { from, written, whole, code, made, isWhole: isStart && !hasOld && !whole.above && !whole.below };
  }

  /** VS Code prefers the provider that came last. So this one comes again at each place. */
  private register(): void {
    this.provider?.dispose();
    this.provider = vscode.languages.registerInlineCompletionItemProvider([{ scheme: "file" }, { scheme: "untitled" }], {
      provideInlineCompletionItems: (doc, position, context) => this.provide(doc, position, context),
    });
  }

  /** The agent sent other code for this place: all of it, or only what comes after the code of the student. */
  private continueFrom(old: Active, document: vscode.TextDocument): void {
    const active = this.active!;
    const start = this.startOf(active.place, old, document);
    if (!start) return;
    const { from, written, whole } = start;
    const { text } = old;
    const style = this.styleOf(document);
    active.text = text;
    active.style = JSON.stringify(style);
    if (start.isWhole) {
      active.spot = whole;
      active.code = start.code;
      active.made = start.made;
      return this.keep();
    }
    const cursor = this.cursorIn(document);
    const at = cursor !== undefined && cursor >= from && cursor <= whole.to ? cursor : from + written.trimEnd().length;
    const { line: lineNumber, character } = document.positionAt(at);
    const line = document.lineAt(lineNumber);
    const isEmpty = line.isEmptyOrWhitespace;
    const base = isEmpty ? line.text.slice(0, character) : spaceAround(line.text, "after", style);
    const { todo, code } = active.place;
    const hasTodo = todo !== "" && code.trim() !== "" && written.includes(todoLine(todo, style.language));
    active.made = { base, hasTodo };
    active.code = makeCode({ todo: hasTodo ? "" : todo, code }, base, style);
    active.whole = whole;
    const next: Spot = { from: isEmpty ? at - character : at, to: whole.to, old: "", needsBreak: !isEmpty, endsFile: false, emptyAfter: emptyLinesAfter(active.place.code) };
    // Brackets behind the cursor count only if the new code has them too.
    const before = clean(text.slice(next.from, at));
    const hasEnd = suggest(active.code.target, before, clean(text.slice(at, whole.to)), aroundOf(text, next, false), "block") !== undefined;
    active.spot = hasEnd ? next : { ...next, to: at };
    this.keep();
  }

  /** A reload can come at any time, and an edit at each key. */
  private keepSoon(): void {
    clearTimeout(this.keeping);
    this.keeping = setTimeout(() => this.keep(), KEEP_MS);
  }

  private keep(): void {
    clearTimeout(this.keeping);
    this.keeping = undefined;
    const { active } = this;
    if (!active?.spot || !active.made) return;
    const { spot, whole, made, text } = active;
    // Before the first key, the text shows the place. A new file is empty for a moment when the student saves it.
    if (active.place.where !== "delete" && !text.slice(writtenAt(text, whole ?? spot).from, (whole ?? spot).to).trim()) return;
    active.kept = { hash: hashOf(text), spot, ...(whole && { whole }), base: made.base, hasTodo: made.hasTodo };
    // It has the old lines, and the content of a file with secrets must not go into the session folder.
    this.onKept(looksSecret(active.place.file) ? undefined : active.kept);
  }

  /** The student answered the question, or wants to see the code without an answer. */
  reveal(): void {
    if (!this.active?.isHidden) return;
    this.active.isHidden = false;
    this.offerDeletion();
    this.arrive();
  }

  /** Finds the place in the file. The rest of the class works only after that. */
  private find(document: vscode.TextDocument, isAgain = false): void {
    const { active } = this;
    if (!active || (active.spot && !isAgain)) return;
    // The lines are gone. Other lines with the same text must stay.
    if (active.place.where === "delete" && active.isFinished) return;
    const style = this.styleOf(document);
    active.text = document.getText();
    const { kept, place } = active;
    if (kept?.hash === hashOf(active.text)) {
      active.spot = kept.spot;
      active.whole = kept.whole;
      active.made = kept;
      active.code = place.where === "delete" ? undefined : codeOf(place, kept, style);
      active.style = JSON.stringify(style);
      return void this.checkFinished(document);
    }
    // The rest of some code or the lines of a deletion can be anywhere now. Without certainty, nothing shows.
    active.spot = undefined;
    const found = this.isUncertain ? undefined : findSpot(active.text, place, style);
    active.spot = found?.spot;
    active.code = found?.code;
    active.made = { base: found?.base ?? "", hasTodo: false };
    active.style = JSON.stringify(style);
    active.whole = undefined;
    this.keepSoon();
    // The code can be there already, for example after the student opens the session again.
    this.checkFinished(document);
  }

  private checkFinished(document: vscode.TextDocument): Progress["state"] {
    const active = this.active!;
    const { state } = this.progress(document);
    if (state === "complete" && !active.isFinished) {
      active.isFinished = true;
      this.onFinished(this.written());
    }
    return state;
  }

  private keyOf(document: vscode.TextDocument): string {
    return realPathOr(document.uri.fsPath);
  }

  private isHere(document: vscode.TextDocument): boolean {
    const { active } = this;
    return active !== undefined && (document.uri.scheme === "file" || document.uri.scheme === "untitled") && this.keyOf(document) === active.key;
  }

  private document(): vscode.TextDocument | undefined {
    const all = vscode.workspace.textDocuments.filter((d) => !d.isClosed && this.isHere(d));
    return all.find((d) => d.uri.scheme === "file") ?? all[0];
  }

  private cursorIn(document: vscode.TextDocument): number | undefined {
    const editor = vscode.window.activeTextEditor;
    return editor?.document === document ? document.offsetAt(editor.selection.active) : undefined;
  }

  private styleOf(document: vscode.TextDocument): FileStyle {
    const editor = vscode.window.visibleTextEditors.find((e) => e.document === document);
    // A file without indentation does not show the style of the project, but the code of the agent does.
    const own = /^[^\S\r\n]+\S/m.test(document.getText()) ? undefined : indentOf(this.active?.place.code ?? "");
    if (own) {
      // The next line that the student writes gets the same indentation. No setting changes.
      if (editor && (editor.options.insertSpaces === own.tabs || editor.options.tabSize !== own.size)) {
        editor.options = { insertSpaces: !own.tabs, tabSize: own.size, indentSize: "tabSize" };
      }
      return { ...own, language: document.languageId };
    }
    const { insertSpaces, tabSize } = editor?.options ?? {};
    return { tabs: insertSpaces === false, size: typeof tabSize === "number" ? tabSize : 4, language: document.languageId };
  }

  /** Where the cursor goes, and which lines get a mark. */
  linesIn(document: vscode.TextDocument, place: Place): PlaceLines | undefined {
    if (this.active?.place.id !== place.id || !this.isHere(document)) return undefined;
    this.find(document);
    const { whole, spot = whole, text } = this.active;
    if (!spot) return undefined;
    const lines = (start: number, end: number): LineRange => ({ from: document.positionAt(start).line, to: document.positionAt(end).line });
    if (this.active.place.where === "delete") {
      const { state, from, to } = deletionAt(text, spot);
      const isOffered = this.deletion !== undefined;
      return { cursor: document.positionAt(to), written: state !== "all" && !isOffered ? lines(from, to) : undefined, old: isOffered ? lines(from, to) : undefined };
    }
    const { from, hasOld } = writtenAt(text, whole ?? spot);
    const written = text.slice(from, spot.to);
    const start = from + written.length - written.trimStart().length;
    return {
      cursor: document.positionAt(spot.to),
      written: written.trim() ? lines(start, start + written.trim().length) : undefined,
      old: hasOld ? lines(spot.from, from) : undefined,
    };
  }

  // ---- A deletion ----

  /** The lines that Tab deletes. */
  private get deletion(): Deletion | undefined {
    const { active } = this;
    if (!active?.spot || active.place.where !== "delete" || active.isHidden) return undefined;
    const found = deletionAt(active.text, active.spot);
    return found.state === "nothing" || found.state === "part" ? found : undefined;
  }

  /** The deletion for the cursor of this editor. Its lines are complete. */
  private deletionIn(editor: vscode.TextEditor | undefined): vscode.Range | undefined {
    const { deletion } = this;
    if (!deletion || !editor?.selection.isEmpty || !this.isHere(editor.document) || editor.document.getText() !== this.active!.text) return undefined;
    const { document, selection } = editor;
    const first = document.positionAt(deletion.from).line;
    const last = document.positionAt(deletion.to).line;
    return selection.active.line >= first && selection.active.line <= last ? new vscode.Range(first, 0, last, document.lineAt(last).text.length) : undefined;
  }

  /** Tab deletes the lines only while the cursor is in them. The hint is there at the same time. */
  private offerDeletion(): void {
    const active = vscode.window.activeTextEditor;
    const found = this.deletionIn(active);
    if (!found && !this.canDelete) return;
    for (const editor of vscode.window.visibleTextEditors) {
      const contentText = found?.isSingleLine ? "Tab deletes this line" : "Tab deletes these lines";
      editor.setDecorations(this.hint, found && editor === active ? [{ range: new vscode.Range(found.end, found.end), renderOptions: { after: { contentText } } }] : []);
    }
    if ((found !== undefined) === this.canDelete) return;
    this.canDelete = found !== undefined;
    void vscode.commands.executeCommand("setContext", CAN_DELETE, this.canDelete);
  }

  /** The student pressed Tab. One undo brings the lines back. */
  private async deleteLines(): Promise<void> {
    const editor = vscode.window.activeTextEditor;
    const lines = this.deletionIn(editor);
    // The key came before the editor knew that the lines are gone.
    if (!editor || !lines) return void vscode.commands.executeCommand("tab");
    const { document } = editor;
    const isAtEnd = lines.end.line === document.lineCount - 1;
    const range = !isAtEnd
      ? new vscode.Range(lines.start, new vscode.Position(lines.end.line + 1, 0))
      : lines.start.line > 0
        ? new vscode.Range(document.lineAt(lines.start.line - 1).range.end, lines.end)
        : lines;
    await editor.edit((edit) => edit.delete(range));
  }

  // ---- The suggestion ----

  private provide(document: vscode.TextDocument, position: vscode.Position, context: vscode.InlineCompletionContext): vscode.InlineCompletionItem[] {
    const found = this.suggestionAt(document, document.offsetAt(position));
    if (!found) return [];
    if (context.selectedCompletionInfo && performance.now() - this.lastEdit < OWN_LIST_MS) {
      // The list of words opened by itself. No grey text shows beside it, and Tab would take a word from it.
      void vscode.commands.executeCommand("hideSuggestWidget").then(() => this.show());
      return [];
    }
    // When the student opened the list, the suggestion must start with the chosen entry.
    const start = context.selectedCompletionInfo?.range.start ?? position;
    const typed = document.getText(new vscode.Range(start, position));
    const range = new vscode.Range(start, position.translate(0, found.replaces));
    // At the start of a line, the editor moves a text that ends with a line break to the line above, and then it does
    // not show. So these line breaks come with the command, in the same undo step.
    const isMoved = position.character === 0 && position.line > 0 && !found.insert.startsWith("\n");
    const adds = isMoved ? /\n*$/.exec(found.insert)![0] : "";
    const insert = found.insert.slice(0, found.insert.length - adds.length);
    const accepted: Accepted = { skips: found.skips, adds };
    return [new vscode.InlineCompletionItem(typed + insert, range, { command: "supercomplete.accepted", title: "", arguments: [accepted] })];
  }

  private suggestionAt(document: vscode.TextDocument, offset: number): Suggestion | undefined {
    const { active } = this;
    if (!active || active.isHidden || active.isAdapted || !this.isHere(document)) return undefined;
    this.find(document);
    this.fitStyle(document);
    const { spot, code } = active;
    const text = document.getText();
    // The event about the last change comes in a moment. Then the editor asks again.
    if (!spot || !code || text !== active.text) return undefined;
    const { from, hasOld } = writtenAt(text, spot);
    if (offset < from || offset > spot.to) return undefined;
    const before = clean(text.slice(from, offset));
    // Without Enter first, the code would go on the line of other code.
    if (spot.needsBreak && before.trim() && !/^\s*\n/.test(before) && lineBefore(text, from).trim()) return undefined;
    const after = clean(text.slice(offset, spot.to));
    const mode = vscode.workspace.getConfiguration("supercomplete", document).get("suggest") === "line" ? "line" : "block";
    const around = aroundOf(text, spot, hasOld);
    const found = this.targets().reduce<Suggestion | undefined>((s, target) => s ?? suggest(target, before, after, around, mode), undefined);
    return found?.insert ? found : undefined;
  }

  private targets(): Target[] {
    const { code } = this.active!;
    return code ? [code.target, ...(code.short ? [code.short] : [])] : [];
  }

  /** VS Code finds the language and the indentation of a file a moment after it opens. */
  private fitStyle(document: vscode.TextDocument): void {
    const active = this.active!;
    if (!active.spot || active.whole || active.place.where === "delete" || active.text.slice(writtenAt(active.text, active.spot).from, active.spot.to).trim() || JSON.stringify(this.styleOf(document)) === active.style) return;
    this.find(document, true);
  }

  /** Runs after the student accepted a suggestion. The edit belongs to the same key, so one undo takes back both. */
  private async accepted({ skips, adds }: Accepted): Promise<void> {
    const editor = vscode.window.activeTextEditor;
    const { active } = this;
    this.shown = undefined;
    if (!editor || !active?.spot || !this.isHere(editor.document)) return;
    const { document } = editor;
    const text = document.getText();
    const { from, hasOld } = writtenAt(text, active.spot);
    if (hasOld && text.slice(from, active.spot.to).trim()) {
      const end = from + /^\r?\n/.exec(text.slice(from, from + 2))![0].length;
      const old = new vscode.Range(document.positionAt(active.spot.from), document.positionAt(end));
      await editor.edit((edit) => edit.delete(old), { undoStopBefore: false, undoStopAfter: true });
    } else if (adds) {
      await editor.edit((edit) => edit.insert(editor.selection.active, adds), { undoStopBefore: false, undoStopAfter: true });
    } else if (skips > 0) {
      const offset = document.offsetAt(editor.selection.active);
      const position = document.positionAt(offset + rawLength(text.slice(offset), skips));
      editor.selection = new vscode.Selection(position, position);
    }
    this.show();
  }

  private showSoon(): void {
    clearTimeout(this.soon);
    this.soon = setTimeout(() => this.show(), 0);
  }

  /** The editor came to the place, or the code of the place can show now. */
  arrive(): void {
    if (this.active?.isAdapted) void this.askOthers();
    else this.show();
  }

  /** Asks the other tools, as VS Code does after typing. */
  private async askOthers(): Promise<void> {
    const { active } = this;
    await inTime(this.ready(), READY_MS);
    const editor = vscode.window.activeTextEditor;
    if (!active || active !== this.active || active.isHidden || !editor?.selection.isEmpty || !this.isHere(editor.document)) return;
    await vscode.commands.executeCommand("editor.action.inlineSuggest.trigger", { explicit: false });
  }

  /** Asks the editor to show the suggestion now, only from this extension. False means that there is none at the cursor. */
  show(): boolean {
    const editor = vscode.window.activeTextEditor;
    if (!editor || !this.active || !this.isHere(editor.document) || !editor.selection.isEmpty) return false;
    const { document, selection } = editor;
    const offset = document.offsetAt(selection.active);
    const found = this.suggestionAt(document, offset);
    // The student typed on, but the last suggestion does not go on in this one, for example after Enter between
    // brackets. With "explicit", the editor keeps the last one in front, although its text cannot show any more.
    // Without it, the editor asks again only if the provider is a new one.
    const { shown } = this;
    const text = document.getText();
    const explicit = !found || !shown || offset < shown.offset || continues(shown, text, offset, found.insert);
    if (!explicit) this.register();
    this.shown = found && { offset, insert: found.insert, after: text.slice(offset) };
    if (found) void vscode.commands.executeCommand("editor.action.inlineSuggest.trigger", { providerId: `${this.extensionId}:*`, explicit });
    return found !== undefined;
  }

  private hide(): void {
    this.shown = undefined;
    void vscode.commands.executeCommand("editor.action.inlineSuggest.hide");
  }

  // ---- What the student does with it ----

  private changed({ document, contentChanges, reason }: vscode.TextDocumentChangeEvent): void {
    const { active } = this;
    if (!active?.spot || contentChanges.length === 0 || document !== this.document()) return;
    let isAtSpot = false;
    // The changes come from the end of the file to its start, so the offsets stay right.
    for (const { rangeOffset, rangeLength, text } of [...contentChanges].sort((a, b) => b.rangeOffset - a.rangeOffset)) {
      const edit = smallEdit(active.text, rangeOffset, rangeLength, text);
      const next = moveSpot(active.spot, edit);
      isAtSpot ||= edit.offset <= active.spot.to && edit.offset + edit.removed >= active.spot.from;
      active.spot = next;
      if (active.whole) active.whole = moveSpot(active.whole, edit);
    }
    active.text = document.getText();
    this.offerDeletion();
    this.keepSoon();
    if (!isAtSpot) return;
    this.lastEdit = performance.now();
    this.isTyping = reason === undefined && contentChanges.some((c) => c.text !== "");
    clearTimeout(this.rest);
    clearTimeout(this.edited);
    this.edited = setTimeout(() => this.judge(document), 50);
    if (reason === undefined && contentChanges.length === 1) void this.indent(document, contentChanges[0]!);
  }

  /**
   * The cursor waits at the start of an empty line, and Tab takes the grey text. So the first key of the student gets the
   * indentation of the place, as after Enter. It is in the undo step of that key.
   */
  private async indent(document: vscode.TextDocument, { range, rangeLength, text: typed }: vscode.TextDocumentContentChangeEvent): Promise<void> {
    const { active } = this;
    const { line, character } = range.start;
    const editor = vscode.window.activeTextEditor;
    if (!active?.spot || !active.code || editor?.document !== document || rangeLength > 0 || character > 0 || !ONE_KEY.test(typed)) return;
    const isFirst = document.lineAt(line).text === typed && active.text.slice(writtenAt(active.text, active.spot).from, active.spot.to).trim() === typed;
    const space = /^([^\S\n]*)\S/m.exec(active.code.target.text)?.[1];
    if (!isFirst || !space || vscode.workspace.getConfiguration("editor", document).get("autoIndent") === "none") return;
    // VS Code refuses the edit when another key came in between.
    for (let i = 0; i < 20 && active === this.active && line < document.lineCount && document.lineAt(line).text.startsWith(typed[0]!); i++) {
      const isDone = await editor.edit((edit) => edit.insert(new vscode.Position(line, 0), space), { undoStopBefore: false, undoStopAfter: false }).then((ok) => ok, () => true);
      if (isDone) return;
    }
  }

  /** Looks at the code after an edit. */
  private judge(document: vscode.TextDocument): void {
    clearTimeout(this.edited);
    this.edited = undefined;
    if (!this.active?.spot || !this.isHere(document)) return;
    const { spot, whole, text } = this.active;
    const line = lineBefore(text, spot.from);
    // The student deleted the line that the code came after. Then the code goes on this line.
    if (whole && spot.needsBreak && !line.trim()) this.active.spot = { ...spot, from: spot.from - line.length, needsBreak: false };
    const state = this.checkFinished(document);
    if (this.active.isAdapted || state === "different") {
      if (!this.isTyping) this.rest = setTimeout(() => this.askOthers(), REST_MS);
      // After typing, the editor asks every extension, and the last one that came can win.
    } else if (state !== "complete") this.showSoon();
    this.onEdited();
  }

  private progress(document = this.document()): Progress {
    const { active } = this;
    if (active?.spot && active.place.where === "delete") {
      const { state } = deletionAt(active.text, active.spot);
      return { state: state === "nothing" ? "empty" : state === "all" ? "complete" : state === "part" ? "fits" : "different", names: new Map(), left: "" };
    }
    if (!active?.spot || !active.code) return { state: "empty", names: new Map(), left: "" };
    const { from, hasOld } = writtenAt(active.text, active.spot);
    const written = active.text.slice(from, active.spot.to);
    const cursor = document && this.cursorIn(document);
    const at = cursor !== undefined && cursor >= from && cursor <= active.spot.to ? clean(written.slice(0, cursor - from)).length : undefined;
    const all = this.targets().map((target) => progress(target, clean(written), at));
    const best = all.find((p) => p.state !== "different") ?? all[0]!;
    return best.state === "complete" && hasOld ? { ...best, state: "fits" } : best;
  }

  /** Undefined when the place has no code. */
  written(): Written {
    const { active } = this;
    if (!active) return { written: "nothing" };
    const { state, names, left } = this.progress();
    const renamed = names.size > 0 ? { names: Object.fromEntries(names) } : {};
    if (state === "empty") return { written: "nothing" };
    if (state === "complete") return { written: "all", ...renamed };
    const { spot, whole = spot, text } = active;
    const code = whole ? clean(text.slice(writtenAt(text, whole).from, whole.to)).replace(/^\n+|\s+$/g, "") : "";
    return { written: state === "different" ? "other" : "part", code: code.slice(0, MAX_CODE), ...(left && { expected: left.slice(0, MAX_CODE) }), ...renamed };
  }

  /** The code of the agent goes on from what is at the place. */
  get canShow(): boolean {
    return this.active?.spot !== undefined && this.progress().state !== "different";
  }

  /** The file changed in the meantime, and the text cannot show where the student was. */
  get isUncertain(): boolean {
    const { kept, place, spot } = this.active ?? {};
    return !spot && kept !== undefined && (kept.whole !== undefined || place?.where === "delete");
  }

  /** The file is open, and the line of the place is not there. */
  get isLost(): boolean {
    const document = this.document();
    if (document) this.find(document);
    return document !== undefined && this.active !== undefined && !this.active.spot;
  }

  dispose(): void {
    if (this.keeping) this.keep();
    clearTimeout(this.rest);
    clearTimeout(this.soon);
    clearTimeout(this.edited);
    this.provider?.dispose();
    if (this.canDelete) void vscode.commands.executeCommand("setContext", CAN_DELETE, false);
    vscode.Disposable.from(...this.subscriptions).dispose();
  }
}

const hasSameCode = (a: Place, b: Place): boolean => a.code === b.code && a.todo === b.todo;

/** The agent often sends the current place again with the next ones. */
const isUnchanged = (a: Place, b: Place): boolean => isAtSame(a, b) && hasSameCode(a, b) && a.lines === b.lines;

const isAtSame = (a: Place, b: Place): boolean => a.at?.text === b.at?.text && a.where === b.where;

const isAt = ({ at, lines }: Theirs, place: Place): boolean => place.at?.text === at.text && place.at.line === at.line && place.lines === lines;

const clean = (text: string): string => text.replace(/\r\n/g, "\n");

/**
 * True when the student typed the start of the last suggestion, and this one is the rest of it. After Enter between brackets,
 * the text behind the cursor is another one.
 */
function continues(last: Shown, text: string, offset: number, insert: string): boolean {
  return clean(text.slice(last.offset, offset)) + insert === last.insert && text.slice(offset) === last.after;
}

const lineBefore = (text: string, offset: number): string => text.slice(text.lastIndexOf("\n", offset - 1) + 1, offset);

/** The length in the file of so many characters, when a line break counts as one. */
function rawLength(text: string, length: number): number {
  let i = 0;
  for (let count = 0; count < length; count++) i += text.startsWith("\r\n", i) ? 2 : 1;
  return i;
}
