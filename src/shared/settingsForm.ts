import { AI_PROVIDER_DESCRIPTORS, getAiProviderDescriptor } from "./aiProviders";
import { KNOWN_WORD_LISTS } from "./knownWordLists";
import { defaultEndpointForProvider, endpointForProviderChange, SETTINGS_RULES, validateSettings, type SettingsNumberRule } from "./settings";
import {
  DEFAULT_SETTINGS,
  REASONING_EFFORTS,
  type ReasoningEffort,
  type AiProvider,
  type AppearanceSettings,
  type GlossaSettings,
} from "./types";

type SettingsControl = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;
export type TestState = "idle" | "loading" | "success" | "error";

const NUMBER_CONTROLS: Record<string, { rule: SettingsNumberRule; units: number }> = {
  learningWindowDays: { rule: SETTINGS_RULES.learningWindowDays, units: 1 },
  glossCacheTtlHours: { rule: SETTINGS_RULES.glossCacheTtlMs, units: 3_600_000 },
  glossBackgroundOpacity: { rule: SETTINGS_RULES.appearance.backgroundOpacity, units: 1 },
  glossFontSize: { rule: SETTINGS_RULES.appearance.fontSize, units: 1 },
  jevRequestTimeoutSeconds: { rule: SETTINGS_RULES.jev.requestTimeoutMs, units: 1_000 },
  aiRequestTimeoutSeconds: { rule: SETTINGS_RULES.ai.requestTimeoutMs, units: 1_000 },
  ankiRequestTimeoutSeconds: { rule: SETTINGS_RULES.anki.requestTimeoutMs, units: 1_000 },
  duplicatePromptSeconds: { rule: SETTINGS_RULES.anki.duplicatePromptMs, units: 1_000 }
};

export function applySettingsFormConstraints(form: HTMLFormElement): void {
  for (const [name, { rule, units }] of Object.entries(NUMBER_CONTROLS)) {
    const control = optionalFormControl(form, name);
    if (!(control instanceof HTMLInputElement)) continue;
    // Domain numbers allow fractions. Set step before writing a range value to prevent browser rounding.
    const min = String(rule.minimum / units);
    const max = Number.isFinite(rule.maximum) ? String(rule.maximum / units) : "";
    if (control.step !== "any") control.step = "any";
    if (control.min !== min) control.min = min;
    if (control.max !== max) {
      if (max) control.max = max;
      else control.removeAttribute("max");
    }
    // HTML has no exclusive numeric minimum; validateSettings enforces it when reading the form.
  }
}

