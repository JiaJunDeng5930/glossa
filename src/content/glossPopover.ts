interface GlossDetails {
  word: string;
  display: string;
  definitions: string[] | undefined;
}

export interface OpenGloss {
  close(): void;
}

export const popoverStyle = `
  .definition {
    position: fixed;
    box-sizing: border-box;
    width: max-content;
    max-width: min(22rem, calc(100vw - 24px));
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
  }
  .definition ol {
    display: grid;
    gap: 3px 24px;
    padding: 0 0 0 22px;
    margin: 0;
  }
  .definition li::marker { font: 12px system-ui; color: #b65c36; }
  .definition header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    margin: -4px -6px 10px 0;
    padding-block-end: 9px;
    border-bottom: 1px solid #ded8ca;
  }
  .definition strong { font: italic 600 23px/1.25 Georgia, serif; }
  .definition button {
    display: grid;
    place-items: center;
    width: 32px;
    height: 32px;
    flex-shrink: 0;
    padding: 0;
    background: transparent;
    border: none;
    border-radius: 50%;
    font: 22px/1 system-ui;
    color: #645e50;
    cursor: pointer;
  }
  .definition button:hover { background: #efe9dc; }
  .definition button:focus-visible { outline: 2px solid #aa5d32; outline-offset: 1px; }
  @media (prefers-color-scheme: dark) {
    .definition { background: #28261f; border-color: #6a675c; color: #faf5e7; }
    .definition li::marker { color: #e8a580; }
    .definition header { border-color: #565246; }
    .definition button { color: #e2dcc9; }
    .definition button:hover { background: #433f36; }
  }
`;

/** Keep the definition adjacent to its own word, even inside a scrolling article. */
export function openGloss(shadow: ShadowRoot, anchor: HTMLElement, details: GlossDetails, dismissed: () => void): OpenGloss {
  const doc = anchor.ownerDocument;
  const view = doc.defaultView!;
  const events = new AbortController();
  const panel = doc.createElement("section");
  panel.className = "definition";
  panel.dataset.glossaExpandedGloss = "1";
  panel.setAttribute("role", "dialog");
  panel.setAttribute("aria-label", `${details.word}：完整释义`);
  const header = doc.createElement("header");
  const word = doc.createElement("strong");
  word.lang = "en";
  word.textContent = details.word;
  const closeButton = doc.createElement("button");
  closeButton.type = "button";
  closeButton.textContent = "×";
  closeButton.setAttribute("aria-label", "关闭释义");
  header.append(word, closeButton);
  const content = doc.createElement("div");
  content.lang = "zh-CN";
  if (details.definitions?.length) {
    const list = doc.createElement("ol");
    for (const definition of details.definitions) {
      const item = doc.createElement("li");
      item.textContent = definition;
      list.append(item);
    }
    content.append(list);
  } else {
    content.textContent = details.display;
  }
  panel.append(header, content);
  shadow.append(panel);
  anchor.setAttribute("aria-expanded", "true");

  let frame: number | undefined;
  function close(): void {
    if (events.signal.aborted) return;
    events.abort();
    if (frame !== undefined) view.cancelAnimationFrame(frame);
    const restoreFocus = panel.contains(shadow.activeElement);
    panel.remove();
    anchor.setAttribute("aria-expanded", "false");
    dismissed();
    if (restoreFocus && anchor.isConnected) anchor.focus({ preventScroll: true });
  }
  function position(): void {
    frame = undefined;
    const rect = anchor.getBoundingClientRect();
    const width = view.innerWidth;
    const height = view.innerHeight;
    if (!anchor.isConnected || rect.bottom <= 0 || rect.top >= height || rect.left >= width || rect.right <= 0) {
      close();
      return;
    }
    const { width: w, height: h } = panel.getBoundingClientRect();
    const left = Math.min(width - w - 12, Math.max(12, (rect.left + rect.right - w) / 2));
    const below = anchor.parentElement!.getBoundingClientRect().bottom + 8;
    const y = rect.top >= h + 20 ? rect.top - h - 8 : below;
    panel.style.left = `${Math.max(12, left)}px`;
    panel.style.top = `${Math.max(12, Math.min(height - h - 12, y))}px`;
  }
  function reposition(): void {
    if (frame === undefined) frame = view.requestAnimationFrame(position);
  }

  const options = { signal: events.signal, capture: true };
  closeButton.addEventListener("click", close, options);
  doc.addEventListener("keydown", event => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    close();
  }, options);
  doc.addEventListener("pointerdown", event => {
    const targets = event.composedPath();
    if (!targets.includes(panel) && !targets.includes(anchor)) close();
  }, options);
  doc.addEventListener("scroll", reposition, { ...options, passive: true });
  for (let root = anchor.getRootNode(); root instanceof ShadowRoot; root = root.host.getRootNode()) {
    root.addEventListener("scroll", reposition, { ...options, passive: true });
  }
  view.addEventListener("resize", reposition, options);
  position();
  closeButton.focus({ preventScroll: true });
  return { close };
}
