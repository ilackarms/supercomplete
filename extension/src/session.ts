import * as fs from "node:fs";
import * as path from "node:path";
import * as vscode from "vscode";
import { changesIn, forAgent, placesToAdapt, type Written } from "./core/adapt";
import { findLine } from "./core/anchor";
import { looksSecret } from "./core/changes";
import { draftName, draftText } from "./core/draft";
import { describeScreen, fileIn, type RepoFile } from "./core/files";
import { changedFiles } from "./core/git";
import { prepareHome, socketPath, writeEntry } from "./core/home";
import { asObject, asText, type Raw } from "./core/json";
import { Events, Link, type EventType } from "./core/link";
import { realPathOr } from "./core/paths";
import { parsePlaces, parsePlan, type Checked, type Place } from "./core/plan";
import { appendTalk, readState, readTalk, writeState, type Repo, type SessionInfo, type State, type TalkEntry } from "./core/sessionFolder";
import { hasCode } from "./core/spot";
import { lowAfter, wakes } from "./core/wake";
import { DraftFile } from "./draft";
import { Editor } from "./editor";
import { itemOf, placeView, planView, type Panel, type PanelMessage } from "./panel";
import type { PlanPage } from "./planPage";
import { Suggester, type Theirs } from "./suggest";

const MAX_SAY = 100_000;
/** Copilot starts with the window. If it takes longer than this, the draft does not wait for it. */
const COPILOT_START_MS = 10_000;
/** Copilot is on or off for each language, and "*" is for the others. */
const COPILOT_LANGUAGES = "github.copilot.enable";
const copilot = (): vscode.Extension<unknown> | undefined => vscode.extensions.getExtension("GitHub.copilot-chat");

type Unsaved = TalkEntry extends infer T ? (T extends { time: string } ? Omit<T, "time"> : never) : never;

/** One session: it connects the chat of the agent with the editor and the panel. */
export class PairSession implements vscode.Disposable {
  private readonly suggester: Suggester;
  private readonly editor: Editor;
  private readonly link: Link;
  private readonly state: State;
  private readonly draft: DraftFile;
  private readonly subscription: vscode.Disposable;
  /** The place of each "place" item in the panel, by its index. */
  private readonly places = new Map<number, Place>();
  /** The student writes a message. */
  private isComposing = false;
  /** Moves run one after the other. */
  private moving: Promise<void> = Promise.resolve();
  private hasDraftProblem = false;
  /** "Show the draft" is in the panel. */
  private canShowDraft = false;
  private isClosed = false;
  /** The tests replace this. */
  isCopilotRunning = (): boolean => copilot()?.isActive === true;

  constructor(
    readonly info: SessionInfo,
    private readonly home: string,
    private readonly panel: Panel,
    private readonly page: PlanPage,
    extensionId: string,
  ) {
    prepareHome(home);
    this.state = readState(info.folder, this.repoIds);
    // It must see each change before the editor does, because the marks follow it.
    this.suggester = new Suggester(extensionId);
    this.suggester.onFinished = (written) => this.finished(written);
    this.suggester.onKept = (kept) => {
      this.state.kept = kept;
      this.save();
    };
    this.suggester.onEdited = () => {
      if (this.isAdapted && this.suggester.canShow !== this.canShowDraft) this.refresh();
    };
    this.editor = new Editor(info.repos, (document, place) => this.suggester.linesIn(document, place));
    const events = new Events(this.state.events, this.state.lastEvent, (waiting, last) => {
      if (last > this.state.lastEvent) this.state.low = lowAfter(last, this.state);
      // The agent has the event that woke it. When enough places wait, a later one can wake it again.
      if (this.state.next.length > 1 && !waiting.some((e) => e.number <= this.state.low)) this.state.low = 0;
      this.state.events = waiting;
      this.state.lastEvent = last;
      this.save();
    });
    this.link = new Link({
      socket: socketPath(home, info.folder),
      events,
      wakes: (waiting) => wakes(waiting, this.state),
      run: (command, input) => this.run(command, input),
      onStatus: (link) => panel.update({ link }),
    });
    const starts = copilot()?.activate();
    // After a reload, Copilot can start later than the session.
    starts?.then(() => this.checkAgain(), () => {});
    const copilotStarts = Promise.race([starts, new Promise((resolve) => setTimeout(resolve, COPILOT_START_MS))]);
    this.draft = new DraftFile(info.folder, (message) => this.draftFailed(message), copilotStarts);
    this.suggester.ready = () => this.draft.ready;
    this.subscription = vscode.workspace.onDidChangeConfiguration((e) => {
      if (["supercomplete.draftFile", COPILOT_LANGUAGES].some((name) => e.affectsConfiguration(name))) this.checkAgain();
    });
    panel.onMessage = (message) => this.fromPanel(message);
    page.onPart = (id) => this.askAbout(id);
  }

