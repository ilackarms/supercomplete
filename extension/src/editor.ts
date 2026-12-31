import * as fs from "node:fs";
import * as vscode from "vscode";
import { findLine, shiftMark, type LineEdit, type LineRange } from "./core/anchor";
import type { ChangedFile } from "./core/changes";
import { diffLines } from "./core/diff";
import { fileAt, fileIn, nameOf, type Problem, type RepoFile, type Screen } from "./core/files";
import { realPathOr } from "./core/paths";
import type { Place } from "./core/plan";
import type { Repo } from "./core/sessionFolder";
import type { PlaceLines } from "./suggest";

/** The student moved the cursor or clicked in the text this short time ago, so they are at work there. */
const HANDS_MS = 4_000;

interface Mark {
  key: string;
  place: Place;
  range: LineRange;
  old?: LineRange;
  /** The lines of a deletion are gone, and the other lines have no part in it. */
  isGone?: boolean;
}

/** Follows what the student sees and changes in the editor, and marks lines for the agent. It never changes a file. */
export class Editor implements vscode.Disposable {
  /** The text of each file that the agent knows. */
  private readonly known = new Map<string, { file: RepoFile; text: string }>();
  private readonly decoration = vscode.window.createTextEditorDecorationType({
    isWholeLine: true,
    backgroundColor: new vscode.ThemeColor("supercomplete.markBackground"),
    borderColor: new vscode.ThemeColor("supercomplete.markBorder"),
    borderStyle: "solid",
    borderWidth: "0 0 0 3px",
    overviewRulerColor: new vscode.ThemeColor("supercomplete.markBorder"),
    overviewRulerLane: vscode.OverviewRulerLane.Center,
  });
  /** Lines that go away when the student accepts the new ones. */
  private readonly oldLines = vscode.window.createTextEditorDecorationType({
    isWholeLine: true,
    backgroundColor: new vscode.ThemeColor("diffEditor.removedLineBackground"),
    textDecoration: "line-through",
    opacity: "0.65",
  });
  private marked: Mark | undefined;
  private readonly subscriptions: vscode.Disposable[] = [this.decoration, this.oldLines];
  private lastTyped = Number.NEGATIVE_INFINITY;
  private lastTouched = Number.NEGATIVE_INFINITY;
  private lastElsewhere = 0;
  private opening = 0;

  /** `linesAt` knows where the code of a place goes. It has no answer for a place without code. */
  constructor(
    private readonly repos: readonly Repo[],
    private readonly linesAt: (document: vscode.TextDocument, place: Place) => PlaceLines | undefined,
  ) {
    for (const document of vscode.workspace.textDocuments) this.remember(document);
    this.subscriptions.push(
      vscode.workspace.onDidOpenTextDocument((document) => this.remember(document)),
      vscode.workspace.onDidChangeTextDocument((event) => this.changed(event)),
      vscode.window.onDidChangeVisibleTextEditors(() => this.drawMark()),
      vscode.window.onDidChangeActiveTextEditor((editor) => {
        if (editor && this.opening === 0) this.touched();
      }),
      vscode.window.onDidChangeTextEditorSelection((event) => {
        // An extension that moves the cursor gives no kind.
        if (event.kind !== undefined && event.textEditor === vscode.window.activeTextEditor) this.touched();
      }),
    );
  }

  private touched(): void {
    this.lastTouched = performance.now();
  }

  /** The student writes code, so the view and the keyboard must stay where they are. */
  get isBusy(): boolean {
    if (!vscode.window.activeTextEditor) return false;
    return this.lastTyped > this.lastElsewhere || (this.lastTouched > this.lastElsewhere && performance.now() - this.lastTouched < HANDS_MS);
  }

  /** The student clicked in the panel or wrote there. */
  studentIsElsewhere(): void {
    this.lastElsewhere = performance.now();
  }

  // ---- What the student changed ----

  private fileOf(document: vscode.TextDocument): RepoFile | undefined {
    if (document.uri.scheme !== "file" && document.uri.scheme !== "untitled") return undefined;
    return document.uri.path.startsWith("/") ? fileAt(this.repos, document.uri.fsPath) : undefined;
  }

  private keyOf(document: vscode.TextDocument): string {
    return realPathOr(document.uri.fsPath);
  }

  private remember(document: vscode.TextDocument): void {
    const key = this.keyOf(document);
    if (this.known.has(key)) return;
    const file = this.fileOf(document);
    if (file) this.known.set(key, { file, text: document.getText() });
  }

