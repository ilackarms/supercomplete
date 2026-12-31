import * as fs from "node:fs";
import * as vscode from "vscode";
import { draftFile, draftPath, removeDrafts } from "./core/draft";
import { commentLine } from "./core/tokens";

/** Copilot sees only edits of a document that it knows, and it knows a document some time after it opens. */
const KNOWN_MS = 700;
/** VS Code looks for files with unsaved text this long after a change, and opens a tab for each one. */
const LOOK_MS = 800;
/** A small file needs much less. */
const SAVE_MS = 2_000;

export interface Draft {
  name: string;
  text(language: string): string;
}

/**
 * Keeps the draft file for Copilot. Copilot puts files that were edited a short time ago in its prompt, so each change
 * is an edit of an open document. The document has no tab.
 */
export class DraftFile implements vscode.Disposable {
  private readonly documents = new Map<string, Promise<vscode.TextDocument>>();
  private wanted: Draft | undefined;
  /** What the last edit wrote, and where. */
  private last: { name: string; text: string } | undefined;
  private hasFiles = true;
  private writing: Promise<void>;
  private nextLook = 0;
  private readonly subscription = vscode.Disposable.from(
    vscode.workspace.onDidCloseTextDocument((document) => this.closed(document)),
    vscode.window.tabGroups.onDidChangeTabs(({ opened }) => this.closeTabs(opened)),
  );

  /** The first edit comes after `start`, because Copilot must run before it. */
  constructor(
    private readonly session: string,
    private readonly onProblem: (message: string) => void,
    start: Promise<unknown>,
  ) {
    this.writing = start.then(() => {}, () => {});
  }

  /** Resolves when the last change is in the file. It never fails. */
  get ready(): Promise<void> {
    return this.writing;
  }

  /** Writes this draft, and opens the files of the later ones, so that Copilot knows them early. Without a draft, no file stays. */
  set(draft: Draft | undefined, later: readonly string[] = []): void {
    this.wanted = draft;
    for (const name of later) this.open(name).catch(() => {});
    this.writing = this.writing.then(() => this.write()).catch((error: Error) => this.onProblem(error.message));
  }

  private async write(): Promise<void> {
    const { wanted, last } = this;
    if (last && last.name !== wanted?.name) {
      // The draft of the current place must be the last edit.
      await this.replace(last.name, (language) => commentLine(language, "There is no draft here now."));
      this.last = undefined;
    }
    if (wanted) return this.replace(wanted.name, wanted.text);
    if (!this.hasFiles) return;
    this.documents.clear();
    removeDrafts(this.session);
    this.hasFiles = false;
  }

  private open(name: string): Promise<vscode.TextDocument> {
    const known = this.documents.get(name);
    if (known) return known;
    this.hasFiles = true;
    const opened = (async () => {
      const uri = vscode.Uri.file(draftFile(this.session, name));
      const old = vscode.workspace.textDocuments.find((d) => d.uri.toString() === uri.toString());
      // The first edit must change something, so the file starts with another text.
      if (!old) fs.writeFileSync(uri.fsPath, "draft\n", { mode: 0o600 });
      const document = old ?? (await vscode.workspace.openTextDocument(uri));
      await new Promise((resolve) => setTimeout(resolve, KNOWN_MS));
      return document;
    })();
    this.documents.set(name, opened);
    opened.catch(() => this.documents.delete(name));
    return opened;
  }

  private async replace(name: string, textIn: Draft["text"]): Promise<void> {
    const document = await this.openNow(name);
    const text = textIn(document.languageId);
    if (this.last?.name === name && this.last.text === text) return;
    const file = draftFile(this.session, name);
    // For a moment, the text is not saved. That must not be the moment when VS Code looks.
    const left = this.nextLook - performance.now();
    if (Math.abs(left) < 100) await new Promise((resolve) => setTimeout(resolve, left + 100));
    if (performance.now() > this.nextLook) this.nextLook = performance.now() + LOOK_MS;
    const edit = new vscode.WorkspaceEdit();
    edit.replace(document.uri, new vscode.Range(0, 0, document.lineCount, 0), text);
    const save = async (): Promise<boolean> => (await vscode.workspace.applyEdit(edit)) && document.save();
    // A closed document cannot be saved.
    const isSaved = await inTime(save().catch((error: Error) => {
      if (!document.isClosed) throw error;
    }), SAVE_MS);
    // When VS Code closed the document in the meantime, `closed` writes the draft in a new one.
    if (document.isClosed) return;
    if (!isSaved) throw new Error(`${file} cannot be saved.`);
    fs.chmodSync(file, 0o600);
    this.last = { name, text };
  }

  /** VS Code can close the document while Copilot gets to know it. */
  private async openNow(name: string): Promise<vscode.TextDocument> {
    for (;;) {
      const opened = this.open(name);
      const document = await opened;
      if (!document.isClosed) return document;
      if (this.documents.get(name) === opened) this.documents.delete(name);
    }
  }

  /** Another file can also make VS Code look. A tab that a person opens is the active one, and it stays. */
  private async closeTabs(opened: readonly vscode.Tab[]): Promise<void> {
    const names = [...this.documents.keys()].map((n) => draftPath(this.session, n));
    const tabs = opened.filter((t) => !t.isActive && t.input instanceof vscode.TabInputText && names.includes(t.input.uri.fsPath));
    if (tabs.length === 0) return;
    await this.writing;
    await vscode.window.tabGroups.close(tabs, true);
  }

  /** VS Code closes a document without a tab after some minutes. Then Copilot can forget it. */
  private closed({ uri }: vscode.TextDocument): void {
    const name = [...this.documents.keys()].find((n) => uri.fsPath === draftPath(this.session, n));
    if (name === undefined) return;
    this.documents.delete(name);
    if (this.last?.name === name) this.last = undefined;
    if (this.wanted?.name === name) this.set(this.wanted);
  }

  dispose(): void {
    this.subscription.dispose();
  }
}

/** Undefined when the answer does not come in this time. */
export function inTime<T>(answer: Promise<T>, ms: number): Promise<T | undefined> {
  let timer: NodeJS.Timeout;
  const late = new Promise<undefined>((resolve) => (timer = setTimeout(() => resolve(undefined), ms)));
  return Promise.race([answer, late]).finally(() => clearTimeout(timer));
}