  private get repoIds(): string[] {
    return [...this.info.repos, ...this.info.missing].map((r) => r.id);
  }

  async open(): Promise<void> {
    const { info, panel, state } = this;
    const talk = readTalk(info.folder, this.repoIds);
    for (const entry of talk) this.show(entry);
    if (info.missing.length > 0) {
      const list = info.missing.map((r) => `${r.id} (${r.root})`).join(", ");
      panel.add({ type: "note", text: `Missing on this computer: ${list}. Clone it there and reload the window, or go on without it.` });
    }
    this.refresh();
    const place = state.current;
    const repo = place && this.repoOf(place);
    if (repo && !state.ended) {
      this.prepare();
      this.editor.markAgain(place, repo);
      this.checkAgain();
    }
    await this.link.listen();
    this.register();
    if (talk.length === 0) await vscode.commands.executeCommand("workbench.view.explorer");
    await panel.focus();
  }

  /** Tells `pair` where to find this window. */
  private register(): void {
    const { folder, title, repos } = this.info;
    // The parent is the main process of VS Code. It stays when a window reloads.
    writeEntry(this.home, { folder, title, repos: repos.map((r) => r.root), socket: "", pid: process.ppid, ended: this.state.ended });
  }

  private save(): void {
    writeState(this.info.folder, this.state);
  }

  /** Shows the state in the panel, on the page and in the draft. */
  private refresh(): void {
    const { plan, current, started, ended, wantsNext, answered, finished, next } = this.state;
    this.writeDraft();
    this.page.update(this.info.title, plan);
    const place = placeView(current);
    this.canShowDraft = this.suggester.canShow;
    this.panel.update({ plan: planView(plan), place: place && { ...place, isHidden: this.isHidden, isAnswered: answered === "waits", isFinished: finished, isAdapted: this.isAdapted, canShowDraft: this.canShowDraft, isNextReady: next.length > 0 }, started, ended, waits: started && wantsNext, link: this.link.status });
  }

  /** Copilot reads the draft. The answer to a question is not in it while the code waits. */
  private writeDraft(): void {
    const { plan, current, next, ended } = this.state;
    const place = current ?? next[0];
    if (ended || !place || !this.hasDraft) return this.draft.set(undefined);
    const isShown = place === current && !this.isHidden && hasCode(place) && place.where !== "delete";
    this.draft.set({ name: draftName(place), text: (language) => draftText(place, plan, isShown, language) }, next.map(draftName));
  }

  private get hasDraft(): boolean {
    return vscode.workspace.getConfiguration("supercomplete").get("draftFile") !== false;
  }

  private draftFailed(message: string): void {
    if (this.hasDraftProblem) return;
    this.hasDraftProblem = true;
    this.panel.add({ type: "note", text: `Copilot does not get the draft of Claude. ${message}` });
  }

  private record(entry: Unsaved): void {
    const full = { time: new Date().toISOString(), ...entry } as TalkEntry;
    this.show(full);
    try {
      appendTalk(this.info.folder, full);
    } catch (error) {
      this.panel.add({ type: "note", text: `The conversation cannot be saved. ${(error as Error).message}` });
    }
  }

  private show(entry: TalkEntry): void {
    if (entry.type === "place") this.places.set(this.panel.items.length, entry.place);
    this.panel.add(itemOf(entry));
  }

