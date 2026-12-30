// The page of the plan. All text goes through textContent, never through innerHTML.
(() => {
  const vscode = acquireVsCodeApi();
  const page = document.getElementById("page");
  const SVG = "http://www.w3.org/2000/svg";
  /** The width that a part needs, with the space beside it. */
  const ROOM = 215;
  let data;
  let columns = 0;

  function el(name, className, ...children) {
    const node = document.createElement(name);
    if (className) node.className = className;
    node.append(...children.filter((c) => c !== undefined && c !== ""));
    return node;
  }

  function partNode(part, cell) {
    const isNow = part.state === "now";
    const isDone = part.state === "done";
    const node = el(
      "button",
      `part${isNow ? " now" : ""}${isDone ? " done" : ""}`,
      el("span", "top", el("span", "repo", part.repo), isNow ? el("span", "tag", "now") : isDone ? el("span", "tag", "done") : undefined),
      el("span", "title", part.title),
      part.details.length > 0 ? el("span", "details", ...part.details.map((d) => el("span", "", d))) : undefined,
    );
    node.type = "button";
    node.dataset.id = part.id;
    node.title = "Talk about this part";
    node.style.gridColumn = `${cell.column + 1} / span 2`;
    node.style.gridRow = `${cell.row + 1} / span 2`;
    node.addEventListener("click", () => vscode.postMessage({ type: "part", id: part.id }));
    return node;
  }

  function points(title, list, empty) {
    return el("section", "points", el("h2", "", title), list.length > 0 ? el("ul", "", ...list.map((p) => el("li", "", p))) : el("p", "empty", empty));
  }

  function show() {
    if (!data) return;
    const { title, plan, layouts } = data;
    if (!plan) {
      page.replaceChildren(el("p", "name", title), el("p", "empty", "Claude sends the plan in a moment."));
      return;
    }
    columns = room();
    const layout = layouts[columns - 1];
    const sketch = el("div", "sketch", ...plan.parts.map((part, i) => partNode(part, layout.cells[i])));
    sketch.style.gridTemplateColumns = `repeat(${2 * layout.columns}, 1fr)`;
    sketch.style.maxWidth = `${layout.columns * 310}px`;
    page.replaceChildren(
      el("p", "name", title),
      el("h1", "", plan.goal),
      sketch,
      el("div", "below", points("Agreed", plan.agreed, "Nothing yet."), points("Still open", plan.open, "Nothing now.")),
    );
    connect(sketch, plan);
  }

  const room = () => Math.max(1, Math.min(4, Math.floor((page.clientWidth + 46) / ROOM)));

  // ---- The lines between the parts ----

  function connect(sketch, { parts }) {
    sketch.querySelector("svg")?.remove();
    const area = sketch.getBoundingClientRect();
    const svg = document.createElementNS(SVG, "svg");
    svg.setAttribute("aria-hidden", "true");
    const boxes = new Map(
      [...sketch.querySelectorAll(".part")].map((node) => {
        const box = node.getBoundingClientRect();
        const left = box.left - area.left;
        const top = box.top - area.top;
        return [node.dataset.id, { left, top, right: left + box.width, bottom: top + box.height, x: left + box.width / 2, y: top + box.height / 2 }];
      }),
    );
    const now = parts.find((p) => p.state === "now")?.id;
    for (const part of parts) {
      for (const id of part.to) {
        const path = document.createElementNS(SVG, "path");
        path.setAttribute("d", route(boxes.get(part.id), boxes.get(id)));
        if (part.id === now || id === now) path.setAttribute("class", "near");
        svg.append(path);
      }
    }
    sketch.prepend(svg);
  }

  /** A curve from the edge of one box to the edge of the other, with the head of an arrow. */
  function route(from, to) {
    const gap = 5;
    const beside = from.top < to.bottom && to.top < from.bottom;
    if (beside || to.left > from.right) {
      const right = to.x > from.x;
      const x1 = right ? from.right + gap : from.left - gap;
      const x2 = right ? to.left - gap : to.right + gap;
      // Two boxes in one row with a box between them: go over it.
      if (beside && Math.abs(x2 - x1) > 130) {
        const y = Math.min(from.top, to.top);
        return `M${from.x} ${from.top - gap} C${from.x} ${y - 34} ${to.x} ${y - 34} ${to.x} ${to.top - gap}${head(to.x, to.top - gap, Math.PI / 2)}`;
      }
      const bend = (x2 - x1) / 2;
      const y1 = from.y + 3;
      const y2 = to.y - 2;
      return `M${x1} ${y1} C${x1 + bend} ${y1 - 3} ${x2 - bend} ${y2 + 3} ${x2} ${y2}${head(x2, y2, right ? 0 : Math.PI)}`;
    }
    const down = to.top > from.top;
    const y1 = down ? from.bottom + gap : from.top - gap;
    const y2 = down ? to.top - gap : to.bottom + gap;
    const bend = (y2 - y1) / 2;
    return `M${from.x + 2} ${y1} C${from.x} ${y1 + bend} ${to.x} ${y2 - bend} ${to.x} ${y2}${head(to.x, y2, down ? Math.PI / 2 : -Math.PI / 2)}`;
  }

  function head(x, y, angle) {
    const side = (turn) => `${x - 8 * Math.cos(angle + turn)} ${y - 8 * Math.sin(angle + turn)}`;
    return ` M${side(0.5)} L${x} ${y} L${side(-0.45)}`;
  }

  // ---- Changes ----

  new ResizeObserver(() => {
    if (!data?.plan) return;
    if (room() !== columns) return show();
    connect(page.querySelector(".sketch"), data.plan);
  }).observe(page);

  window.addEventListener("message", (event) => {
    data = event.data;
    // VS Code gives this back to the tab after a reload.
    vscode.setState({});
    show();
  });
  vscode.postMessage({ type: "ready" });
})();
