import * as vscode from "vscode";
import type { Written } from "./core/adapt";
import type { LineRange } from "./core/anchor";
import { realPathOr } from "./core/paths";
import type { Place } from "./core/plan";
import { aroundOf, emptyLinesAfter, findSpot, makeCode, moveSpot, smallEdit, spaceAround, writtenAt, type Code, type FileStyle, type Spot } from "./core/spot";
import { fit, indentOf, progress, suggest, type Progress, type Suggestion, type Target } from "./core/suggestion";

/** After an undo or a deletion, the other tools are asked when the student rests this long. */
const REST_MS = 300;
/** A list of words that comes this soon after a key opened by itself. */
const OWN_LIST_MS = 1_000;
const MAX_CODE = 8_000;
/** One key, also when the editor adds the second bracket or quote. After a closing bracket or a space, the student indents. */
const ONE_KEY = /^(?:[^\s)\]}]|\(\)|\[\]|\{\}|""|''|``)$/u;

/** What the session knows about a place. */
interface PlaceState {
  /** A question comes first. */
  isHidden: boolean;
  isFinished: boolean;
  /** The code can be wrong now, so this extension is silent and Copilot starts from the draft. */
  isAdapted: boolean;
}

interface Active extends PlaceState {
  place: Place;
  /** The real path of the file. */
  key: string;
  spot?: Spot;
  /** All code of the place, when the spot is only the part after what the student wrote. */
  whole?: Spot;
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

/**
 * Shows the code of the agent as a grey suggestion at the current place, and follows what the student does with it.
 * All text comes from a key of the student. The one thing that it writes is the indentation before the first key.
 */
export class Suggester implements vscode.Disposable {
  private active: Active | undefined;
  private provider: vscode.Disposable | undefined;
  private rest: NodeJS.Timeout | undefined;
  private soon: NodeJS.Timeout | undefined;
  /** Runs when no new cursor comes after an edit, for example after a deletion to the right. */
  private edited: NodeJS.Timeout | undefined;
  private lastEdit = Number.NEGATIVE_INFINITY;
  /** VS Code asks the other tools after typing. It does not after an undo and some deletions. A second question does no harm. */
  private isTyping = false;
  /** The last suggestion, and where it started. */
  private shown: Shown | undefined;
  private readonly subscriptions: vscode.Disposable[];
  onFinished: (written: Written) => void = () => {};
  /** The student changed something at the place. */
  onEdited: () => void = () => {};
  /** The other tools must not be asked before this. */
  ready: () => Promise<void> = async () => {};