  // ---- What the student does ----

  private get currentId(): { place?: string } {
    const { current } = this.state;
    return current ? { place: current.id } : {};
  }

  private emit(type: EventType, data: Record<string, unknown> = {}): void {
    this.link.emit(type, data);
  }

  private fromPanel(message: PanelMessage): void {
    if (message.type === "draft") {
      this.isComposing = message.active;
      return;
    }
    this.editor.studentIsElsewhere();
    if (message.type === "show") this.reveal();
    else if (message.type === "showDraft") this.showDraft();
    else if (message.type === "say") this.say(message.text);
    else if (message.type === "start") this.start();
    else if (message.type === "next") this.next();
    else if (message.type === "suggest") this.suggest();
    else if (message.type === "go") this.goTo(this.state.current);
    else if (message.type === "page") this.page.reveal();
    else if (message.type === "place") this.goTo(this.places.get(message.index));
  }

  /** The file and the line in front, for the agent. */
  private where(): { at?: string } {
    const { file, line } = this.editor.look();
    return file ? { at: `${file}:${line}` } : {};
  }

  private say(text: string): void {
    const message = text.trim();
    if (!message || this.state.ended) return;
    this.isComposing = false;
    this.record({ type: "student", text: message });
    const answers = this.isHidden ? { answers: this.state.current!.id } : {};
    this.emit("message", { text: message, ...answers, ...this.where() });
    if (!this.isHidden) return;
    // The student left the place already, so nothing waits for a reply.
    if (this.state.wantsNext) return this.answered("message");
    // It can be a question back, so the code waits for the reply.
    this.state.answered = "waits";
    this.save();
    this.refresh();
  }

  /** The place has a question and code, and the two did not talk about it yet. */
  private get isHidden(): boolean {
    const { current, answered } = this.state;
    return current !== undefined && current.ask !== "" && hasCode(current) && (!answered || answered === "waits");
  }

  /** The agent knows what the student wrote about the question. If not, its message or its code crossed with that. */
  private get hasReadAnswer(): boolean {
    const { current, answered, events } = this.state;
    return this.isHidden && answered === "waits" && !events.some((e) => e.type === "message" && e.answers === current!.id);
  }

  /** The agent replied to the answer, so the code shows. The keyboard goes to it, but only when its file is still in front. */
  private replied(): void {
    const current = this.state.current!;
    this.answered("message");
    const file = this.fileOf(current);
    if (file && this.editor.isInFront(file)) this.move(current, false);
    else this.panel.update({ offered: true });
  }

  /** The student wants to see the code without an answer. */
  private reveal(): void {
    const { current } = this.state;
    if (!current || !this.isHidden) return;
    this.answered(this.state.answered === "waits" ? "message" : "shown");
    this.goTo(current);
  }

  private get isAdapted(): boolean {
    const { current } = this.state;
    return current !== undefined && this.adapts(current);
  }

  /** The code of the place can be wrong, and Copilot can adapt it now. */
  private adapts(place: Place): boolean {
    if (!this.state.adapted.includes(place.id) || !this.hasDraft || !this.isCopilotRunning()) return false;
    const languages = vscode.workspace.getConfiguration().get<Record<string, boolean>>(COPILOT_LANGUAGES);
    const file = this.fileOf(place);
    // The language is known only when the file is open. The place is checked again then.
    const language = file && this.editor.languageOf(file);
    return languages?.[language ?? "*"] ?? languages?.["*"] ?? true;
  }

  /** Copilot or a setting changed, or the file of the place is open now. */
  checkAgain(): void {
    const { current, ended } = this.state;
    if (this.isClosed) return;
    if (current && !ended) this.prepare();
    this.refresh();
    if (current && !ended) this.suggester.arrive();
  }

  /** The student wants the code of the agent at an adapted place. */
  private showDraft(): void {
    const { current } = this.state;
    if (!current || !this.isAdapted || !this.suggester.canShow) return;
    this.state.adapted = this.state.adapted.filter((id) => id !== current.id);
    this.save();
    this.refresh();
    this.prepare();
    this.goTo(current);
  }

