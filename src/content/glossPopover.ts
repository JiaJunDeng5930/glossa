import { isUserInput } from "./userInput";
import { isDarkSurface } from "./pageTheme";

interface GlossDetails {
  word: string;
  display: string;
  definitions: string[] | undefined;
  chosenDefinition: string | undefined;
  addCard: (() => void) | undefined;
  choose(definition: string | undefined): void;
}

export interface OpenGloss {
  close(): void;
}

export const popoverStyle = `
  .definition {
    display: flex;
    flex-direction: column;
    --muted: #655f52;
    --active: #9a3a1c;
    --selected: #f9e5d9;
    --hover: #f0ebe0;
    --focus: #aa5d32;
    position: fixed;
    box-sizing: border-box;
    width: max-content;
    max-width: min(360px, calc(100vw - 24px));
    max-height: min(420px, calc(100vh - 24px));
    overflow: auto;
    overscroll-behavior: contain;
    padding: 16px 18px 18px;
    border: 1px solid #c9c1ae;
    border-radius: 6px;
    background: #fffdf6;
    color: #211f1a;
    box-shadow: 0 10px 35px #1f180f26, 0 2px 6px #1f180f12;
    font: 15px/1.65 system-ui, sans-serif;
    overflow-wrap: anywhere;
    pointer-events: auto;
    text-align: left;
    direction: ltr;
    color-scheme: light;
  }
  .definition header {
    order: -1;
    flex-shrink: 0;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    margin: -4px -6px 10px 0;
    padding-block-end: 9px;
    border-bottom: 1px solid #ded8ca;
  }
  .definition strong { min-width: 0; max-height: 2.55em; overflow: auto; font: italic 600 23px/1.25 Georgia, serif; }
  .definition button {
    box-sizing: border-box;
    padding: 0;
    background: transparent;
    border: none;
    color: inherit;
    cursor: pointer;
    border-radius: 4px;
    font: inherit;
  }
  .definition header button.add-card {
    flex: none;
    margin-inline-start: auto;
    padding: 0 10px;
    height: 32px;
    background: var(--selected);
    color: var(--active);
    font: 600 13px/1 system-ui, sans-serif;
    white-space: nowrap;
  }
  .definition header button.add-card:hover { box-shadow: inset 0 0 0 1px currentColor; }
  .definition header button.close {
    display: grid;
    place-items: center;
    width: 32px;
    height: 32px;
    flex-shrink: 0;
    border-radius: 50%;
    font: 22px/1 system-ui;
    color: var(--muted);
  }
  .definition.dark {
    --muted: #cbc6b9;
    --active: #ffad83;
    --selected: #523629;
    --hover: #433f36;
    --focus: #e7b26a;
    color-scheme: dark;
    background: #282923;
    border-color: #6a675c;
    color: #faf5e7;
  }
  .definition.dark header { border-color: #565246; }
  .definition button:hover { background: var(--hover); }
  .definition button:focus-visible { outline: 2px solid var(--focus); outline-offset: 1px; }
  .definition > div { min-height: 0; overflow: auto; }
  .definition > div:focus { outline: none; }
  .definition.selectable { padding: 14px 16px 12px; }
  .definition.selectable header { margin-bottom: 0; }
  .definition.selectable p {
    display: block;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    margin: 4px 0;
    min-height: 32px;
    color: var(--muted);
    font: 13px/32px system-ui, sans-serif;
  }
  .definition.selectable p:has(button) { display: flex; line-height: 1.45; }
  .definition p button {
    flex-shrink: 0;
    height: 32px;
    padding: 0 4px;
    color: var(--active);
    font-weight: 600;
  }
  .definition ol {
    margin: 0 -6px;
    padding: 3px;
    overflow-y: auto;
    scroll-padding-block: 4px;
    overscroll-behavior: contain;
    min-height: 48px;
    list-style: none;
    counter-reset: sense;
  }
  .definition li { counter-increment: sense; }
  .definition li + li { margin-top: 3px; }
  .definition li button {
    display: grid;
    grid-template-columns: 2em minmax(0, 1fr) 1em;
    align-items: baseline;
    width: 100%;
    min-height: 42px;
    padding: 8px 12px;
    text-align: start;
    overflow-wrap: anywhere;
  }
  .definition li button::before {
    content: counter(sense, decimal-leading-zero);
    font: 12px/1 system-ui, sans-serif;
    font-variant-numeric: tabular-nums;
    color: var(--muted);
  }
  .definition li [aria-pressed=true] {
    font-weight: 600;
    background: var(--selected);
    color: var(--active);
  }
  .definition li [aria-pressed=true]::before { color: inherit; }
  .definition li [aria-pressed=true]::after {
    content: "";
    align-self: center;
    justify-self: end;
    width: 5px;
    height: 10px;
    border: solid currentColor;
    border-width: 0 1.8px 1.8px 0;
    transform: translateY(-2px) rotate(45deg);
  }
  .definition.narrow { border-radius: 10px; }
  /* Short frames keep the action row fixed while the list scrolls. */
  .definition.compact {
    display: grid;
    grid-template: 32px minmax(0, 1fr) / minmax(0, 1fr) auto auto 32px;
    gap: 2px 8px;
    align-items: center;
    padding: 4px 12px;
  }
  .definition.compact header { display: contents; }
  .definition.compact strong { grid-area: 1 / 1; font-size: 19px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .definition.compact header button.add-card { grid-area: 1 / 3; padding: 0 7px; }
  .definition.compact header button.close { grid-area: 1 / 4; }
  .definition.compact p:not(:has(button)) { display: none; }
  .definition.compact p { grid-area: 1 / 2; margin: 0; }
  .definition.compact p span { display: none; }
  .definition.compact ol { grid-area: 2 / 1 / 3 / -1; align-self: stretch; min-height: 0; }
  .definition.compact li button { min-height: 36px; padding-block: 5px; }
`;

