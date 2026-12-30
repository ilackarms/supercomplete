import * as vscode from "vscode";
import { layoutOf, type Layout, type Plan } from "./core/plan";
import { mediaFolder, pageHtml } from "./html";

const TYPE = "supercomplete.plan";

/** The picture of the plan in an editor tab. It opens only when the student asks for it. */
export class PlanPage implements vscode.Disposable {
  private panel: vscode.WebviewPanel | undefined;
  private data: { title: string; plan: Plan | undefined; layouts: Layout[] } = { title: "", plan: undefined, layouts: [] };
  onPart: (id: string) => void = () => {};
  private readonly registration: vscode.Disposable;

  constructor(private readonly extension: vscode.Uri) {
    // After a window reload, VS Code gives the tab back at its old place.
    this.registration = vscode.window.registerWebviewPanelSerializer(TYPE, {
      deserializeWebviewPanel: async (panel) => this.adopt(panel),
    });
  }

  get isVisible(): boolean {
    return this.panel?.visible === true;
  }

  /** Brings the page to the front. */
  reveal(): void {
    if (this.panel) return this.panel.reveal();
    this.adopt(
      vscode.window.createWebviewPanel(TYPE, "Plan", vscode.window.activeTextEditor?.viewColumn ?? vscode.ViewColumn.One),
    );
  }

  /** Changes the content. It never brings the page to the front. */
  update(title: string, plan: Plan | undefined): void {
    // The page picks the layout for its width.
    this.data = { title, plan, layouts: plan ? [1, 2, 3, 4].map((columns) => layoutOf(plan.parts, columns)) : [] };
    this.post();
  }

  private adopt(panel: vscode.WebviewPanel): void {
    this.panel?.dispose();
    this.panel = panel;
    panel.webview.options = { enableScripts: true, localResourceRoots: [mediaFolder(this.extension)] };
    panel.iconPath = vscode.Uri.joinPath(mediaFolder(this.extension), "plan-icon.svg");
    panel.webview.onDidReceiveMessage((message: { type: "ready" } | { type: "part"; id: string }) => {
      if (message.type === "ready") this.post();
      else this.onPart(message.id);
    });
    panel.onDidDispose(() => {
      if (this.panel === panel) this.panel = undefined;
    });
    panel.webview.html = pageHtml(panel.webview, this.extension, "plan", "Plan");
  }

  private post(): void {
    void this.panel?.webview.postMessage(this.data);
  }

  dispose(): void {
    this.registration.dispose();
    this.panel?.dispose();
  }
}