  constructor(private readonly extensionId: string) {
    this.subscriptions = [
      vscode.workspace.onDidChangeTextDocument((event) => this.changed(event)),
      vscode.workspace.onDidOpenTextDocument((document) => {
        // A new file gets another document when the student saves it, and the first one becomes empty.
        if (this.active?.spot && this.isHere(document) && document.getText() !== this.active.text) this.find(document, true);
      }),
      vscode.window.onDidChangeTextEditorSelection(({ textEditor, kind }) => {
        if (!this.isHere(textEditor.document)) return;
        // After an edit, the cursor comes a moment later.
        if (this.edited) this.judge(textEditor.document);
        // The editor does not ask when the student comes back with the mouse or the arrows.
        else if (kind !== undefined) this.showSoon();
      }),
      vscode.window.onDidChangeActiveTextEditor((editor) => {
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
      this.active = undefined;
      this.provider?.dispose();
      this.provider = undefined;
      return this.hide();
    }
    const isSame = old?.place.id === place.id && old.key === key && old.spot && old.place.at?.text === place.at?.text && old.place.where === place.where;
    if (isSame && old.place.code === place.code && old.place.todo === place.todo && old.place.lines === place.lines) {
      // The agent often sends the current place again with the next ones. The student can be in the middle of a Tab.
      // The editor keeps the grey text that shows now, also when it comes from the wrong side.
      if (state.isAdapted !== old.isAdapted) this.hide();
      Object.assign(old, { place, ...state });
      return state.isAdapted ? void this.askOthers() : this.showSoon();
    }
    clearTimeout(this.rest);
    this.active = { place, key, text: "", ...state };
    const document = this.document();
    if (isSame && document) this.continueFrom(old, document);
    this.register();
    clearTimeout(this.edited);
    this.edited = undefined;
    if (isSame) {
      this.hide();
      this.showSoon();
    }
  }

  /** VS Code prefers the provider that came last. So this one comes again at each place. */
  private register(): void {
    this.provider?.dispose();
    this.provider = vscode.languages.registerInlineCompletionItemProvider([{ scheme: "file" }, { scheme: "untitled" }], {
      provideInlineCompletionItems: (doc, position, context) => this.provide(doc, position, context),
    });
  }

  /** The agent sent other code for this place: all of it, or only what comes after the code of the student. */
  private continueFrom({ spot, whole = spot, text }: Active, document: vscode.TextDocument): void {
    const active = this.active!;
    if (!spot || !whole || text !== document.getText()) return;
    const { from, hasOld } = writtenAt(text, whole);
    const written = text.slice(from, whole.to);
    if (!written.trim()) return;
    const style = this.styleOf(document);
    active.text = text;
    active.style = JSON.stringify(style);
    const first = document.lineAt(document.positionAt(from + written.length - written.trimStart().length).line).text;
    const complete = makeCode(active.place, /^\s*/.exec(first)![0], style);
    if (!hasOld && [complete.target, complete.short].some((t) => t && fit(t, clean(written)).ok)) {
      active.spot = whole;
      active.code = complete;
      return;
    }
    const cursor = this.cursorIn(document);
    const at = cursor !== undefined && cursor >= from && cursor <= whole.to ? cursor : from + written.trimEnd().length;
    const { line: lineNumber, character } = document.positionAt(at);
    const line = document.lineAt(lineNumber);
    const isEmpty = line.isEmptyOrWhitespace;
    const base = isEmpty ? line.text.slice(0, character) : spaceAround(line.text, "after", style);
    active.code = makeCode(active.place, base, style);
    active.whole = whole;
    const next: Spot = { from: isEmpty ? at - character : at, to: whole.to, old: "", needsBreak: !isEmpty, endsFile: false, emptyAfter: emptyLinesAfter(active.place.code) };
    // Brackets behind the cursor count only if the new code has them too.
    const before = clean(text.slice(next.from, at));
    const hasEnd = suggest(active.code.target, before, clean(text.slice(at, whole.to)), aroundOf(text, next, false), "block") !== undefined;
    active.spot = hasEnd ? next : { ...next, to: at };
  }

  /** The student answered the question, or wants to see the code without an answer. */
  reveal(): void {
    if (!this.active?.isHidden) return;
    this.active.isHidden = false;
    this.arrive();
  }

  /** Finds the place in the file. The rest of the class works only after that. */
  private find(document: vscode.TextDocument, isAgain = false): void {
    const { active } = this;
    if (!active || (active.spot && !isAgain)) return;
    const style = this.styleOf(document);
    active.text = document.getText();
    const found = findSpot(active.text, active.place, style);
    active.spot = found?.spot;
    active.code = found?.code;
    active.style = JSON.stringify(style);
    active.whole = undefined;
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
    const { from, hasOld } = writtenAt(text, whole ?? spot);
    const lines = (start: number, end: number): LineRange => ({ from: document.positionAt(start).line, to: document.positionAt(end).line });
    const written = text.slice(from, spot.to);
    const start = from + written.length - written.trimStart().length;
    return {
      cursor: document.positionAt(spot.to),
      written: written.trim() ? lines(start, start + written.trim().length) : undefined,
      old: hasOld ? lines(spot.from, from) : undefined,
    };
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
    if (!active.spot || active.whole || active.text.slice(writtenAt(active.text, active.spot).from, active.spot.to).trim() || JSON.stringify(this.styleOf(document)) === active.style) return;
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
    await this.ready();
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
    return { written: state === "different" ? "other" : "part", code: code.slice(0, MAX_CODE), expected: left.slice(0, MAX_CODE), ...renamed };
  }

  /** The code of the agent goes on from what is at the place. */
  get canShow(): boolean {
    return this.active?.spot !== undefined && this.progress().state !== "different";
  }

  /** The file is open, and the line of the place is not there. */
  get isLost(): boolean {
    const document = this.document();
    if (document) this.find(document);
    return document !== undefined && this.active !== undefined && !this.active.spot;
  }

  dispose(): void {
    clearTimeout(this.rest);
    clearTimeout(this.soon);
    clearTimeout(this.edited);
    this.provider?.dispose();
    vscode.Disposable.from(...this.subscriptions).dispose();
  }
}

export const hasCode = ({ code, todo }: Place): boolean => code.trim() !== "" || todo !== "";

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