export function readSettingsForm(
  form: HTMLFormElement,
  base: GlossaSettings = DEFAULT_SETTINGS,
  fields?: readonly (keyof GlossaSettings)[]
): GlossaSettings {
  applySettingsFormConstraints(form);
  const provider = (readOptionalInput(form, "provider") ?? base.ai.provider) as AiProvider;
  const apiKeyValue = readOptionalInput(form, "apiKey");
  const ai = {
    ...base.ai,
    provider,
    endpoint: readOptionalInput(form, "aiEndpoint")?.trim() || (hasControl(form, "provider") ? defaultEndpointForProvider(provider) : base.ai.endpoint),
    reasoningEffort: readOptionalInput(form, "reasoningEffort") ?? base.ai.reasoningEffort,
    requestTimeoutMs: hasControl(form, "aiRequestTimeoutSeconds")
      ? secondsToMs(readFormInput(form, "aiRequestTimeoutSeconds"))
      : base.ai.requestTimeoutMs
  };
  if (apiKeyValue !== undefined) {
    const apiKey = apiKeyValue.trim();
    if (apiKey) {
      ai.apiKey = apiKey;
    } else {
      delete ai.apiKey;
    }
  }
  const jev = {
    ...base.jev,
    endpoint: readOptionalInput(form, "jevEndpoint")?.trim() || base.jev.endpoint,
    model: readOptionalInput(form, "jevModel")?.trim() || base.jev.model,
    requestTimeoutMs: hasControl(form, "jevRequestTimeoutSeconds")
      ? secondsToMs(readFormInput(form, "jevRequestTimeoutSeconds"))
      : base.jev.requestTimeoutMs
  };
  const jevApiKey = readOptionalInput(form, "jevApiKey");
  if (jevApiKey !== undefined) {
    if (jevApiKey.trim()) jev.apiKey = jevApiKey.trim();
    else delete jev.apiKey;
  }
  const fontSize = hasControl(form, "glossFontSize")
    ? Number(readFormInput(form, "glossFontSize"))
    : base.appearance.fontSize;
  // A color control always serializes lowercase, even when an imported
  // preference used uppercase. Unchanged colors must not become edits.
  const color = (name: string, current: string): string => {
    const value = readOptionalInput(form, name);
    return !value || value === current.toLowerCase() ? current : value;
  };
  const values = {
    shortcutKey: readOptionalInput(form, "shortcutKey")?.trim() || base.shortcutKey,
    translateShortcutKey: readOptionalInput(form, "translateShortcutKey")?.trim() || base.translateShortcutKey,
    autoTranslateEnabled: hasControl(form, "autoTranslateEnabled") ? readFormCheckbox(form, "autoTranslateEnabled") : base.autoTranslateEnabled,
    learningWindowDays: hasControl(form, "learningWindowDays")
      ? Number(readFormInput(form, "learningWindowDays"))
      : base.learningWindowDays,
    glossCacheTtlMs: hasControl(form, "glossCacheTtlHours")
      ? hoursToMs(readFormInput(form, "glossCacheTtlHours"))
      : base.glossCacheTtlMs,
    knownWordList: readOptionalInput(form, "knownWordList") ?? base.knownWordList,
    promptVersion: base.promptVersion,
    modelVersion: readOptionalInput(form, "modelVersion")?.trim() || base.modelVersion,
    appearance: {
      textColor: color("glossTextColor", base.appearance.textColor),
      backgroundColor: color("glossBackgroundColor", base.appearance.backgroundColor),
      cardSuccessBackgroundColor: color("cardSuccessBackgroundColor", base.appearance.cardSuccessBackgroundColor),
      cardErrorBackgroundColor: color("cardErrorBackgroundColor", base.appearance.cardErrorBackgroundColor),
      backgroundOpacity: hasControl(form, "glossBackgroundOpacity")
        ? Number(readFormInput(form, "glossBackgroundOpacity"))
        : base.appearance.backgroundOpacity,
      fontFamily: readOptionalInput(form, "glossFontFamily") || base.appearance.fontFamily,
      fontSize
    },
    prompts: {
      gloss: readOptionalInput(form, "glossPrompt")?.trim() || base.prompts.gloss,
      ankiCard: readOptionalInput(form, "ankiPrompt")?.trim() || base.prompts.ankiCard
    },
    ai,
    jev,
    translation: {
      mode: readOptionalInput(form, "translationMode") ?? base.translation.mode,
      fallbackToLlm: hasControl(form, "fallbackToLlm") ? readFormCheckbox(form, "fallbackToLlm") : base.translation.fallbackToLlm
    },
    anki: {
      endpoint: readOptionalInput(form, "ankiEndpoint")?.trim() || base.anki.endpoint,
      deck: readOptionalInput(form, "ankiDeck")?.trim() || base.anki.deck,
      modelName: readOptionalInput(form, "ankiModelName")?.trim() || base.anki.modelName,
      requestTimeoutMs: hasControl(form, "ankiRequestTimeoutSeconds")
        ? secondsToMs(readFormInput(form, "ankiRequestTimeoutSeconds"))
        : base.anki.requestTimeoutMs,
      duplicatePromptMs: hasControl(form, "duplicatePromptSeconds")
        ? secondsToMs(readFormInput(form, "duplicatePromptSeconds"))
        : base.anki.duplicatePromptMs
    }
  };
  // An unfinished field in a different lesson must not block or change this one.
  return validateSettings(fields
    ? { ...base, ...Object.fromEntries(fields.map(field => [field, values[field]])) }
    : values);
}

function settingsValues(settings: GlossaSettings) {
  return {
    shortcutKey: settings.shortcutKey,
    translateShortcutKey: settings.translateShortcutKey,
    autoTranslateEnabled: settings.autoTranslateEnabled,
    learningWindowDays: String(settings.learningWindowDays),
    glossCacheTtlHours: String(msToHours(settings.glossCacheTtlMs)),
    knownWordList: settings.knownWordList,
    ...appearanceValues(settings.appearance),
    translationMode: settings.translation.mode,
    fallbackToLlm: settings.translation.fallbackToLlm,
    jevEndpoint: settings.jev.endpoint,
    jevApiKey: settings.jev.apiKey ?? "",
    jevModel: settings.jev.model,
    jevRequestTimeoutSeconds: String(msToSeconds(settings.jev.requestTimeoutMs)),
    provider: settings.ai.provider,
    aiEndpoint: settings.ai.endpoint,
    apiKey: settings.ai.apiKey ?? "",
    reasoningEffort: settings.ai.reasoningEffort,
    aiRequestTimeoutSeconds: String(msToSeconds(settings.ai.requestTimeoutMs)),
    modelVersion: settings.modelVersion,
    ankiEndpoint: settings.anki.endpoint,
    ankiDeck: settings.anki.deck,
    ankiModelName: settings.anki.modelName,
    ankiRequestTimeoutSeconds: String(msToSeconds(settings.anki.requestTimeoutMs)),
    duplicatePromptSeconds: String(msToSeconds(settings.anki.duplicatePromptMs)),
    glossPrompt: settings.prompts.gloss,
    ankiPrompt: settings.prompts.ankiCard
  };
}