  private answered(how: "message" | "shown"): void {
    if (!this.isHidden) return;
    this.state.answered = how;
    this.save();
    this.refresh();
    this.suggester.reveal();
    // The lines that go away get their mark only now.
    const { current } = this.state;
    const repo = current && this.repoOf(current);
    if (repo) this.editor.markAgain(current, repo);
  }

  /** All code of the place is there. */
  private finished(written: Written): void {
    if (this.state.finished) return;
    this.state.finished = true;
    this.emitFinished(true, written);
    this.save();
    this.refresh();
  }

  /** An event says "complete" already, so it needs only what differs from the suggestion. */
  private eventOf(all: Written): object {
    const { written, ...rest } = this.forAgent(all);
    return { ...((written === "part" || written === "other") && { written }), ...rest };
  }

  /** What the student wrote at the current place, without the content of a file that can hold secrets. */
  private forAgent(written: Written): Written {
    return forAgent(written, this.state.current?.file ?? "");
  }

  private emitFinished(complete: boolean, written: Written): void {
    const { current, answered } = this.state;
    const question = current?.ask && hasCode(current) ? { question: answered === "message" || answered === "waits" ? "answered" : answered === "shown" ? "the user wanted to see the code without an answer" : "not answered" } : {};
    this.emit("finished", { ...this.currentId, complete, ...this.eventOf(written), ...question });
  }

  start(): void {
    const { state } = this;
    if (state.started || state.ended) return;
    state.started = true;
    state.wantsNext = true;
    this.advance();
    // The place is not one that waits any more, and that decides if this wakes the agent.
    this.emit("started");
  }

  next(): void {
    const { state } = this;
    if (!state.started) return this.start();
    if (state.wantsNext || state.ended) return;
    // The command also comes from a key in the editor. It is a clear wish to move.
    this.editor.studentIsElsewhere();
    const ids = { ...this.currentId, ...(state.next[0] && { to: state.next[0].id }) };
    const written = this.suggester.written();
    state.adapted = [...new Set([...state.adapted, ...placesToAdapt(state.next, written)])];
    // A student can also change the code after it was complete.
    if (state.current && (!state.finished || written.written === "other")) this.emitFinished(false, written);
    state.wantsNext = true;
    // Without a next place, the student can go back to this one. They answered, so its code is there.
    if (!this.advance() && state.answered === "waits") this.answered("message");
    this.emit("next", ids);
  }

  suggest(): void {
    const { current, started, ended } = this.state;
    if (!started || ended) return;
    this.record({ type: "student", text: "Suggest something here." });
    this.emit("suggest", { ...(current && { place: current.id, ...this.eventOf(this.suggester.written()) }), ...this.where() });
  }

  private askAbout(id: string): void {
    const part = this.state.plan?.parts.find((p) => p.id === id);
    if (part) void this.panel.focus(`About "${part.title}": `);
  }

  // ---- Places ----

  private repoOf(place: Place): Repo | undefined {
    return this.info.repos.find((r) => r.id === place.repo);
  }

  private fileOf(place: Place): RepoFile | undefined {
    const repo = this.repoOf(place);
    const file = repo && fileIn(repo, place.file);
    return file && "full" in file ? file : undefined;
  }

  /** Goes to the next place, if the student waits for one and the agent sent it. */
  private advance(): boolean {
    const { state } = this;
    const place = state.started && state.wantsNext ? state.next.shift() : undefined;
    if (place) {
      state.current = place;
      state.kept = undefined;
      state.wantsNext = false;
      state.answered = undefined;
      state.finished = false;
      // Copilot suggests nothing in an empty file.
      const file = this.fileOf(place);
      if (!(file && this.editor.linesOf(file)?.some((line) => line.trim()))) state.adapted = state.adapted.filter((id) => id !== place.id);
      this.prepare();
      this.record({ type: "place", place });
      this.move(place, false);
    }
    this.save();
    this.refresh();
    return place !== undefined;
  }