/** Keep the definition adjacent to its own word, even inside a scrolling article. */
export function openGloss(shadow: ShadowRoot, anchor: HTMLElement, details: GlossDetails, dismissed: () => void): OpenGloss {
  const doc = anchor.ownerDocument;
  const view = doc.defaultView!;
  const events = new AbortController();
  const panel = doc.createElement("section");
  panel.className = "definition";
  panel.classList.toggle("dark", isDarkSurface(anchor.parentElement ?? anchor));
  panel.dataset.glossaExpandedGloss = "1";
  panel.setAttribute("role", "dialog");
  panel.lang = "zh-CN";
  panel.setAttribute("aria-label", `${details.word}：完整释义`);
  const header = doc.createElement("header");
  const word = doc.createElement("strong");
  word.lang = "en";
  word.textContent = details.word;
  const closeButton = doc.createElement("button");
  closeButton.type = "button";
  closeButton.className = "close";
  closeButton.textContent = "×";
  closeButton.setAttribute("aria-label", "关闭释义");
  const options = { signal: events.signal, capture: true };
  header.append(word);
  const addCard = details.addCard;
  if (addCard) {
    const add = doc.createElement("button");
    add.type = "button";
    add.className = "add-card";
    add.textContent = "加入 Anki";
    add.addEventListener("click", event => {
      if (!isUserInput(event)) return;
      event.stopPropagation();
      close();
      addCard();
    }, options);
    header.append(add);
  }
  header.append(closeButton);
  let initialFocus: HTMLElement;
  if (details.definitions?.length) {
    panel.classList.add("selectable");
    const tip = doc.createElement("p");
    tip.id = "definition-tip";
    const hint = doc.createElement("span");
    if (!details.chosenDefinition) tip.append("点选本句的词义");
    hint.textContent = details.chosenDefinition ? "制卡时只用所选词义" : "，制卡时也用它。";
    tip.append(hint);
    panel.setAttribute("aria-describedby", tip.id);
    if (details.chosenDefinition) {
      const reset = doc.createElement("button");
      reset.type = "button";
      reset.textContent = "恢复自动";
      reset.addEventListener("click", event => { if (isUserInput(event)) choose(undefined); }, options);
      tip.append(reset);
    }

    const list = doc.createElement("ol");
    const buttons = details.definitions.map(definition => {
      const item = doc.createElement("li");
      const button = doc.createElement("button");
      button.type = "button";
      button.textContent = definition;
      button.setAttribute("aria-label", definition);
      button.setAttribute("aria-pressed", String(definition === details.chosenDefinition));
      button.addEventListener("click", event => { if (isUserInput(event)) choose(definition); }, options);
      item.append(button);
      list.append(item);
      return button;
    });
    panel.append(tip, list);
    // Rotation or a shorter frame can change both the visible height and
    // the size of every row. Ordinary list scrolling should stay untouched.
    const resize = new ResizeObserver(() => {
      const focused = shadow.activeElement;
      if (focused && list.contains(focused)) focused.scrollIntoView({ block: "nearest" });
    });
    resize.observe(list);
    events.signal.addEventListener("abort", () => resize.disconnect());
    initialFocus = buttons.find(button => button.getAttribute("aria-pressed") === "true") ?? buttons[0]!;
    for (const button of buttons) button.tabIndex = button === initialFocus ? 0 : -1;
    list.addEventListener("keydown", event => {
      const index = buttons.indexOf(event.target as HTMLButtonElement);
      if (index < 0) return;
      const last = buttons.length - 1;
      const next = event.key === "ArrowDown" ? Math.min(last, index + 1)
        : event.key === "ArrowUp" ? Math.max(0, index - 1)
        : event.key === "Home" ? 0 : event.key === "End" ? last : undefined;
      if (next === undefined) return;
      event.preventDefault();
      event.stopPropagation();
      buttons[index]!.tabIndex = -1;
      buttons[next]!.tabIndex = 0;
      buttons[next]!.focus();
    }, options);
  } else {
    const content = doc.createElement("div");
    content.textContent = details.display;
    content.tabIndex = -1;
    panel.append(content);
    initialFocus = content;
  }
  // Focus starts on the meaning. Tab proceeds to Add, then Close, without
  // traversing the rest of the senses or trapping focus in the dialog.
  panel.append(header);
  shadow.append(panel);
  anchor.setAttribute("aria-expanded", "true");

  let frame: number | undefined;
  function choose(definition: string | undefined): void {
    close();
    details.choose(definition);
  }
  function close(): void {
    if (events.signal.aborted) return;
    events.abort();
    if (frame !== undefined) view.cancelAnimationFrame(frame);
    // Entering print preview hides this panel, which can drop focus to the
    // body. Return to the word unless the reader has focused another control.
    const restoreFocus = panel.contains(shadow.activeElement) || doc.activeElement === doc.body;
    panel.remove();
    anchor.setAttribute("aria-expanded", "false");
    dismissed();
    if (restoreFocus && anchor.isConnected) anchor.focus({ preventScroll: true });
  }
  function position(): void {
    frame = undefined;
    const rect = anchor.getBoundingClientRect();
    const viewport = view.visualViewport;
    const width = viewport?.width ?? view.innerWidth;
    const height = viewport?.height ?? view.innerHeight;
    const x = viewport?.offsetLeft ?? 0;
    const y = viewport?.offsetTop ?? 0;
    if (!anchor.isConnected || rect.bottom <= y || rect.top >= y + height || rect.left >= x + width || rect.right <= x) {
      close();
      return;
    }
    const narrow = width <= 520;
    const source = anchor.parentElement!.getBoundingClientRect();
    const below = source.bottom + 8;
    const roomAbove = rect.top - y - 20;
    const roomBelow = y + height - below - 12;
    const roomLeft = source.left - x - 24;
    const roomRight = x + width - source.right - 24;
    const verticalRoom = Math.max(roomAbove, roomBelow);
    const beside = !narrow && verticalRoom < 190 && Math.max(roomLeft, roomRight) >= 244;
    // If even the compact header and one row would cover half a line,
    // give the word and the scrollable list the full height of this frame.
    const centered = !!details.definitions?.length && !beside && verticalRoom < 90;
    const maxWidth = beside ? Math.max(roomLeft, roomRight) : Math.max(0, width - 24);
    const available = beside || centered ? height - 24 : Math.max(90, verticalRoom);
    panel.classList.toggle("compact", !!details.definitions?.length && available < 185);
    panel.classList.toggle("narrow", narrow);
    panel.style.width = narrow ? maxWidth + "px" : "max-content";
    panel.style.maxWidth = Math.min(narrow ? maxWidth : 360, maxWidth) + "px";
    panel.style.maxHeight = Math.max(0, Math.min(420, height - 24, available)) + "px";
    const { width: w, height: h } = panel.getBoundingClientRect();
    let left = Math.max(x + 12, Math.min(x + width - w - 12, (rect.left + rect.right - w) / 2));
    let top: number;
    if (beside) {
      left = roomRight >= roomLeft ? source.right + 12 : source.left - w - 12;
      top = (source.top + source.bottom - h) / 2;
    } else if (centered) {
      top = y + (height - h) / 2;
    } else if (narrow) {
      // Dock a full-width panel to the edge farther from the current sentence.
      top = roomBelow >= roomAbove ? y + height - h - 12 : y + 12;
    } else {
      top = roomAbove >= h || roomAbove > roomBelow ? rect.top - h - 8 : below;
    }
    panel.style.left = left + "px";
    panel.style.top = Math.max(y + 12, Math.min(y + height - h - 12, top)) + "px";
  }
  function reposition(): void {
    if (frame === undefined) frame = view.requestAnimationFrame(position);
  }

  panel.addEventListener("keydown", event => {
    if (event.key === "Enter" && event.repeat) event.preventDefault();
  }, options);
  closeButton.addEventListener("click", close, options);
  doc.addEventListener("keydown", event => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    close();
  }, options);
  function dismissOutside(event: Event): void {
    const targets = event.composedPath();
    if (!targets.includes(panel) && !targets.includes(anchor)) close();
  }
  doc.addEventListener("pointerdown", dismissOutside, options);
  doc.addEventListener("focusin", dismissOutside, options);
  doc.addEventListener("scroll", reposition, { ...options, passive: true });
  for (let root = anchor.getRootNode(); root instanceof ShadowRoot; root = root.host.getRootNode()) {
    root.addEventListener("scroll", reposition, { ...options, passive: true });
  }
  view.addEventListener("resize", reposition, options);
  view.visualViewport?.addEventListener("resize", reposition, options);
  view.visualViewport?.addEventListener("scroll", reposition, options);
  position();
  initialFocus.focus({ preventScroll: true });
  if (details.definitions?.length) initialFocus.scrollIntoView({ block: "nearest" });
  return { close };
}