function appearanceValues(appearance: AppearanceSettings) {
  return {
    glossTextColor: appearance.textColor.toLowerCase(),
    glossBackgroundColor: appearance.backgroundColor.toLowerCase(),
    cardSuccessBackgroundColor: appearance.cardSuccessBackgroundColor.toLowerCase(),
    cardErrorBackgroundColor: appearance.cardErrorBackgroundColor.toLowerCase(),
    glossBackgroundOpacity: String(appearance.backgroundOpacity),
    glossFontFamily: appearance.fontFamily,
    glossFontSize: String(appearance.fontSize)
  };
}

/** During validation the draft is the last valid snapshot. Preserve each
 * unfinished control, but rebase untouched fields so a later correction
 * cannot turn an update from a different tab into a local edit. */
export function writeSettingsForm(form: HTMLFormElement, settings: GlossaSettings, lastValid?: GlossaSettings): void {
  applySettingsFormConstraints(form);
  const prior: Record<string, string | boolean> | undefined = lastValid && settingsValues(lastValid);
  for (const [name, value] of Object.entries(settingsValues(settings))) {
    const control = optionalFormControl(form, name);
    if (!control || control instanceof RadioNodeList) continue;
    const checkbox = control instanceof HTMLInputElement && control.type === "checkbox";
    if (prior && (checkbox ? control.checked : control.value) !== prior[name]) continue;
    if (checkbox) setFormChecked(form, name, Boolean(value));
    else if (name === "ankiDeck" || name === "ankiModelName" || name === "glossFontFamily") writeDynamicSelect(form, name, String(value));
    else control.value = String(value);
  }
  applyTranslationFields(form, settings);
}

export function writeAppearance(form: HTMLFormElement, appearance: AppearanceSettings): void {
  for (const [name, value] of Object.entries(appearanceValues(appearance))) setFormInput(form, name, value);
}

export function bindProviderSelect(form: HTMLFormElement): () => void {
  const select = formControl(form, "provider") as HTMLSelectElement;
  populateProviderSelect(select);
  let selected = select.value as AiProvider;
  // Update the endpoint before the form's input listener validates the whole draft.
  // The previous visible provider may differ from the last valid saved provider.
  select.addEventListener("input", () => {
    const next = select.value as AiProvider;
    applyProviderChange(form, selected, next);
    selected = next;
  });
  return function syncProvider(): void {
    selected = select.value as AiProvider;
    applyProviderFields(form, selected);
  };
}

export function populateProviderSelect(select: HTMLSelectElement): void {
  select.replaceChildren(...AI_PROVIDER_DESCRIPTORS.map(provider => {
    const option = document.createElement("option");
    option.value = provider.id;
    option.textContent = provider.label;
    return option;
  }));
}

const REASONING_EFFORT_LABELS: Record<ReasoningEffort, string> = {
  none: "无", minimal: "极简", low: "低", medium: "中", high: "高", xhigh: "超高"
};

export function populateReasoningEffortSelect(select: HTMLSelectElement): void {
  select.replaceChildren(...REASONING_EFFORTS.map(effort => {
    const option = document.createElement("option");
    option.value = effort;
    option.textContent = REASONING_EFFORT_LABELS[effort];
    return option;
  }));
}

export function applyProviderFields(form: HTMLFormElement, provider: AiProvider): void {
  const descriptor = getAiProviderDescriptor(provider);
  for (const field of form.querySelectorAll<HTMLElement>('[data-ai-field="api-key"]')) {
    field.hidden = !descriptor.supportsApiKey;
  }
  for (const field of form.querySelectorAll<HTMLElement>('[data-ai-field="reasoning"]')) {
    field.hidden = !descriptor.supportsReasoning;
  }
}

export function applyProviderChange(form: HTMLFormElement, previousProvider: AiProvider, nextProvider: AiProvider): void {
  const endpoint = readOptionalInput(form, "aiEndpoint");
  if (endpoint !== undefined) {
    setFormInput(form, "aiEndpoint", endpointForProviderChange(previousProvider, nextProvider, endpoint));
  }
  applyProviderFields(form, nextProvider);
}

export function populateKnownWordSelect(select: HTMLSelectElement): void {
  select.replaceChildren(...KNOWN_WORD_LISTS.map((list) => {
    const option = document.createElement("option");
    option.value = list.id;
    option.textContent = list.label;
    return option;
  }));
}

export function setTestState(button: HTMLButtonElement, state: TestState): void {
  button.dataset.state = state;
  button.disabled = state === "loading";
}

