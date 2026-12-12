import { createInlineStyles } from "../content/inlineStyles";
import { applyAppearance, createInlineWord, showInlineLabel } from "../content/inlineWord";
import { DEFAULT_SETTINGS, type AppearanceSettings } from "./types";

const installStyles = createInlineStyles(document);

/** Use the article renderer without scanning the page, sending text or recording a lesson. */
export function createReadingSample(container: HTMLElement) {
  installStyles(document);
  const words = Array.from(container.querySelectorAll<HTMLElement>("[data-meaning]"), (host, index) => {
    const text = host.textContent!;
    const word = createInlineWord(document, `sample-${container.id}-${index}`, text, DEFAULT_SETTINGS.appearance);
    const display = host.dataset.meaning!;
    word.surface.textContent = text;
    showInlineLabel(word, display);
    word.wrapper.dataset.glossaStatus = "ready";
    word.wrapper.dataset.glossaDisplayKind = "gloss";
    word.wrapper.setAttribute("aria-label", `${text}：${display}`);
    if (host.dataset.feedback) word.wrapper.dataset.glossaFeedback = host.dataset.feedback;
    host.replaceChildren(word.wrapper);
    return { text, host, word };
  });
  return {
    setAppearance(appearance: AppearanceSettings) {
      for (const { word } of words) applyAppearance(word.wrapper, appearance);
    },
    showAnnotations(enabled: boolean, known?: ReadonlySet<string>) {
      for (const { host, text, word } of words) {
        if (enabled && !known?.has(text.toLowerCase())) host.replaceChildren(word.wrapper);
        else host.textContent = text;
      }
    }
  };
}
