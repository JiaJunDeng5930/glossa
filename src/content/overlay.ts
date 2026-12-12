import { cardNoticeStyle, createCardNotices } from "./cardNotices";
import { isReadableText } from "./readability";
import { applyAppearance, createInlineWord, showInlineLabel, type InlineWord } from "./inlineWord";
import { createInlineStyles } from "./inlineStyles";
import { createDuplicateCardPrompt, duplicatePromptStyle } from "./duplicateCardPrompt";
import { GlossNavigation } from "./glossNavigation";
import { isUserInput } from "./userInput";
import { openGloss, popoverStyle, type OpenGloss } from "./glossPopover";
import { DEFAULT_SETTINGS, type AppearanceSettings, type GlossTokenPayload } from "../shared/types";
import GLOSSA_THEME from "../shared/theme.json";
import { userMessageForError } from "../shared/userMessages";
import type { ScannedToken } from "./scanner";
import { captureReadingPosition } from "./readingPosition";
import { occurrencesFor } from "./occurrence";
import { validateTokenForRender } from "./range";
import { glossRefreshKey } from "./scanner";

// Preserve the complete choice in the popover, accessible name and card.
// A specialist marker or a long parenthesis should not consume the entire
// label on a short word. Keep parentheticals that change the word itself.
function inlineDefinition(display: string): string {
  const core = display.replace(/^(?:(?:\[[^\]]{1,12}\]|【[^】]{1,12}】)\s*)+/, "");
  if (!/\p{Script=Han}/u.test(core)) return display;
  return core.replace(/^(\p{Script=Han}{2,6})\s*(?:（[^（）]{4,}）|\([^()]{4,}\))$/u, "$1");
}

export interface GlossOverlay {
  duplicateCard: ReturnType<typeof createDuplicateCardPrompt>;
  readonly hasWords: boolean;
  applyTokenOutcome(token: ScannedToken | undefined, outcome: GlossTokenPayload, scanVersion: number): RenderSummary;
  applyStalePendingOutcome(outcome: GlossTokenPayload): RenderSummary;
  chosenDefinition(token: ScannedToken): string | undefined;
  applyCardFeedback(input: CardFeedbackInput): RenderSummary;
  setSelectionMode(active: boolean): void;
  setAppearance(appearance: AppearanceSettings): void;
  markStalePendingAsError(tokenIds: Iterable<string>, message: string): void;
  keepReadingPosition(): void;
  clear(options?: { preserveChoices?: boolean; keepPosition?: boolean }): void;
  pruneDisconnected(): number;
  ownsMutation(mutation: MutationRecord): boolean;
  refreshKeys(): Set<string>;
}

export interface RenderSummary {
  result: "rendered" | "updated" | "hidden" | "preserved" | "skipped";
  reason?: "missing-token" | "stale-token" | "stale-scan" | "detached-node" | "changed-text" | "invisible-range" | "overlap";
}

export type CardFeedback = "card-pending" | "card-success" | "card-error" | "card-unknown" | "card-cancelled";

export interface CardFeedbackInput {
  tokenId: string;
  token?: ScannedToken;
  feedback: CardFeedback;
  message?: string;
}

type GlossState = { status: "none" | "pending" | "hidden" } | { status: "ready"; display: string; definitions?: string[] } | { status: "error"; message: string };
type FeedbackState = { status: "none" } | { status: Exclude<CardFeedback, "card-cancelled">; message?: string };
interface RenderedOccurrence extends InlineWord {
  token: ScannedToken;
  gloss: GlossState;
  feedback: FeedbackState;
  chosenDefinition?: string;
  successTimer?: ReturnType<typeof globalThis.setTimeout>;
}