  /** The suggestion belongs to the current place now. */
  private prepare(): void {
    const { current, finished } = this.state;
    const file = current && this.fileOf(current);
    const key = file ? realPathOr(file.full) : "";
    this.suggester.set(key ? current : undefined, key, { isHidden: this.isHidden, isFinished: finished, isAdapted: this.isAdapted, kept: this.state.kept });
  }

  /** The student clicked to see a place. */
  private goTo(place: Place | undefined): void {
    if (place) this.move(place, true);
  }

  private move(place: Place, asked: boolean): void {
    const repo = this.repoOf(place);
    if (!repo) return;
    this.moving = this.moving.then(async () => {
      try {
        const isCurrent = (): boolean => place.id === this.state.current?.id;
        // The student answers before the code shows. In the editor, the answer would go into the file.
        const isQuestion = !asked && isCurrent() && this.isHidden && !this.editor.isBusy;
        const moved = await this.editor.goTo(place, repo, asked, asked || !(this.isComposing || isQuestion));
        if (isCurrent()) {
          if (moved && isQuestion && this.isHidden) await this.panel.focus();
          this.panel.update({ offered: !moved });
          if (this.state.adapted.includes(place.id)) this.checkAgain();
          else this.suggester.arrive();
        }
      } catch (error) {
        this.panel.add({ type: "note", text: `${place.repo}/${place.file} cannot open. ${(error as Error).message}` });
      }
    });
  }

  // ---- The commands of the agent ----

  private async run(command: string, input: Raw): Promise<object> {
    if (command === "start") return this.hello();
    if (this.state.ended) throw new Error('The session has ended. "pair start" opens it again.');
    if (command === "plan") return this.setPlan(input.plan);
    if (command === "go") return this.setPlaces(input.places);
    if (command === "say") return this.answer(asText(input.text), input.keepQuestion === true);
    if (command === "look") return this.look();
    if (command === "end") return this.end();
    throw new Error(`The extension does not know the command "${command}". Update the extension.`);
  }

  hello(): object {
    const { info, state } = this;
    if (state.ended) {
      state.ended = false;
      this.link.resume();
      this.save();
      this.register();
      this.checkAgain();
    }
    const root = ({ id, root: folder }: Repo): [string, string] => [id, folder];
    return {
      folder: info.folder,
      title: info.title,
      repos: Object.fromEntries(info.repos.map(root)),
      ...(info.missing.length > 0 && { missing: Object.fromEntries(info.missing.map(root)) }),
      started: state.started,
      hasPlan: state.plan !== undefined,
      ...(state.current && { place: state.current.id }),
      ...(state.events.length > 0 && { note: `${state.events.length} events wait. A "pair wait" prints them with the next event that wakes you, and "pair wait --timeout 1" prints them now.` }),
    };
  }

  private setPlan(raw: unknown): object {
    const plan = asObject(raw);
    if (!plan) throw new Error("The plan must be one JSON object.");
    this.state.plan = unwrap(parsePlan(plan, this.repoIds), "The plan did not change.");
    this.save();
    this.refresh();
    return {};
  }

