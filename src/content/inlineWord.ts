import { DEFAULT_SETTINGS, type AppearanceSettings } from "../shared/types";

export interface InlineWord {
  wrapper: HTMLElement;
  label: HTMLElement;
  width: HTMLElement;
  surface: HTMLElement;
}

// Page text is moved by the occurrence registry. Examples supply their own source text.
export function createInlineWord(doc: Document, id: string, text: string, appearance: AppearanceSettings): InlineWord {
  const wrapper = doc.createElement("glossa-word");
  wrapper.dataset.glossaToken = id;
  wrapper.dataset.glossaOwned = "1";
  wrapper.dataset.glossaSurface = text;
  wrapper.className = "notranslate";
  wrapper.setAttribute("translate", "no");
  applyAppearance(wrapper, appearance);
  const label = doc.createElement("glossa-label");
  const width = doc.createElement("glossa-width");
  const surface = doc.createElement("glossa-source");
  width.setAttribute("aria-hidden", "true");
  label.lang = "zh-CN";
  label.dataset.glossaTokenLabel = id;
  label.dataset.glossaLabel = id;
  width.dataset.glossaTokenWidth = id;
  surface.dataset.glossaTokenSurface = id;
  for (const node of [label, width, surface]) { node.dataset.glossaOwned = "1"; node.setAttribute("translate", "no"); }
  wrapper.append(width, label, surface);
  return { wrapper, label, width, surface };
}

export function showInlineLabel(word: InlineWord, display: string): void {
  word.label.dataset.glossaVisual = display;
  word.width.dataset.glossaVisual = display;
  word.wrapper.dataset.glossaDisplay = display;
}

export function applyAppearance(host: HTMLElement, appearance: AppearanceSettings): void {
  host.style.setProperty("--glossa-text-color", appearance.textColor ?? DEFAULT_SETTINGS.appearance.textColor);
  host.style.setProperty("--glossa-bg-color", appearance.backgroundColor ?? DEFAULT_SETTINGS.appearance.backgroundColor);
  host.style.setProperty("--glossa-card-success-bg-color", appearance.cardSuccessBackgroundColor ?? DEFAULT_SETTINGS.appearance.cardSuccessBackgroundColor);
  host.style.setProperty("--glossa-card-error-bg-color", appearance.cardErrorBackgroundColor ?? DEFAULT_SETTINGS.appearance.cardErrorBackgroundColor);
  host.style.setProperty("--glossa-bg-alpha", `${Math.round((appearance.backgroundOpacity ?? DEFAULT_SETTINGS.appearance.backgroundOpacity) * 100)}%`);
  host.style.setProperty("--glossa-font-family", appearance.fontFamily ?? DEFAULT_SETTINGS.appearance.fontFamily);
  host.style.setProperty("--glossa-font-size", `${appearance.fontSize ?? DEFAULT_SETTINGS.appearance.fontSize}px`);
}