export function createGlossOverlay(
  doc: Document,
  appearance: AppearanceSettings = DEFAULT_SETTINGS.appearance,
  onNewLearningWord?: () => void,
  onAddCard?: (token: ScannedToken) => void
): GlossOverlay {
  const registry = occurrencesFor(doc);
  const host = doc.createElement("div");
  host.id = "glossa-overlay";
  host.dataset.glossaOwned = "1";
  host.className = "notranslate";
  host.setAttribute("translate", "no");
  applyAppearance(host, appearance);
  const shadow = host.attachShadow({ mode: "open" });
  const style = doc.createElement("style");
  style.textContent = `
    :host {
      all: initial !important;
      display: block !important;
      position: fixed !important;
      inset: 0 !important;
      pointer-events: none !important;
      z-index: 2147483647 !important;
      font-family: var(--glossa-font-family);
    }
    .selection-veil {
      position: fixed;
      inset: 0;
      background: ${GLOSSA_THEME.selectionWash};
      opacity: 0;
      pointer-events: none;
      transition: opacity 160ms ease;
    }
    :host([data-glossa-selecting="true"]) .selection-veil {
      opacity: 1;
    }
    .selection-note {
      position: fixed;
      bottom: 18px;
      left: 18px;
      box-sizing: border-box;
      max-width: min(320px, calc(100vw - 36px));
      padding: 11px 14px;
      border: 1px solid rgba(23, 24, 20, 0.32);
      border-top: 2px solid ${GLOSSA_THEME.accent};
      border-radius: 5px;
      background: rgba(250, 248, 241, 0.98);
      color: #171814;
      font: 720 13px/1.4 ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, Segoe UI, sans-serif;
      letter-spacing: 0.01em;
      box-shadow: 0 16px 36px rgba(23, 24, 20, 0.14);
      opacity: 0;
      transform: translateY(-6px);
      transition: opacity 160ms ease, transform 160ms ease;
    }
    :host([data-glossa-selecting="true"]) .selection-note {
      opacity: 1;
      transform: translateY(0);
    }
  `;
  style.textContent += popoverStyle + duplicatePromptStyle + cardNoticeStyle + `
    @media print {
      :host { display: none !important; }
    }
    @media (prefers-reduced-motion: reduce) {
      .selection-veil,
      .selection-note {
        transition: none;
      }
    }
  `;
  const veil = doc.createElement("div");
  veil.className = "selection-veil";
  veil.dataset.glossaOwned = "1";
  veil.setAttribute("aria-hidden", "true");
  const selectionNote = doc.createElement("div");
  selectionNote.className = "selection-note";
  selectionNote.dataset.glossaOwned = "1";
  selectionNote.setAttribute("aria-hidden", "true");
  selectionNote.textContent = "点击单词，加入 Anki";
  if (doc.defaultView?.CSSStyleSheet?.prototype.replaceSync && "adoptedStyleSheets" in shadow) {
    const sheet = new doc.defaultView.CSSStyleSheet();
    sheet.replaceSync(style.textContent);
    shadow.adoptedStyleSheets.push(sheet);
  } else {
    shadow.append(style);
  }
  shadow.append(veil, selectionNote);
  const duplicateCard = createDuplicateCardPrompt(shadow);
  const notices = createCardNotices(shadow);
  doc.documentElement.append(host);
  const rendered = new Map<string, RenderedOccurrence>();
  const navigation = new GlossNavigation();
  // While annotations are off, keep just the reader's explicit choices.
  // An occurrence ID alone can survive a framework edit to the sentence.
  const pausedChoices = new Map<string, { context: string; definition: string }>();
  function pausedChoice(token: ScannedToken): string | undefined {
    const paused = pausedChoices.get(token.id);
    if (!paused) return undefined;
    if (paused.context === glossRefreshKey(token)) return paused.definition;
    pausedChoices.delete(token.id);
    return undefined;
  }

  let expandedGloss: { record: RenderedOccurrence; popover: OpenGloss } | undefined;
  const pendingExpansionChecks = new Set<RenderedOccurrence>();
  let preserveUntil = 0;
  let restorePosition: ReturnType<typeof captureReadingPosition>;
  let expansionCheckFrame: number | undefined;
  function scheduleGlossExpansion(record: RenderedOccurrence): void {
    pendingExpansionChecks.add(record);
    if (expansionCheckFrame !== undefined) return;
    expansionCheckFrame = doc.defaultView?.requestAnimationFrame(() => {
      expansionCheckFrame = undefined;
      restorePosition?.(true);
      restorePosition = undefined;
      const records = [...pendingExpansionChecks].filter(item => rendered.get(item.token.id) === item && item.label.isConnected);
      pendingExpansionChecks.clear();
      // Keep layout reads out of synchronous rendering, which runs inside incremental page discovery.
      const viewportLimit = (doc.defaultView?.innerWidth ?? Infinity) * .4;
      const layout = records.map(({ label, width, box, gloss, feedback, chosenDefinition }) => {
        if (gloss.status !== "ready" || feedback.status === "card-pending") return { expandable: false };
        const first = gloss.definitions?.[0];
        // Measure the unabridged pair independently of the visible version.
        // Otherwise hiding the second meaning would trigger an endless resize.
        const pair = !chosenDefinition && first && gloss.display.startsWith(first + "、");
        const compact = pair && width.scrollWidth > Math.min(box.clientWidth, viewportLimit);
        const full = width.dataset.glossaVisual!;
        const meaning = compact ? first : chosenDefinition ?? gloss.display;
        const prefix = full.slice(0, -(chosenDefinition ?? gloss.display).length);
        const visual = prefix + inlineDefinition(meaning);
        return { expandable: !!first || visual !== full || label.scrollWidth > label.clientWidth, visual };
      });
      records.forEach((record, index) => {
        const { expandable, visual } = layout[index]!;
        if (visual && record.label.dataset.glossaVisual !== visual) record.label.dataset.glossaVisual = visual;
        applyGlossExpansion(record, expandable);
      });
    });
  }
  function applyGlossExpansion(record: RenderedOccurrence, truncated: boolean): void {
    const { label, wrapper } = record;
    if (truncated) wrapper.dataset.glossaExpandable = "true";
    else delete wrapper.dataset.glossaExpandable;
    if (record.gloss.status === "ready" && (onAddCard || truncated)) {
      const busy = record.feedback.status === "card-pending";
      label.setAttribute("role", "button");
      label.setAttribute("aria-haspopup", "dialog");
      label.setAttribute("aria-label", busy ? wrapper.title : `${wrapper.title}；展开释义`);
      label.setAttribute("aria-description", "用左右方向键切换单词。");
      label.setAttribute("aria-expanded", String(expandedGloss?.record === record));
      if (busy) label.setAttribute("aria-disabled", "true");
      else label.removeAttribute("aria-disabled");
      navigation.register(label);
    } else if (label.hasAttribute("role")) {
      if (expandedGloss?.record === record) closeExpandedGloss();
      navigation.remove(label);
      for (const name of ["role", "tabindex", "aria-label", "aria-description", "aria-disabled", "aria-expanded", "aria-haspopup"]) {
        label.removeAttribute(name);
      }
    }
  }
  const labelResizeObserver = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(entries => {
    for (const entry of entries) {
      const target = (entry.target as HTMLElement).dataset;
      const record = rendered.get(target.glossaTokenLabel ?? target.glossaToken ?? target.glossaBox ?? "");
      if (record) scheduleGlossExpansion(record);
    }
  });
  doc.fonts?.addEventListener("loadingdone", () => {
    for (const record of rendered.values()) scheduleGlossExpansion(record);
  });

  function closeExpandedGloss(): void {
    expandedGloss?.popover.close();
  }

  function toggleExpandedGloss(record: RenderedOccurrence): void {
    const wasOpen = expandedGloss?.record === record;
    closeExpandedGloss();
    if (wasOpen || record.gloss.status !== "ready" || record.feedback.status === "card-pending"
      || record.label.getAttribute("role") !== "button") return;
    const popover = openGloss(shadow, record.label, {
      word: record.token.surface,
      display: record.gloss.display,
      definitions: record.gloss.definitions,
      chosenDefinition: record.chosenDefinition,
      addCard: onAddCard && (() => {
        if (rendered.get(record.token.id) === record && registry.valid(record.token)) onAddCard(record.token);
      }),
      choose(definition) {
        if (rendered.get(record.token.id) !== record || !registry.valid(record.token)) return;
        // Keep the original ranking intact so the reader can undo the choice.
        if (definition === undefined) delete record.chosenDefinition;
        else record.chosenDefinition = definition;
        commit(record, record.gloss, record.feedback);
      }
    }, () => { expandedGloss = undefined; });
    expandedGloss = { record, popover };
  }

  const installStyle = createInlineStyles(doc);

  function prune(): number {
    notices.prune();
    let count = 0;
    for (const [id, record] of rendered) {
      if (record.wrapper.isConnected && registry.valid(record.token)) continue;
      if (expandedGloss?.record === record) closeExpandedGloss();
      pendingExpansionChecks.delete(record);
      navigation.remove(record.label);
      labelResizeObserver?.unobserve(record.label);
      labelResizeObserver?.unobserve(record.box);
      globalThis.clearTimeout(record.successTimer);
      rendered.delete(id);
      registry.unwrap(id);
      count++;
    }
    return count;
  }
  function ensure(token: ScannedToken): RenderedOccurrence | undefined {
    const existing = rendered.get(token.id);
    if (existing) return existing;
    if (!registry.token(token.id)) registry.register(token);
    if (!registry.valid(token)) return undefined;
    const location = registry.locate(token);
    if (!location) return undefined;
    if (!registry.hasCurrentGeometry(token)) {
      const validation = validateTokenForRender(token, token.scanVersion);
      validation.range?.detach();
      if (!validation.ok) return undefined;
    }
    const root = location.node.getRootNode();
    if (root instanceof Document || root instanceof ShadowRoot) { registry.observe(root); registry.mutate(() => installStyle(root)); }
    const { wrapper, box, surface, label, width } = createInlineWord(doc, token.id, token.surface, appearance, token);
    const link = location.node.parentElement?.closest("a");
    if (link) {
      wrapper.dataset.glossaInLink = "1";
      // Decorations do not propagate through the inline-block wrapper.
      const linkStyle = doc.defaultView?.getComputedStyle(link);
      if (linkStyle) {
        surface.style.setProperty("--glossa-link-decoration", linkStyle.textDecoration);
        surface.style.setProperty("--glossa-link-offset", linkStyle.textUnderlineOffset);
      }
    }
    if (!registry.wrap(token, { wrapper, box, surface })) return undefined;
    const record: RenderedOccurrence = { token, wrapper, box, surface, label, width, gloss: { status: "none" }, feedback: { status: "none" } };
    // The annotation is a separate activation target; source clicks retain the host link action.
    label.addEventListener("focus", () => navigation.focus(label));
    label.addEventListener("click", event => {
      if (!isUserInput(event) || label.getAttribute("role") !== "button") return;
      event.preventDefault(); event.stopPropagation(); toggleExpandedGloss(record);
    });
    label.addEventListener("keydown", event => {
      if (!isUserInput(event) || label.getAttribute("role") !== "button" || navigation.move(label, event)) return;
      if (event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) toggleExpandedGloss(record);
    });
    rendered.set(token.id, record);
    labelResizeObserver?.observe(label);
    labelResizeObserver?.observe(box);
    return record;
  }
  function commit(record: RenderedOccurrence, gloss: GlossState, feedback: FeedbackState): RenderSummary {
    // Expiring card feedback must not dismiss a definition being read.
    if (expandedGloss?.record === record && (record.gloss !== gloss || feedback.status === "card-pending")) closeExpandedGloss();
    record.gloss = gloss; record.feedback = feedback;
    if (gloss.status === "ready") {
      const choice = record.chosenDefinition ?? pausedChoice(record.token);
      if (choice !== undefined) {
        pausedChoices.delete(record.token.id);
        if (gloss.definitions?.includes(choice)) record.chosenDefinition = choice;
        else delete record.chosenDefinition;
      }
    }
    if (feedback.status === "none" && (gloss.status === "none" || gloss.status === "hidden")) {
      pendingExpansionChecks.delete(record);
      navigation.remove(record.label);
      labelResizeObserver?.unobserve(record.label);
      labelResizeObserver?.unobserve(record.box);
      registry.unwrap(record.token.id); rendered.delete(record.token.id); return { result: "hidden" };
    }
    const kind = feedback.status !== "card-pending" && gloss.status === "ready" ? "gloss" : "feedback";
    const display = feedback.status === "card-pending" ? "..."
      : gloss.status === "ready" ? `${feedback.status !== "none" ? `${feedbackFallback(feedback.status)} ` : ""}${record.chosenDefinition ?? gloss.display}`
      : feedback.status !== "none" ? feedbackFallback(feedback.status)
      : gloss.status === "pending" ? "..." : "×";
    const message = feedback.status !== "none" && feedback.message ? feedback.message
      : feedback.status === "card-pending" ? `${record.token.surface}：正在加入 Anki`
      : feedback.status === "card-success" ? `${record.token.surface}：已加入 Anki`
      : feedback.status === "card-error" ? `${record.token.surface}：加入 Anki 失败`
      : feedback.status === "card-unknown" ? `${record.token.surface}：无法确认是否已加入 Anki`
      : gloss.status === "error" ? gloss.message
      : gloss.status === "pending" ? `${record.token.surface}：正在生成释义` : `${record.token.surface}：${display}`;
    registry.mutate(() => {
      showInlineLabel(record, display);
      record.wrapper.dataset.glossaDisplayKind = kind;
      record.wrapper.dataset.glossaStatus = gloss.status;
      if (feedback.status === "none") delete record.wrapper.dataset.glossaFeedback;
      else record.wrapper.dataset.glossaFeedback = feedback.status;
      record.wrapper.title = message; record.wrapper.setAttribute("aria-label", message);
      scheduleGlossExpansion(record);
    });
    return { result: "updated" };
  }
  function glossFor(outcome: GlossTokenPayload): GlossState {
    if (outcome.status === "ready") {
      const { display, definitions } = outcome.item;
      return { status: "ready", display, ...(definitions ? { definitions } : {}) };
    }
    if (outcome.status === "error") return { status: "error", message: userMessageForError(outcome.error, "ai") };
    return { status: outcome.status };
  }
  return {
    duplicateCard,
    keepReadingPosition() { preserveUntil = performance.now() + 750; },
    get hasWords() { return rendered.size > 0 || notices.active; },
    applyTokenOutcome(token, outcome, version) {
      if (!token) return { result: "skipped", reason: "missing-token" };
      if (token.scanVersion !== version) return { result: "skipped", reason: "stale-scan" };
      if (!registry.token(token.id)) registry.register(token);
      if (!registry.valid(token)) return { result: "skipped", reason: "changed-text" };
      const existing = rendered.get(token.id);
      if (!existing && outcome.status === "hidden") return { result: "hidden" };
      // Sample immediately before the first insertion, never while waiting
      // for the dictionary. Do not follow subsequent scrolling or late jobs.
      if (!existing && preserveUntil > 0) {
        if (performance.now() < preserveUntil) restorePosition = captureReadingPosition(doc);
        preserveUntil = 0;
      }
      const record = existing ?? ensure(token);
      if (!record) {
        if (expansionCheckFrame === undefined) restorePosition = undefined;
        return { result: "skipped", reason: "invisible-range" };
      }
      const result = commit(record, glossFor(outcome), record.feedback);
      return !existing && result.result === "updated" ? { result: "rendered" } : result;
    },
    applyStalePendingOutcome(outcome) {
      const record = rendered.get(outcome.tokenId);
      if (!record || record.gloss.status !== "pending") return { result: "skipped", reason: "missing-token" };
      if (!registry.valid(record.token)) return { result: "skipped", reason: "changed-text" };
      if (outcome.status === "pending") return { result: "preserved" };
      return commit(record, glossFor(outcome), record.feedback);
    },
    chosenDefinition(token) {
      const record = rendered.get(token.id);
      if (!record?.chosenDefinition) return pausedChoice(token);
      return record.gloss.status === "ready" && registry.valid(record.token) ? record.chosenDefinition : undefined;
    },
    applyCardFeedback(input) {
      const existing = rendered.get(input.tokenId);
      notices.remove(input.tokenId);
      globalThis.clearTimeout(existing?.successTimer);
      if (input.feedback === "card-cancelled") return existing ? commit(existing, existing.gloss, { status: "none" }) : { result: "skipped", reason: "missing-token" };
      const token = input.token ?? registry.token(input.tokenId);
      if (!token) return { result: "skipped", reason: "missing-token" };
      if (!registry.token(token.id)) registry.register(token);
      if (!registry.valid(token)) return { result: "skipped", reason: "changed-text" };
      if (!existing && token.readingPolicy === "selection") {
        const location = registry.locate(token);
        if (location && !isReadableText(location.node, "automatic")) {
          notices.show(token, input.feedback, input.message);
          return { result: "rendered" };
        }
      }
      if (input.feedback === "card-error" || input.feedback === "card-unknown") {
        notices.show(token, input.feedback, input.message);
      }
      const record = existing ?? ensure(token);
      if (!record) return { result: "skipped", reason: "invisible-range" };
      const result = commit(record, record.gloss, { status: input.feedback, ...(input.message ? { message: input.message } : {}) });
      if (input.feedback === "card-success") {
        // Restore the gloss after feedback. A manual selection may not have
        // had a gloss before this card made it part of the learning window.
        record.successTimer = globalThis.setTimeout(() => {
          if (rendered.get(input.tokenId) !== record || record.feedback.status !== "card-success") return;
          const restored = commit(record, record.gloss, { status: "none" });
          if (restored.result === "hidden") onNewLearningWord?.();
        }, 1800);
      }
      return !existing && result.result === "updated" ? { result: "rendered" } : result;
    },
    setSelectionMode(active) {
      selectionNote.setAttribute("aria-hidden", String(!active));
      if (active) host.dataset.glossaSelecting = "true";
      else delete host.dataset.glossaSelecting;
    },
    setAppearance(next) { appearance = next; registry.mutate(() => { applyAppearance(host, next); for (const record of rendered.values()) { applyAppearance(record.wrapper, next); scheduleGlossExpansion(record); } }); },
    markStalePendingAsError(ids, message) { for (const id of ids) { const record = rendered.get(id); if (record?.gloss.status === "pending" && registry.valid(record.token)) commit(record, { status: "error", message }, record.feedback); } },
    clear(options) {
      preserveUntil = 0;
      restorePosition = undefined;
      const restore = options?.keepPosition && rendered.size ? captureReadingPosition(doc) : undefined;
      if (!options?.preserveChoices) pausedChoices.clear();
      duplicateCard.cancel();
      notices.clear();
      closeExpandedGloss();
      labelResizeObserver?.disconnect();
      if (expansionCheckFrame !== undefined) doc.defaultView?.cancelAnimationFrame(expansionCheckFrame);
      expansionCheckFrame = undefined;
      pendingExpansionChecks.clear();
      for (const [id, record] of rendered) {
        if (options?.preserveChoices && record.chosenDefinition) {
          pausedChoices.set(id, { context: glossRefreshKey(record.token), definition: record.chosenDefinition });
        }
        globalThis.clearTimeout(record.successTimer);
        registry.unwrap(id);
      }
      navigation.clear();
      rendered.clear();
      restore?.();
    },
    pruneDisconnected: prune,
    ownsMutation(record) { return registry.ownsMutation(record); },
    refreshKeys() { return new Set(Array.from(rendered.values()).filter(record => record.gloss.status === "ready" && registry.valid(record.token)).map(record => glossRefreshKey(record.token))); }
  };
}

function feedbackFallback(feedback: Exclude<CardFeedback, "card-cancelled">): string {
  if (feedback === "card-pending") {
    // The compact ellipsis is the visible in-page signal; title and aria-label carry the semantic detail.
    return "...";
  }
  return feedback === "card-success" ? "✓" : feedback === "card-unknown" ? "?" : "×";
}
