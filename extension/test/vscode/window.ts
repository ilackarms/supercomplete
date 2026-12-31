/** Presses real keys in the window of the tests, and reads the two pages of the extension. */

interface Target {
  type: string;
  url: string;
  webSocketDebuggerUrl: string;
}

export interface Page {
  send(method: string, params?: unknown): Promise<any>;
  evaluate(expression: string): Promise<any>;
}

const root = `http://127.0.0.1:${process.env.SUPERCOMPLETE_PORT}`;

async function connect(target: Target): Promise<Page> {
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.onopen = resolve;
    socket.onerror = reject;
  });
  let count = 0;
  const waiting = new Map<number, (message: any) => void>();
  socket.onmessage = ({ data }: { data: any }) => {
    const message = JSON.parse(String(data));
    waiting.get(message.id)?.(message);
    waiting.delete(message.id);
  };
  const send = (method: string, params: unknown = {}): Promise<any> =>
    new Promise((resolve, reject) => {
      const id = ++count;
      waiting.set(id, ({ error, result }) => (error ? reject(new Error(`${method}: ${error.message}`)) : resolve(result)));
      socket.send(JSON.stringify({ id, method, params }));
    });
  const evaluate = async (expression: string): Promise<any> => {
    const { result, exceptionDetails } = await send("Runtime.evaluate", { expression, returnByValue: true });
    if (exceptionDetails) throw new Error(JSON.stringify(exceptionDetails).slice(0, 400));
    return result.value;
  };
  return { send, evaluate };
}

const targets = async (): Promise<Target[]> => (await fetch(`${root}/json/list`)).json() as Promise<Target[]>;

let main: Page | undefined;

/** The window itself. */
export async function workbench(): Promise<Page> {
  if (main) return main;
  main = await connect((await targets()).find((t) => t.type === "page" && t.url.includes("workbench"))!);
  // Another program can be in front while the tests run.
  await main.send("Emulation.setFocusEmulationEnabled", { enabled: true });
  return main;
}

/** True when the keyboard is in a text editor. */
export async function keyboardInEditor(): Promise<boolean> {
  return (await workbench()).evaluate("!!document.activeElement?.closest('.editor-instance .monaco-editor')");
}

export async function whereIsKeyboard(): Promise<string> {
  return (await workbench()).evaluate("document.activeElement?.tagName + '.' + document.activeElement?.className + ' ' + document.hasFocus()");
}

/**
 * True when the keyboard is in the text box of the panel. In a window that is not in front, the page can lose its focus
 * after that. It gives the keyboard to the text box when the window comes to the front.
 */
export async function keyboardInBox(): Promise<boolean> {
  if (!/^IFRAME/.test(await whereIsKeyboard())) return false;
  return (await webview("textarea")).evaluate("doc.activeElement?.tagName === 'TEXTAREA' || (doc.activeElement === doc.body && !doc.hasFocus())");
}

export async function type(text: string): Promise<void> {
  await (await workbench()).send("Input.insertText", { text });
}

/** The page of the conversation or of the board. `doc` in an expression is its document. */
export async function webview(selector: string): Promise<{ evaluate(expression: string): Promise<any>; send: Page["send"] }> {
  for (const target of await targets()) {
    if (!target.url.startsWith("vscode-webview://")) continue;
    const page = await connect(target);
    const inside = (expression: string): string => `(() => { const doc = document.getElementById("active-frame")?.contentDocument; return doc ? (${expression}) : undefined; })()`;
    if (await page.evaluate(inside(`!!doc.querySelector(${JSON.stringify(selector)})`)).catch(() => false)) {
      return { evaluate: (expression) => page.evaluate(inside(expression)), send: page.send };
    }
  }
  throw new Error(`No page has ${selector}.`);
}