  private async setPlaces(raw: unknown): Promise<object> {
    const { state } = this;
    const all = unwrap(parsePlaces(raw, this.repoIds), "The places did not change.");
    await this.openCurrent(all);
    // The agent does not know these events yet, so it cannot want to go back there.
    const left = state.events.flatMap((e) => (e.type === "next" ? [e.place] : []));
    const places = all.filter((p) => !left.includes(p.id));
    const notes = all.flatMap((place) => (places.includes(place) ? this.check(place) : [`${place.id}: the user left this place already, so it does not come again.`]));
    const same = places.find((p) => p.id === state.current?.id);
    const next = places.filter((p) => p !== same);
    const theirs = same && this.conflict(same);
    const unseen = changesIn(state.events);
    const isKnown = (id: string): boolean => places.some((p) => p.id === id && !(theirs && p === same));
    const wrong = unseen.flatMap((change) => placesToAdapt(next.filter((p) => p.id !== change.place), change));
    const marks = [...new Set([...state.adapted, ...wrong])];
    state.adapted = marks.filter((id) => (isKnown(id) ? unseen.length > 0 : next.length === 0 || id === state.current?.id));
    const stale = places.map((p) => p.id).filter(isKnown).filter((id) => state.adapted.includes(id));
    if (stale.length > 0) {
      const changed = [...new Set(unseen.map((c) => c.place))].join(", ");
      notes.push(`${stale.join(", ")}: this code can be wrong. The user changed the code of ${changed}, and you do not have that event yet. "pair wait" prints it now. Send these places again after that.`);
    }
    if (same && !theirs) {
      const old = state.current!;
      const wasRead = this.hasReadAnswer;
      const isNew = same.code !== old.code || same.todo !== old.todo || same.where !== old.where || (same.where === "delete" && (same.lines !== old.lines || same.at!.text !== old.at?.text));
      // An answer that waits for its reply counts also when the agent writes the question in another way.
      if (same.ask !== old.ask && state.answered !== "waits") state.answered = undefined;
      if (isNew) state.finished = false;
      if (same.code !== old.code || same.todo !== old.todo || same.where !== old.where || same.lines !== old.lines || same.at?.text !== old.at?.text || same.at?.line !== old.at?.line) state.kept = undefined;
      state.current = same;
      if (state.started) {
        this.prepare();
        this.editor.markAgain(same, this.repoOf(same)!);
        // New code after the answer is a reply too, and so is a place without the question.
        if (wasRead && (same.ask === "" || (same.ask === old.ask && isNew))) this.replied();
      }
    }
    // A change of the current place alone keeps the places that wait.
    if (next.length > 0) {
      state.next = next;
      state.low = 0;
    }
    if (stale.length > 0) {
      // This event ends the `pair wait`. Without it, the agent could not correct the places.
      state.low = state.events[state.events.length - 1]!.number;
      this.link.deliver();
    }
    const moved = this.advance();
    const refused = moved ? undefined : theirs;
    const isSecret = same !== undefined && looksSecret(same.file);
    if (refused) notes.unshift(isSecret ? secretRefusal(same, refused) : refusal(same!, refused));
    return {
      place: state.current?.id ?? null,
      ...(state.current && { suggestion: refused ? "refused: the user has code there already. See notes." : this.suggestionState() }),
      ...(refused && { theirs: isSecret ? { line: refused.at.line, lines: refused.lines } : refused }),
      next: state.next.map((p) => p.id),
      ...this.adaptedNext,
      ...(moved && { moved: true }),
      ...(!state.started && { note: "The first place opens when the user clicks Start." }),
      ...(notes.length > 0 && { notes }),
    };
  }

  /** VS Code forgets a file some time after its tab closed. What the student has at the place must be known. */
  private async openCurrent(places: readonly Place[]): Promise<void> {
    const same = this.state.started ? places.find((p) => p.id === this.state.current?.id) : undefined;
    const file = same && this.fileOf(same);
    if (!file || this.editor.languageOf(file) !== undefined || !fs.existsSync(file.full)) return;
    try {
      await vscode.workspace.openTextDocument(vscode.Uri.file(file.full));
    } catch {
      // The editor says why when the student goes there.
    }
  }

  /** New code for the current place must not come beside code that the student has there already. */
  private conflict(place: Place): Theirs | undefined {
    const file = this.state.started ? this.fileOf(place) : undefined;
    return file && this.suggester.conflict(place, realPathOr(file.full));
  }

  /** The places that wait and that do not fit the code of the student. */
  private get adaptedNext(): { adapted?: string[] } {
    const ids = this.state.next.filter((p) => this.adapts(p)).map((p) => p.id);
    return ids.length > 0 ? { adapted: ids } : {};
  }

  /** What the student can see of the code at the current place. */
  private suggestionState(): string {
    const { current, finished } = this.state;
    if (!current || !hasCode(current)) return "none: this place has no code";
    if (this.isHidden) return "waits: it shows after your reply to what the user says about the question, or when they click Show me";
    if (finished) return current.where === "delete" ? "complete: the lines are gone" : "complete: all code is there";
    const { isLost } = this.suggester;
    if (isLost && this.suggester.isUncertain) return "none: the file changed while the window was closed, so the place is not certain. Look at the file, and send only what is missing there, with an \"at\" that is right now";
    if (isLost) return 'none: the line of "at" is not in the file';
    return this.isAdapted ? "adapted: Copilot starts from this code" : "shows";
  }