export function setSelectOptions(select: HTMLSelectElement, values: string[], selected: string): void {
  const uniqueValues = [...new Set(values.filter((value) => value.length > 0))];
  select.replaceChildren(...uniqueValues.map((value) => {
    const option = document.createElement("option");
    option.value = value;
    option.textContent = value;
    return option;
  }));
  select.value = uniqueValues.includes(selected) ? selected : uniqueValues[0] ?? "";
}

export function pickExistingValue(value: string, values: string[]): string {
  return values.includes(value) ? value : values[0] ?? value;
}

export function readFormInput(form: HTMLFormElement, name: string): string {
  return formControl(form, name).value;
}

export function setFormInput(form: HTMLFormElement, name: string, value: string): void {
  const control = optionalFormControl(form, name);
  if (control) {
    control.value = value;
  }
}

export function readFormCheckbox(form: HTMLFormElement, name: string): boolean {
  return (formControl(form, name) as HTMLInputElement).checked;
}

export function setFormChecked(form: HTMLFormElement, name: string, value: boolean): void {
  const control = optionalFormControl(form, name);
  if (control instanceof HTMLInputElement) {
    control.checked = value;
  }
}

export function msToSeconds(value: number): number {
  return value / 1_000;
}

export function msToHours(value: number): number {
  return value / 3_600_000;
}

function readOptionalInput(form: HTMLFormElement, name: string): string | undefined {
  return optionalFormControl(form, name)?.value;
}

// Keep catalog choices while displaying the saved value, even when the
// corresponding deck, template or custom font is absent from this device.
function writeDynamicSelect(form: HTMLFormElement, name: string, value: string): void {
  const control = optionalFormControl(form, name);
  if (!(control instanceof HTMLSelectElement)) return;
  if (![...control.options].some((option) => option.value === value)) {
    const option = document.createElement("option");
    option.value = value;
    option.textContent = value;
    control.append(option);
  }
  control.value = value;
}

function hasControl(form: HTMLFormElement, name: string): boolean {
  return optionalFormControl(form, name) !== undefined;
}

function formControl(form: HTMLFormElement, name: string): SettingsControl {
  const control = optionalFormControl(form, name);
  if (!control || control instanceof RadioNodeList) {
    throw new Error(`Missing settings control: ${name}`);
  }
  return control;
}

function optionalFormControl(form: HTMLFormElement, name: string): SettingsControl | RadioNodeList | undefined {
  const control = form.elements.namedItem(name);
  return control instanceof HTMLInputElement || control instanceof HTMLSelectElement || control instanceof HTMLTextAreaElement || control instanceof RadioNodeList
    ? control
    : undefined;
}

function secondsToMs(value: string): number { return Number(value) * 1000; }
function hoursToMs(value: string): number { return Number(value) * 3600000; }

export function applyTranslationFields(form: HTMLFormElement, settings: GlossaSettings): string {
  // A different, incomplete field can prevent the draft from advancing. Keep the privacy notice
  // and configuration fields tied to the selection the reader actually sees.
  const mode = readOptionalInput(form, "translationMode") || settings.translation.mode;
  const fallback = hasControl(form, "fallbackToLlm") ? readFormCheckbox(form, "fallbackToLlm") : settings.translation.fallbackToLlm;
  for (const element of form.querySelectorAll<HTMLElement>("[data-local-settings]")) {
    const hidden = mode !== "dictionary";
    if (element.hidden !== hidden) element.hidden = hidden;
  }
  for (const element of form.querySelectorAll<HTMLElement>("[data-dictionary-settings]")) {
    const hidden = mode !== "dictionary-jev";
    if (element.hidden !== hidden) element.hidden = hidden;
  }
  for (const element of form.querySelectorAll<HTMLElement>("[data-onboarding-llm-settings]")) {
    const hidden = mode === "dictionary" || (mode === "dictionary-jev" && !fallback);
    if (element.hidden !== hidden) element.hidden = hidden;
  }
  return mode;
}

// A storage notification can arrive during the initial read or the save
// which caused it. Read the latest committed snapshot after that operation
// and ignore earlier RPCs even if their callbacks are delivered last.
export function observeSavedSettings(
  read: () => Promise<GlossaSettings>,
  accept: (settings: GlossaSettings) => void,
  onError: () => void
) {
  let paused = true;
  let pending = false;
  let version = 0;
  async function refresh(): Promise<void> {
    pending = true;
    if (paused) return;
    const request = ++version;
    try {
      const settings = await read();
      if (request === version) accept(settings);
    } catch {
      if (request === version) onError();
    } finally {
      if (request === version) pending = false;
    }
  }
  chrome.storage?.onChanged?.addListener((changes, areaName) => {
    if (areaName === "local" && "settings" in changes) void refresh();
  });
  return {
    pause() { paused = true; version++; },
    resume() { paused = false; if (pending) void refresh(); }
  };
}
