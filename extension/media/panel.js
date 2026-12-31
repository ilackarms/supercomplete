// The panel. All text goes through textContent, never through innerHTML.
(() => {
  const vscode = acquireVsCodeApi();
  const post = (message) => vscode.postMessage(message);
  const saved = { draft: "", ...vscode.getState() };
  const save = (change) => vscode.setState(Object.assign(saved, change));

  function el(name, className, ...children) {
    const node = document.createElement(name);
    if (className) node.className = className;
    node.append(...children.filter((c) => c !== undefined && c !== ""));
    return node;
  }

  function button(className, label, onClick) {
    const node = el("button", className, label);
    node.type = "button";
    node.addEventListener("click", onClick);
    return node;
  }

  function inline(nodes) {
    return nodes.map((node) => {
      if (node.t === "text") return document.createTextNode(node.text);
      if (node.t === "code") return el("code", "", node.text);
      if (node.t === "link") {
        const link = el("a", "", ...inline(node.children));
        link.href = node.href;
        return link;
      }
      return el(node.t === "strong" ? "strong" : "em", "", ...inline(node.children));
    });
  }

  function blocks(list) {
    return list.map((block) => {
      if (block.t === "code") return el("pre", "", el("code", "", block.text));
      if (block.t === "list") {
        const node = el(block.ordered ? "ol" : "ul", "", ...block.items.map((item) => el("li", "", ...inline(item))));
        if (block.ordered) node.start = block.start;
        return node;
      }
      return el(block.t === "quote" ? "blockquote" : "p", block.t === "h" ? "heading" : "", ...inline(block.children));
    });
  }

  // ---- The parts of the panel ----

  const page = document.getElementById("page");
  const plan = el("section", "plan");
  const talk = el("div", "talk");
  talk.setAttribute("role", "log");
  const scroll = el("div", "scroll", talk);
  const place = el("section", "place");
  const input = el("textarea");
  input.rows = 1;
  input.setAttribute("aria-label", "Your message");
  const start = button("main", "Start", () => post({ type: "start" }));
  const next = button("main", "Next", () => post({ type: "next" }));
  const suggest = button("", "Suggest something", () => post({ type: "suggest" }));
  const buttons = el("div", "buttons", start, next, suggest);
  const link = el("p", "link");
  link.setAttribute("role", "status");
  page.append(plan, scroll, place, el("div", "box", input), buttons, link);

  // ---- What the student does ----

  function grow() {
    input.style.height = "auto";
    input.style.height = `${Math.min(input.scrollHeight + 2, 200)}px`;
  }

  let wasActive = false;
  function draft() {
    save({ draft: input.value });
    const active = input.value.trim() !== "" && document.activeElement === input && document.hasFocus();
    if (active !== wasActive) post({ type: "draft", active });
    wasActive = active;
  }

  input.addEventListener("input", () => {
    grow();
    draft();
  });
  input.addEventListener("focus", draft);
  input.addEventListener("blur", draft);
  input.addEventListener("keydown", (event) => {
    // Back to the code.
    if (event.key === "Escape" && !event.isComposing) return post({ type: "go" });
    // While a person builds a character with an input method, Enter belongs to that.
    if (event.key !== "Enter" || event.shiftKey || event.isComposing) return;
    event.preventDefault();
    const text = input.value;
    if (!text.trim()) return;
    input.value = "";
    grow();
    draft();
    follows = true;
    post({ type: "say", text });
  });
  // The panel gets the keyboard when the student comes back to it. Then the text box is ready.
  window.addEventListener("focus", () => {
    if (document.activeElement === document.body) input.focus();
  });

  // ---- What the extension sends ----

  /** True while the student reads the newest message. A student who scrolled up stays there. */
  let follows = true;
  scroll.addEventListener("scroll", () => {
    follows = scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 40;
  });
  const settle = () => {
    if (follows) scroll.scrollTop = scroll.scrollHeight;
  };
  new ResizeObserver(settle).observe(scroll);

  function itemNode(item, index) {
    if (item.type === "student") return el("div", "student", item.text);
    if (item.type === "note") return el("p", "note", item.text);
    if (item.type === "agent") return el("div", "agent", ...blocks(item.blocks));
    const node = button("went", "", () => post({ type: "place", index }));
    node.append(el("span", "", item.title));
    node.title = item.label;
    if (item.ask.length === 0) return node;
    // The answer below it makes no sense without the question.
    const both = document.createDocumentFragment();
    both.append(node, el("div", "asked", ...blocks(item.ask)));
    return both;
  }

  /** Before the start, the plan is the main thing. After that, the talk needs the room. */
  function showPlan(value, started) {
    if (!value) return plan.replaceChildren(el("p", "wait", "Claude sends the plan in a moment"));
    const { isPlanOpen = !started } = saved;
    const goal = button("goal", el("span", "", value.goal), () => {
      save({ isPlanOpen: !isPlanOpen });
      showPlan(value, started);
      plan.querySelector(".goal").focus();
    });
    goal.setAttribute("aria-expanded", String(isPlanOpen));
    goal.title = isPlanOpen ? "Show only the current part" : `${value.goal}\n\nShow all parts`;
    const parts = (isPlanOpen ? value.parts : value.parts.filter((p) => p.state === "now")).map((part) => {
      const details = isPlanOpen && part.details.length > 0 ? el("span", "details", ...part.details.map((d) => el("span", "", d))) : undefined;
      const node = el("li", part.state, el("span", "title", part.title), details);
      if (part.state !== "later") node.setAttribute("aria-label", `${part.title}, ${part.state}`);
      return node;
    });
    const picture = isPlanOpen ? button("picture", "Open the picture", () => post({ type: "page" })) : undefined;
    plan.className = isPlanOpen ? "plan" : "plan small";
    plan.replaceChildren(goal, ...[parts.length > 0 ? el("ol", "parts", ...parts) : undefined, picture].filter(Boolean));
  }

  const LINK = {
    listening: ["Claude is listening"],
    working: ["Claude is working"],
    quiet: ["Claude is working", "There was no sign of it for 3 minutes. It may need “continue” in the chat."],
    away: ["Claude is not connected", "Write “continue” in the chat. Your messages wait here until then."],
  };

  let shownPlan;
  function showState(state) {
    // The details of the plan must not lose the focus when something else changes.
    const text = JSON.stringify([state.plan, state.started]);
    if (text !== shownPlan) showPlan(state.plan, state.started);
    shownPlan = text;

    const isWaiting = state.waits && !state.ended;
    place.hidden = state.ended || !state.started || (!state.place && !isWaiting);
    place.className = isWaiting ? "place old" : "place";
    talk.classList.toggle("alone", isWaiting || place.hidden);
    place.replaceChildren();
    const which = state.place ? "next" : "first";
    if (isWaiting && state.link === "away") place.append(el("p", "none", `Claude did not send the ${which} place yet.`));
    else if (isWaiting) place.append(el("p", "wait", `Claude prepares the ${which} place`));
    else if (state.place) {
      const title = button("title", state.place.title, () => post({ type: "go" }));
      title.title = `Go to ${state.place.label}`;
      place.append(title, el("p", "file", state.place.label), ...blocks(state.place.why));
      if (state.place.ask.length > 0) {
        const show = state.place.isHidden ? button("show", "Show me", () => post({ type: "show" })) : undefined;
        if (show) show.title = "Show the code that Claude prepared now";
        const waits = state.place.isHidden && state.place.isAnswered ? el("p", "none", "The code shows when Claude replies.") : undefined;
        place.append(el("div", "ask", ...blocks(state.place.ask), waits, show));
      }
      if (state.place.isFinished) place.append(el("p", "ready", state.place.isNextReady ? "This is complete. The next place is ready." : "This is complete."));
      if (state.place.isAdapted && !state.place.isFinished && !state.place.isHidden) {
        const show = button("", "Show the draft", () => post({ type: "showDraft" }));
        show.title = "Show the code that Claude prepared, as it is";
        place.append(el("p", "adapted", "You changed something before this place. Copilot adapts the code to it. ", ...(state.place.canShowDraft ? [show] : [])));
      }
      if (state.offered) place.append(button("offer", "Go there", () => post({ type: "go" })));
    }

    start.hidden = state.started || state.ended;
    start.disabled = !state.plan && !state.place;
    next.hidden = suggest.hidden = !state.started || state.ended;
    next.disabled = isWaiting;
    // While there is code to write here, going on is not the main thing.
    next.className = state.place?.isHidden ? "" : "main";
    next.title = "Go to the next place";
    buttons.hidden = state.ended;
    input.disabled = state.ended;
    const isAsked = state.place?.isHidden && !state.place.isAnswered && !isWaiting;
    input.placeholder = state.ended ? "" : isAsked ? "Answer, or ask something" : "Write to Claude";
    const [title, more] = state.ended ? ["The session has ended", "Claude does the rest in the chat."] : LINK[state.link];
    link.className = `link ${state.ended ? "ended" : state.link}`;
    link.replaceChildren(el("span", "dot"), el("span", "", el("span", "name", title), more ? el("span", "more", more) : undefined));
    settle();
  }

  window.addEventListener("message", ({ data }) => {
    if (data.type === "items") {
      if (data.from === 0) talk.replaceChildren();
      data.items.forEach((item, i) => talk.append(itemNode(item, data.from + i)));
      settle();
    } else if (data.type === "state") showState(data.state);
    else if (data.type === "focus") {
      if (data.draft && !input.value.trim()) input.value = data.draft;
      input.focus();
      grow();
      draft();
    }
  });

  input.value = saved.draft;
  post({ type: "ready" });
  grow();
  input.focus();
})();