  private changed({ document, contentChanges }: vscode.TextDocumentChangeEvent): void {
    if (contentChanges.length === 0) return;
    const key = this.keyOf(document);
    if (this.marked?.key === key) {
      if (this.linesAt(document, this.marked.place)) this.setMark(this.markOf(this.marked.place, key));
      else this.moveMark(contentChanges);
    }
    if (!this.known.has(key) || document !== vscode.window.activeTextEditor?.document) return;
    this.lastTyped = performance.now();
  }

  /** Undefined when the file is not open. */
  languageOf(file: RepoFile): string | undefined {
    return this.open(realPathOr(file.full))?.languageId;
  }

  /** The student looks at this file, or did before the panel got the keyboard. */
  isInFront(file: RepoFile): boolean {
    const editor = vscode.window.activeTextEditor;
    return editor !== undefined && this.keyOf(editor.document) === realPathOr(file.full);
  }

  private open(key: string): vscode.TextDocument | undefined {
    return vscode.workspace.textDocuments.find((d) => !d.isClosed && (d.uri.scheme === "file" || d.uri.scheme === "untitled") && this.keyOf(d) === key);
  }

  private textNow(key: string): string {
    const document = this.open(key);
    if (document) return document.getText();
    try {
      return fs.readFileSync(key, "utf8");
    } catch {
      return "";
    }
  }

  /** What changed since the agent last got the changes. */
  changes(): ChangedFile[] {
    return [...this.known].flatMap(([key, { file, text }]) => {
      const diff = diffLines(nameOf(file), text, this.textNow(key));
      return diff ? [{ path: nameOf(file), text: diff }] : [];
    });
  }

  /** The agent knows everything up to now. */
  markKnown(): void {
    for (const [key, entry] of this.known) entry.text = this.textNow(key);
  }

  private unsaved(): string[] {
    return vscode.workspace.textDocuments.filter((d) => d.isDirty).flatMap((d) => {
      const file = this.fileOf(d);
      return file ? [nameOf(file)] : [];
    });
  }

  /** What the student sees now. */
  look(): Screen {
    const visible = vscode.window.visibleTextEditors.filter((e) => this.fileOf(e.document));
    const active = vscode.window.activeTextEditor;
    const editor = active && visible.includes(active) ? active : visible[0];
    const base = { exists: true, line: 1, column: 1, visible: [], problems: [], otherFiles: [], unsaved: this.unsaved() };
    if (!editor) return base;
    const { document, selection } = editor;
    return {
      ...base,
      file: nameOf(this.fileOf(document)!),
      exists: document.uri.scheme === "file",
      line: selection.active.line + 1,
      column: selection.active.character + 1,
      selection: selection.isEmpty ? undefined : { from: selection.start.line + 1, to: selection.end.line + 1, text: document.getText(selection) },
      visible: editor.visibleRanges.map((range) => ({
        from: range.start.line + 1,
        lines: document.getText(new vscode.Range(range.start.line, 0, range.end.line, Number.MAX_SAFE_INTEGER)).split(/\r?\n/),
      })),
      problems: this.problems(document),
      otherFiles: visible.filter((e) => e !== editor).map((e) => nameOf(this.fileOf(e.document)!)),
    };
  }

  private problems(document: vscode.TextDocument): Problem[] {
    return vscode.languages
      .getDiagnostics(document.uri)
      .filter((d) => d.severity <= vscode.DiagnosticSeverity.Warning)
      .map((d) => ({ line: d.range.start.line + 1, severity: d.severity === vscode.DiagnosticSeverity.Error ? "error" : "warning", message: d.message }));
  }

  // ---- The place ----

  /** The text of a file as the student has it, or undefined when it does not exist. */
  linesOf(file: RepoFile): string[] | undefined {
    const document = this.open(realPathOr(file.full));
    if (document) return document.getText().split(/\r?\n/);
    try {
      return fs.readFileSync(file.full, "utf8").split(/\r?\n/);
    } catch {
      return undefined;
    }
  }

