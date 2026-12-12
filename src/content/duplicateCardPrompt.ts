import { isUserInput } from "./userInput";
import { isDarkSurface } from "./pageTheme";

export const duplicatePromptStyle = `
  .duplicate-card {
    display: grid;
    position: fixed;
    z-index: 1;
    top: max(16px, env(safe-area-inset-top));
    right: max(16px, env(safe-area-inset-right));
    box-sizing: border-box;
    grid-template-columns: minmax(0, 1fr) auto auto;
    align-items: center;
    gap: 10px;
    width: min(440px, calc(100vw - 32px));
    max-height: calc(100dvh - 32px);
    padding: 16px;
    overflow: auto;
    overscroll-behavior: contain;
    border: 1px solid #c9c1ae;
    border-radius: 6px;
    background: #fffdf6;
    color: #211f1a;
    font: 500 14px/1.45 system-ui, sans-serif;
    direction: ltr;
    box-shadow: 0 10px 35px #1f180f26, 0 2px 6px #1f180f12;
    pointer-events: auto;
  }
  .duplicate-card.dark {
    color-scheme: dark;
    background: #282923;
    color: #faf5e7;
    border-color: #6a675c;
  }
  .duplicate-card span { min-width: 0; overflow-wrap: anywhere; }
  .duplicate-card strong {
    display: block;
    margin-bottom: 3px;
    font: italic 600 20px/1.18 Georgia, serif;
  }
  .duplicate-card button {
    padding: 0 12px;
    min-height: 38px;
    border: 1px solid #9a9280;
    border-radius: 3px;
    color: inherit;
    background: transparent;
    font: 600 14px/1.3 system-ui, sans-serif;
    cursor: pointer;
  }
  .duplicate-card .create { background: #ad401f; border-color: #ad401f; color: #fff; }
  .duplicate-card button:hover { background: #92876a24; }
  .duplicate-card .create:hover { background: #923217; }
  .duplicate-card button:focus-visible { outline: 2px solid #b8791f; outline-offset: 2px; }
  .duplicate-card.dark button:focus-visible { outline-color: #e7b26a; }
  @media (max-width: 480px) {
    .duplicate-card { grid-template-columns: repeat(2, minmax(0, 1fr)); }
    .duplicate-card span { grid-column: 1 / -1; }
  }
  @media (prefers-reduced-motion: no-preference) {
    .duplicate-card::before {
      content: "";
      position: absolute;
      inset: 0 0 auto;
      height: 2px;
      background: #cb5f37;
      transform-origin: left;
      animation: countdown var(--prompt-duration) linear forwards;
    }
    @keyframes countdown { to { transform: scaleX(0); } }
  }
`;

export function createDuplicateCardPrompt(shadow: ShadowRoot) {
  const doc = shadow.ownerDocument;
  let cancelPending: (() => void) | undefined;
  const cancel = () => cancelPending?.();
  function open(input: { surface: string; timeoutMs: number; anchor?: HTMLElement }): Promise<boolean> {
    cancel();
    let previous = doc.activeElement;
    while (previous?.shadowRoot?.activeElement) previous = previous.shadowRoot.activeElement;
    const prompt = doc.createElement("section");
    prompt.className = "duplicate-card";
    prompt.classList.toggle("dark", isDarkSurface(input.anchor ?? doc.body ?? doc.documentElement));
    prompt.lang = "zh-CN";
    prompt.dataset.glossaOwned = "1";
    prompt.dataset.glossaDuplicateCardPrompt = "1";
    prompt.setAttribute("role", "dialog");
    prompt.setAttribute("aria-label", "再次加入 Anki");
    prompt.style.setProperty("--prompt-duration", input.timeoutMs + "ms");

    const text = doc.createElement("span");
    text.id = "duplicate-description";
    const word = doc.createElement("strong");
    word.lang = "en";
    word.textContent = input.surface;
    text.append(word, "已加入过 Anki，要再加一张吗？");
    prompt.setAttribute("aria-describedby", text.id);
    const confirm = doc.createElement("button");
    confirm.type = "button";
    confirm.className = "create";
    confirm.textContent = "再加一张";
    const dismiss = doc.createElement("button");
    dismiss.type = "button";
    dismiss.textContent = "取消";
    dismiss.setAttribute("aria-label", "取消加入 Anki");
    prompt.append(text, confirm, dismiss);

    return new Promise(resolve => {
      const events = new AbortController();
      const timer = globalThis.setTimeout(() => finish(false), input.timeoutMs);
      function finish(confirmed: boolean) {
        if (events.signal.aborted) return;
        events.abort();
        globalThis.clearTimeout(timer);
        cancelPending = undefined;
        const restoreFocus = prompt.contains(shadow.activeElement);
        prompt.remove();
        if (restoreFocus && previous instanceof HTMLElement && previous.isConnected && previous !== doc.body) {
          previous.focus({ preventScroll: true });
        }
        resolve(confirmed);
      }
      cancelPending = () => finish(false);
      const options = { signal: events.signal };
      confirm.addEventListener("click", event => {
        if (isUserInput(event)) finish(true);
      }, options);
      dismiss.addEventListener("click", cancel, options);
      prompt.addEventListener("keydown", event => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        event.stopPropagation();
        finish(false);
      }, options);
      shadow.append(prompt);
      if (input.anchor?.isConnected) {
        const box = prompt.getBoundingClientRect();
        const word = input.anchor.getBoundingClientRect();
        if (word.left < box.right && word.right > box.left && word.top < box.bottom
            && word.bottom + box.height + 28 < doc.defaultView!.innerHeight) {
          prompt.style.top = word.bottom + 12 + "px";
        }
      }
      confirm.focus({ preventScroll: true });
    });
  }
  return { open, cancel };
}