export async function press(page: { send: Page["send"] }, key: string, shift = false): Promise<void> {
  const enter = key === "Enter" ? { text: "\r", windowsVirtualKeyCode: 13 } : key === "Escape" ? { windowsVirtualKeyCode: 27 } : {};
  for (const type of ["keyDown", "keyUp"]) {
    await page.send("Input.dispatchKeyEvent", { type, key, code: key, modifiers: shift ? 8 : 0, ...enter });
  }
}

const CODES: Record<string, number> = { Tab: 9, Enter: 13, Escape: 27, Backspace: 8, ArrowUp: 38, ArrowDown: 40, ArrowLeft: 37, ArrowRight: 39, s: 83, z: 90, "\\": 220 };

/** One key in the window, as a person presses it. */
export async function key(name: string, { cmd = false, shift = false, alt = false } = {}): Promise<void> {
  const window = await workbench();
  const code = name === "\\" ? "Backslash" : name.length === 1 ? `Key${name.toUpperCase()}` : name;
  const text = name === "Enter" ? { text: "\r" } : {};
  const params = { key: name, code, windowsVirtualKeyCode: CODES[name], modifiers: (alt ? 1 : 0) + (cmd ? 4 : 0) + (shift ? 8 : 0), ...text };
  await window.send("Input.dispatchKeyEvent", { ...params, type: cmd || alt ? "rawKeyDown" : "keyDown" });
  await window.send("Input.dispatchKeyEvent", { ...params, type: "keyUp" });
}

/** Types one key after the other, so that the editor adds brackets and indentation. */
export async function keys(text: string, pause = 25): Promise<void> {
  const window = await workbench();
  for (const c of text) {
    if (c === "\n") await key("Enter");
    else {
      // The codes of signs are the codes of other keys, for example 40 is "(" and the arrow down.
      const params = { key: c, text: c, unmodifiedText: c, ...(/[a-z0-9]/i.test(c) && { windowsVirtualKeyCode: c.toUpperCase().charCodeAt(0) }) };
      await window.send("Input.dispatchKeyEvent", { ...params, type: "keyDown" });
      await window.send("Input.dispatchKeyEvent", { key: c, type: "keyUp" });
    }
    await new Promise((resolve) => setTimeout(resolve, pause));
  }
}

const GHOST = `(() => {
  const seen = [...document.querySelectorAll(".editor-instance .ghost-text, .editor-instance .ghost-text-decoration, .editor-instance .ghost-text-decoration-preview, .editor-instance .suggest-preview-text")]
    .filter((n) => n.getClientRects().length > 0 && !n.parentElement.closest(".ghost-text, .suggest-preview-text"));
  const spot = new Map(seen.map((n) => [n, n.getClientRects()[0]]));
  seen.sort((a, b) => Math.round(spot.get(a).top - spot.get(b).top) || spot.get(a).left - spot.get(b).left);
  return seen.map((n) => {
    const lines = [...n.querySelectorAll(".view-line")];
    return lines.length ? "\\n" + lines.map((l) => l.textContent).join("\\n") : n.textContent;
  }).join("").replace(/\\u00a0/g, " ").replace(/\\u200b/g, "");
})()`;

/** The grey text that the student sees, or an empty text. */
export async function ghost(): Promise<string> {
  return (await workbench()).evaluate(GHOST);
}

export interface Seen {
  /** Milliseconds, on the clock of the computer. */
  time: number;
  grey: string;
}

/** Writes down each grey text that shows, until the result is called. */
export async function record(): Promise<() => Promise<Seen[]>> {
  const window = await workbench();
  await window.evaluate(`(() => {
    const all = (globalThis.seenGrey = []);
    let last;
    globalThis.seenTimer = setInterval(() => {
      const grey = ${GHOST};
      if (grey !== last) all.push({ time: performance.timeOrigin + performance.now(), grey });
      last = grey;
    }, 4);
  })()`);
  return () => window.evaluate("(clearInterval(globalThis.seenTimer), globalThis.seenGrey)");
}