  /**
   * Goes to a place, marks it and sets the cursor. False means that the student is at work in the
   * text, so nothing moved. With `asked`, the student clicked to go there.
   */
  async goTo(place: Place, repo: Repo, asked: boolean, focus: boolean): Promise<boolean> {
    const file = fileIn(repo, place.file);
    if ("problem" in file) return false;
    const key = realPathOr(file.full);
    if (!asked && this.isBusy) {
      const mark = this.markOf(place, key);
      const { range } = mark;
      const isVisible = this.editorOf(key)?.visibleRanges.some((r) => r.start.line <= range.to && r.end.line >= range.from) === true;
      this.setMark(isVisible ? mark : undefined);
      return isVisible;
    }
    const exists = fs.existsSync(file.full);
    const uri = vscode.Uri.file(file.full);
    this.opening++;
    try {
      // For a new file, this is an empty editor with the right name. The file starts to exist when the student saves it.
      const document = await vscode.workspace.openTextDocument(exists ? uri : uri.with({ scheme: "untitled" }));
      const editor = await vscode.window.showTextDocument(document, {
        viewColumn: this.editorOf(key)?.viewColumn ?? vscode.window.activeTextEditor?.viewColumn ?? vscode.ViewColumn.One,
        preserveFocus: !focus,
        preview: exists,
      });
      const mark = this.markOf(place, key);
      const { range } = mark;
      const cursor = this.linesAt(document, place)?.cursor ?? cursorFor(place, document, range);
      editor.selection = new vscode.Selection(cursor, cursor);
      // With "editor.smoothScrolling" in the workspace file, this glides.
      editor.revealRange(new vscode.Range(range.from, 0, range.to, 0), vscode.TextEditorRevealType.InCenterIfOutsideViewport);
      this.setMark(mark);
    } finally {
      this.opening--;
    }
    return true;
  }

  /** Marks a place again when its file is visible, without a movement. */
  markAgain(place: Place, repo: Repo): void {
    const file = fileIn(repo, place.file);
    this.setMark("full" in file && this.linesOf(file) ? this.markOf(place, realPathOr(file.full)) : undefined);
  }

  /** The lines that the student wrote at the place, or the line where the code goes. */
  private markOf(place: Place, key: string): Mark {
    const document = this.open(key);
    const lines = document && this.linesAt(document, place);
    return { key, place, range: lines?.written ?? lines?.old ?? this.rangeOf(place, this.textNow(key).split(/\r?\n/)), ...(lines?.old && { old: lines.old }), ...(place.where === "delete" && !lines?.old && !lines?.written && { isGone: true }) };
  }

  private rangeOf({ at, where, lines }: Place, text: readonly string[]): LineRange {
    const last = Math.max(0, text.length - 1);
    const from = at ? (findLine(text, at.text, at.line - 1) ?? Math.min(at.line - 1, last)) : 0;
    return { from, to: where === "replace" || where === "delete" ? Math.min(from + lines - 1, last) : from };
  }

  private editorOf(key: string): vscode.TextEditor | undefined {
    return vscode.window.visibleTextEditors.find((e) => this.keyOf(e.document) === key);
  }

  private setMark(mark: Mark | undefined): void {
    this.marked = mark;
    this.drawMark();
  }

  get mark(): Mark | undefined {
    return this.marked;
  }

  clearMark(): void {
    this.setMark(undefined);
  }

  private moveMark(edits: readonly vscode.TextDocumentContentChangeEvent[]): void {
    for (const { range, text } of edits) {
      if (!this.marked) break;
      const edit: LineEdit = {
        startLine: range.start.line,
        startCharacter: range.start.character,
        endLine: range.end.line,
        newLines: text.split("\n").length - 1,
        atLineStart: range.start.character === 0,
      };
      const next = shiftMark(this.marked.range, edit);
      this.marked = next && { ...this.marked, range: next };
    }
    this.drawMark();
  }

  private drawMark(): void {
    for (const editor of vscode.window.visibleTextEditors) {
      const isHere = this.marked && !this.marked.isGone && this.keyOf(editor.document) === this.marked.key;
      const rangesOf = (lines: LineRange | undefined): vscode.Range[] =>
        isHere && lines ? [new vscode.Range(clampLine(editor.document, lines.from + 1), 0, clampLine(editor.document, lines.to + 1), Number.MAX_SAFE_INTEGER)] : [];
      editor.setDecorations(this.decoration, rangesOf(this.marked?.range));
      editor.setDecorations(this.oldLines, rangesOf(this.marked?.old));
    }
  }

  dispose(): void {
    vscode.Disposable.from(...this.subscriptions).dispose();
  }
}

/** Where the student starts to type: on an empty line at the place if there is one, else at the end of the line before it. */
function cursorFor({ where, at }: Place, document: vscode.TextDocument, { from }: LineRange): vscode.Position {
  const isEmpty = (line: number): boolean => line >= 0 && line < document.lineCount && document.lineAt(line).isEmptyOrWhitespace;
  if (!at) return document.lineAt(document.lineCount - 1).range.end;
  if (where === "replace") return new vscode.Position(from, document.lineAt(from).firstNonWhitespaceCharacterIndex);
  if (where === "after") return document.lineAt(isEmpty(from + 1) ? from + 1 : from).range.end;
  return from === 0 ? new vscode.Position(0, 0) : document.lineAt(from - 1).range.end;
}

function clampLine(document: vscode.TextDocument, line: number): number {
  return Math.max(0, Math.min(line - 1, document.lineCount - 1));
}