  /** Refuses a place outside the repositories, and tells what does not fit the code. */
  private check(place: Place): string[] {
    const repo = this.repoOf(place);
    if (!repo) throw new Error(`The places did not change. The repository ${place.repo} is not on this computer.`);
    const file = fileIn(repo, place.file);
    if ("problem" in file) throw new Error(`The places did not change. ${place.id}: ${place.file}: ${file.problem}`);
    const lines = this.editor.linesOf(file);
    if (!lines) return [`${place.id}: ${place.repo}/${place.file} does not exist yet, so an empty editor with this name opens.`];
    if (!place.at) return [`${place.id}: there is no "at", so the place is the end of the file.`];
    const line = findLine(lines, place.at.text, place.at.line - 1);
    if (line === undefined) return [`${place.id}: ${place.repo}/${place.file} has no line with the text of "at" now.`];
    return line === place.at.line - 1 ? [] : [`${place.id}: the text of "at" is in line ${line + 1}.`];
  }

  /** With `keepQuestion`, the talk about the question goes on, and the code of the place still waits. */
  private answer(text: string, keepQuestion: boolean): object {
    const message = text.trim();
    if (!message) throw new Error("The message is empty.");
    if (message.length > MAX_SAY) throw new Error(`The message has ${message.length} characters. The limit is ${MAX_SAY}.`);
    this.record({ type: "agent", text: message });
    if (this.hasReadAnswer) {
      if (!keepQuestion) this.replied();
      else {
        this.state.answered = undefined;
        this.save();
        this.refresh();
      }
    }
    return this.panel.isVisible ? {} : { note: "The panel is hidden. The message waits there." };
  }

  private async look(): Promise<object> {
    const lists = await Promise.all(this.info.repos.map(async (r) => (await changedFiles(r.root)).map((f) => path.posix.join(r.id, f))));
    const text = describeScreen(this.editor.look(), this.editor.changes(), lists.flat());
    this.editor.markKnown();
    const { current } = this.state;
    if (!current) return text;
    return { place: current.id, suggestion: this.suggestionState(), ...(hasCode(current) && this.forAgent(this.suggester.written())), ...this.adaptedNext, ...text };
  }

  private end(): object {
    this.state.ended = true;
    this.suggester.set(undefined);
    this.editor.clearMark();
    this.save();
    this.register();
    this.refresh();
    this.link.end();
    return {};
  }

  /** Shows the suggestion of the agent at the cursor. If it has none, the student gets one from the other tools. */
  suggestNow(): void {
    if (!this.suggester.show()) void vscode.commands.executeCommand("editor.action.inlineSuggest.trigger");
  }

  /** For the tests. */
  get mark(): Editor["mark"] {
    return this.editor.mark;
  }

  dispose(): void {
    this.isClosed = true;
    this.link.close();
    this.subscription.dispose();
    this.draft.dispose();
    this.suggester.dispose();
    this.editor.dispose();
  }
}

function refusal(place: Place, { at, lines }: Theirs): string {
  return `${place.id}: the place did not change, and the new code does not show. The user already has code there ("theirs"), and the new code does not start with it. Both would be in the file. Send the place again in one of two ways. To go on after their code: only the rest, with "continues": true and without a "todo" that is there. To change their code: all code, with "where": "replace", "at": ${JSON.stringify(at)}, "lines": ${lines}.`;
}

function secretRefusal(place: Place, { at, lines }: Theirs): string {
  return `${place.id}: the place did not change, and the new code does not show. The user already has code there, in ${lines} lines from line ${at.line}. The content is not here, because this file can hold secrets. To go on after their code, send only the rest, with "continues": true and without a "todo" that is there.`;
}

function unwrap<T>(checked: Checked<T>, what: string): T {
  if ("value" in checked) return checked.value;
  throw new Error(`${what} ${checked.problems.join(" ")}`);
}
