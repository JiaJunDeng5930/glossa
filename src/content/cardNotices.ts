import { occurrencesFor } from "./occurrence";
import type { CardFeedback } from "./overlay";
import { isDarkSurface } from "./pageTheme";
import type { ScannedToken } from "./scanner";

export const cardNoticeStyle = `
  .card-notices {
    position: fixed;
    right: max(16px, env(safe-area-inset-right));
    bottom: max(16px, env(safe-area-inset-bottom));
    max-width: min(352px, calc(100vw - 32px));
    max-height: calc(100dvh - 32px);
    display: flex;
    flex-direction: column-reverse;
    align-items: flex-end;
    gap: 8px;
    pointer-events: none;
    direction: ltr;
  }
  .card-notices p {
    margin: 0;
    padding: 12px 16px;
    box-sizing: border-box;
    max-width: 100%;
    border: 1px solid #c9c1ae;
    border-inline-start: 3px solid #9e927a;
    border-radius: 5px;
    background: #fffdf6;
    color: #211f1a;
    box-shadow: 0 8px 28px #1f180f22;
    font: 14px/1.5 system-ui, sans-serif;
    overflow-wrap: anywhere;
  }
  .card-notices strong { font: italic 600 18px/1.25 Georgia, serif; margin-right: 8px; }
  .card-notices .dark { color: #faf5e7; background: #282923; border-color: #6a675c; }
  .card-notices .card-success { border-inline-start-color: #429362; }
  .card-notices .card-error { border-inline-start-color: #cf5033; }
  .card-notices .card-unknown { border-inline-start-color: #ca9021; }
  @media (max-width: 560px) {
    :host([data-glossa-selecting]) .card-notices { bottom: 80px; }
  }
`;

interface Notice {
  token: ScannedToken;
  node: HTMLElement;
  timer?: ReturnType<typeof globalThis.setTimeout>;
}

// The result of a manual click must be readable even when splitting the
// original text would disrupt a toolbar, grid, or clipped headline.
export function createCardNotices(shadow: ShadowRoot) {
  const doc = shadow.ownerDocument;
  const registry = occurrencesFor(doc);
  const notices = new Map<string, Notice>();
  const region = doc.createElement("div");
  region.className = "card-notices";
  region.lang = "zh-CN";
  region.setAttribute("role", "status");
  region.setAttribute("aria-atomic", "false");
  shadow.append(region);

  function remove(id: string): void {
    const notice = notices.get(id);
    if (!notice) return;
    globalThis.clearTimeout(notice.timer);
    notice.node.remove();
    notices.delete(id);
  }
  return {
    get active() { return notices.size > 0; },
    show(token: ScannedToken, status: Exclude<CardFeedback, "card-cancelled">, message?: string) {
      remove(token.id);
      const node = doc.createElement("p");
      node.className = status;
      const source = registry.locate(token)?.node.parentElement;
      if (source) node.classList.toggle("dark", isDarkSurface(source));
      const word = doc.createElement("strong");
      word.lang = "en";
      word.textContent = token.surface;
      node.append(word, message ?? (status === "card-success" ? "已加入 Anki"
        : status === "card-pending" ? "正在加入 Anki…"
        : status === "card-unknown" ? "请先在 Anki 中检查是否已加入" : "加入 Anki 失败"));
      region.prepend(node);
      const notice: Notice = { node, token };
      notices.set(token.id, notice);
      if (status !== "card-pending") {
        notice.timer = globalThis.setTimeout(() => remove(token.id), status === "card-success" ? 2400 : 8000);
      }
    },
    remove,
    prune() {
      for (const [id, notice] of notices) if (!registry.valid(notice.token)) remove(id);
    },
    clear() {
      for (const id of notices.keys()) remove(id);
    }
  };
}
