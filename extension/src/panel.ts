import * as vscode from "vscode";
import type { LinkStatus } from "./core/link";
import { parseBlocks, type Block } from "./core/markdown";
import type { Place, Plan } from "./core/plan";
import type { TalkEntry } from "./core/sessionFolder";
import { mediaFolder, pageHtml } from "./html";

/** One entry of the conversation. */
export type Item =
  | { type: "student"; text: string }
  | { type: "agent"; blocks: Block[] }
  /** The two went to a place here. A click goes there again. */
  | { type: "place"; title: string; label: string; ask: Block[] }
  | { type: "note"; text: string };

interface PlaceView {
  title: string;
  why: Block[];
  ask: Block[];
  label: string;
  /** The code waits until the two talked about the question. */
  isHidden: boolean;
  /** The student wrote something about the question, and the agent did not reply yet. */
  isAnswered: boolean;
  isFinished: boolean;
  /** Copilot adapts the code to what the student wrote before. */
  isAdapted: boolean;
  /** The code of the agent fits what is at the place, so it can show. */
  canShowDraft: boolean;
  isNextReady: boolean;
}

export interface PanelState {
  plan: { goal: string; parts: Pick<Plan["parts"][number], "title" | "state" | "details">[] } | undefined;
  place: PlaceView | undefined;
  link: LinkStatus;
  started: boolean;
  ended: boolean;
  /** The student wants to go on, and the agent did not send the next place yet. */
  waits: boolean;
  /** The view did not move to the place, because the student was typing. */
  offered: boolean;
}

export type PanelMessage =
  | { type: "ready" }
  | { type: "say"; text: string }
  | { type: "draft"; active: boolean }
  | { type: "start" | "next" | "suggest" | "show" | "showDraft" | "go" | "page" }
  | { type: "place"; index: number };

/** The panel in the right side bar: the plan, the place, the conversation and the state of the link. */
export class Panel implements vscode.WebviewViewProvider, vscode.Disposable {
  private view: vscode.WebviewView | undefined;
  private ready = false;
  private unread = 0;
  items: Item[] = [];
  state: PanelState = { plan: undefined, place: undefined, link: "away", started: false, ended: false, waits: false, offered: false };
  onMessage: (message: PanelMessage) => void = () => {};
  private readonly registration: vscode.Disposable;

  constructor(private readonly extension: vscode.Uri) {
    this.registration = vscode.window.registerWebviewViewProvider("supercomplete.panel", this, {
      webviewOptions: { retainContextWhenHidden: true },
    });
  }

  resolveWebviewView(view: vscode.WebviewView): void {
    this.view = view;
    this.ready = false;
    view.webview.options = { enableScripts: true, localResourceRoots: [mediaFolder(this.extension)] };
    view.webview.onDidReceiveMessage((message: PanelMessage) => {
      if (message.type !== "ready") return this.onMessage(message);
      this.ready = true;
      this.post({ type: "items", from: 0, items: this.items });
      this.post({ type: "state", state: this.state });
    });
    view.onDidChangeVisibility(() => this.showUnread(view.visible ? 0 : this.unread));
    view.onDidDispose(() => {
      this.view = undefined;
      this.ready = false;
    });
    view.webview.html = pageHtml(view.webview, this.extension, "panel", "Pair Session");
  }

  get isVisible(): boolean {
    return this.view?.visible === true && this.ready;
  }

  /** Shows the panel and puts the keyboard in the text box. */
  async focus(draft?: string): Promise<void> {
    await vscode.commands.executeCommand("supercomplete.panel.focus");
    this.post({ type: "focus", draft });
  }

  add(item: Item): void {
    this.items.push(item);
    this.post({ type: "items", from: this.items.length - 1, items: [item] });
    if (item.type === "agent" && this.view && !this.view.visible) this.showUnread(this.unread + 1);
  }

  private showUnread(count: number): void {
    this.unread = count;
    if (this.view) this.view.badge = count > 0 ? { value: count, tooltip: `${count} new ${count === 1 ? "message" : "messages"}` } : undefined;
  }

  update(change: Partial<PanelState>): void {
    this.state = { ...this.state, ...change };
    this.post({ type: "state", state: this.state });
  }

  private post(message: unknown): void {
    if (this.ready) void this.view?.webview.postMessage(message);
  }

  dispose(): void {
    this.registration.dispose();
  }
}

export function itemOf(entry: TalkEntry): Item {
  if (entry.type === "place") return { type: "place", title: entry.place.title, label: labelOf(entry.place), ask: parseBlocks(entry.place.ask) };
  if (entry.type === "agent") return { type: "agent", blocks: parseBlocks(entry.text) };
  return { type: "student", text: entry.text };
}

function labelOf({ repo, file }: Place): string {
  return `${repo}/${file}`;
}

export function placeView(place: Place | undefined): Pick<PlaceView, "title" | "why" | "ask" | "label"> | undefined {
  return place && { title: place.title, why: parseBlocks(place.why), ask: parseBlocks(place.ask), label: labelOf(place) };
}

export function planView(plan: Plan | undefined): PanelState["plan"] {
  return plan && { goal: plan.goal, parts: plan.parts.map(({ title, state, details }) => ({ title, state, details })) };
}
