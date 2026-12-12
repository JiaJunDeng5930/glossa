import { createFieldErrors, settingsFieldFeedback } from "../shared/formValidation";
import { createReadingSample } from "../shared/readingSample";
import { diagnosticErrorFrom } from "../shared/errors";
import {
  createRequestMessage,
  type RequestMessage,
  type ResponseMessage,
  type RuntimeRequestType
} from "../shared/messages";
import { sendRuntimeRequest } from "../shared/runtimeClient";
import { aiConnectionKey, ankiConnectionKey, jevConnectionKey, diffSettings, type SettingsPatch } from "../shared/settings";
import {
  claimFeedback,
  createAnkiCatalogController,
  createConnectionController,
  createFeedbackChannel,
  type OperationToken,
  type OperationState
} from "../shared/connectionController";
import {
  writeAppearance,
  applyTranslationFields,
  applyProviderChange,
  applyProviderFields,
  pickExistingValue,
  populateKnownWordSelect,
  populateProviderSelect,
  populateReasoningEffortSelect,
  readFormInput,
  readSettingsForm,
  setFormInput,
  setSelectOptions,
  setTestState,
  observeSavedSettings,
  writeSettingsForm
} from "../shared/settingsForm";
import { createSettingsDraft, type SettingsDraft } from "../shared/settingsDraft";
import { formatShortcutFromEvent, normalizeShortcut } from "../shared/shortcut";
import { DEFAULT_SETTINGS, type AiSettings, type AnkiSettings, type GlossaSettings } from "../shared/types";
import { userMessageForError } from "../shared/userMessages";
import { createAnkiClient } from "../shared/services/ankiClient";
import { createJevClient } from "../shared/services/jevClient";
import { createAiClient } from "../shared/services/aiClient";
import { installKnownWords } from "./knownWords";

const form = document.querySelector<HTMLFormElement>("#settings-form")!;
form.inert = true;
const statusOutput = document.querySelector<HTMLOutputElement>("#status")!;
const saveButton = document.querySelector<HTMLButtonElement>("#save-settings")!;
const retrySettingsButton = document.querySelector<HTMLButtonElement>("#retry-settings")!;
const catalogHelp = document.querySelector<HTMLElement>("#anki-catalog-help")!;
const vocabulary = installKnownWords();
let settingsLoadState: "loading" | "error" | "ready" = "loading";
const fieldErrors = createFieldErrors(form);
let validationMessage = "";
const saveLabel = saveButton.querySelector<HTMLElement>(".save-label")!;
const shortcutCapture = document.querySelector<HTMLButtonElement>("#shortcut-capture")!;
const translateShortcutCapture = document.querySelector<HTMLButtonElement>("#translate-shortcut-capture")!;
const shortcutCaptureError = document.querySelector<HTMLElement>("#shortcut-capture-error")!;
const translateShortcutCaptureError = document.querySelector<HTMLElement>("#translate-shortcut-capture-error")!;
const previewDark = document.querySelector<HTMLButtonElement>("#preview-dark")!;
const contrastStatus = document.querySelector<HTMLOutputElement>("#contrast-status")!;
const cacheStatus = document.querySelector<HTMLOutputElement>("#cache-status")!;
const glossPreview = createReadingSample(document.getElementById("gloss-preview")!);
const glossBackgroundOpacityInput = form.elements.namedItem("glossBackgroundOpacity") as HTMLInputElement;
const glossBackgroundOpacityValue = document.querySelector<HTMLOutputElement>("#gloss-background-opacity-value")!;
const knownWordListSelect = form.elements.namedItem("knownWordList") as HTMLSelectElement;
const ankiDeckSelect = form.elements.namedItem("ankiDeck") as HTMLSelectElement;
const ankiModelNameSelect = form.elements.namedItem("ankiModelName") as HTMLSelectElement;
const testJevButton = document.querySelector<HTMLButtonElement>("#test-jev")!;
const jevStatus = document.querySelector<HTMLOutputElement>("#jev-status")!;
const testAiButton = document.querySelector<HTMLButtonElement>("#test-ai")!;
const testAnkiButton = document.querySelector<HTMLButtonElement>("#test-anki")!;
const refreshAnkiButton = document.querySelector<HTMLButtonElement>("#refresh-anki")!;
const resetCardHistoryButton = document.querySelector<HTMLButtonElement>("#reset-card-history")!;
const aiStatus = document.querySelector<HTMLOutputElement>("#ai-status")!;
const ankiStatus = document.querySelector<HTMLOutputElement>("#anki-status")!;
const resetGlossPromptButton = document.querySelector<HTMLButtonElement>("#reset-gloss-prompt")!;
const resetAnkiPromptButton = document.querySelector<HTMLButtonElement>("#reset-anki-prompt")!;
const clearGlossCacheButton = document.querySelector<HTMLButtonElement>("#clear-gloss-cache")!;
const providerSelect = form.elements.namedItem("provider") as HTMLSelectElement;
const reasoningSelect = form.elements.namedItem("reasoningEffort") as HTMLSelectElement;
let draft: SettingsDraft | undefined;
let jevController: ReturnType<typeof createConnectionController<GlossaSettings>> | undefined;
let aiController: ReturnType<typeof createConnectionController<GlossaSettings>> | undefined;
let ankiController: ReturnType<typeof createConnectionController<AnkiSettings>> | undefined;
let catalogController: ReturnType<typeof createAnkiCatalogController<AnkiSettings, { decks: string[]; modelNames: string[] }>> | undefined;
let capturingShortcutName: "shortcutKey" | "translateShortcutKey" | undefined;
let pendingShortcut = "";
let providerBeforeInput: AiSettings["provider"] | undefined;
let formValidationError = false;
const ankiFeedback = createFeedbackChannel();
populateProviderSelect(providerSelect);
populateReasoningEffortSelect(reasoningSelect);
populateKnownWordSelect(knownWordListSelect);
const navigation = setupSectionNavigation();
setSaveState("clean");
const savedSettings = observeSavedSettings(getSettings, acceptSavedSettings, () => setStatus("设置刷新失败，请重试", "error"));
void loadSettings();
retrySettingsButton.addEventListener("click", () => void loadSettings());
form.addEventListener("submit", (event) => {
  event.preventDefault();
  void persistForm();
});

form.addEventListener("input", editDraftFromForm);
document.getElementById("reset-appearance")!.addEventListener("click", () => {
  writeAppearance(form, DEFAULT_SETTINGS.appearance);
  editDraftFromForm();
});
previewDark.addEventListener("click", () => {
  previewDark.setAttribute("aria-pressed", String(previewDark.getAttribute("aria-pressed") !== "true"));
  if (draft) updatePreview(draft.value);
});

providerSelect.addEventListener("input", () => {
  providerBeforeInput = draft?.value.ai.provider;
});
providerSelect.addEventListener("change", () => {
  const provider = readFormInput(form, "provider") as AiSettings["provider"];
  const previousProvider = providerBeforeInput ?? draft?.value.ai.provider ?? provider;
  providerBeforeInput = undefined;
  applyProviderChange(form, previousProvider, provider);
  editDraftFromForm();
});

testJevButton.addEventListener("click", () => {
  if (canRunSettingsOperation()) jevController?.test();
});
testAiButton.addEventListener("click", () => {
  if (canRunSettingsOperation()) aiController?.test();
});
testAnkiButton.addEventListener("click", () => {
  if (canRunSettingsOperation()) ankiController?.test();
});
refreshAnkiButton.addEventListener("click", () => {
  if (canRunSettingsOperation()) catalogController?.refresh();
});
ankiDeckSelect.addEventListener("change", editDraftFromForm);
ankiModelNameSelect.addEventListener("change", editDraftFromForm);

resetCardHistoryButton.addEventListener("click", () => void resetCardHistory());
resetGlossPromptButton.addEventListener("click", () => {
  setFormInput(form, "glossPrompt", DEFAULT_SETTINGS.prompts.gloss);
  editDraftFromForm();
});
resetAnkiPromptButton.addEventListener("click", () => {
  setFormInput(form, "ankiPrompt", DEFAULT_SETTINGS.prompts.ankiCard);
  editDraftFromForm();
});
clearGlossCacheButton.addEventListener("click", () => void clearGlossCache());

shortcutCapture.addEventListener("click", () => startShortcutCapture("shortcutKey", shortcutCapture));
translateShortcutCapture.addEventListener("click", () => startShortcutCapture("translateShortcutKey", translateShortcutCapture));
document.addEventListener("keydown", (event) => {
  if (event.isComposing) return;
  if (!capturingShortcutName) {
    if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "s"
      && !document.querySelector("dialog[open]")) {
      event.preventDefault();
      if (!event.repeat && !saveButton.disabled) void persistForm();
    }
    return;
  }
  if (event.key === "Tab") {
    cancelShortcutCapture();
    return;
  }
  event.preventDefault();
  event.stopPropagation();
  if (event.key === "Escape") {
    cancelShortcutCapture();
    return;
  }
  pendingShortcut = formatShortcutFromEvent(event);
  shortcutButtonFor(capturingShortcutName).textContent = pendingShortcut;
  if (!isModifierKey(event.key)) finishShortcutCapture();
});
document.addEventListener("keyup", (event) => {
  if (!capturingShortcutName || !pendingShortcut) return;
  event.preventDefault();
  event.stopPropagation();
  if (isModifierKey(event.key)) finishShortcutCapture();
});

for (const button of [shortcutCapture, translateShortcutCapture]) button.addEventListener("blur", cancelShortcutCapture);

function cancelShortcutCapture(): void {
  if (!capturingShortcutName) return;
  const button = shortcutButtonFor(capturingShortcutName);
  button.textContent = readFormInput(form, capturingShortcutName);
  delete button.dataset.capturing;
  shortcutErrorFor(capturingShortcutName).textContent = "";
  capturingShortcutName = undefined;
  pendingShortcut = "";
}

function editDraftFromForm(event?: Event): void {
  const control = event?.target;
  syncDraftFromForm(false, control instanceof HTMLInputElement || control instanceof HTMLSelectElement || control instanceof HTMLTextAreaElement ? control.name : undefined);
}

function syncDraftFromForm(focusError = false, editedControl?: string): GlossaSettings | undefined {
  if (!draft) return undefined;
  let next: GlossaSettings;
  try {
    const mode = readFormInput(form, "translationMode");
    const active = (Object.keys(draft.value) as (keyof GlossaSettings)[]).filter(field => {
      if (field === "jev") return mode === "dictionary-jev";
      if (field === "ai" || field === "modelVersion" || field === "prompts") return mode !== "dictionary";
      return true;
    });
    next = readSettingsForm(form, draft.value, active);
  } catch (error) {
    markFormInvalid(error, focusError, editedControl);
    return undefined;
  }
  const wasInvalid = formValidationError;
  formValidationError = false;
  fieldErrors.clear();
  const patch = diffSettings(draft.value, next);
  if (Object.keys(patch).length > 0) draft.edit(patch);
  updatePreview(draft.value);
  updateControllers(draft.value);
  if (wasInvalid) {
    setSaveState(draft.saving ? "saving" : draft.dirty ? "dirty" : "clean");
  }
  if (!draft.saving) setStatus(draft.dirty ? "有未保存的更改" : "", draft.dirty ? "dirty" : "");
  return draft.value;
}

function markFormInvalid(error: unknown, focusError: boolean, editedControl?: string): void {
  formValidationError = true;
  const feedback = settingsFieldFeedback(error);
  const changedControl = editedControl ?? feedback?.control;
  if (changedControl && ["provider", "aiEndpoint", "apiKey", "modelVersion", "reasoningEffort", "aiRequestTimeoutSeconds"].includes(changedControl)) aiController?.invalidate();
  if (changedControl && ["jevEndpoint", "jevApiKey", "jevModel", "jevRequestTimeoutSeconds"].includes(changedControl)) jevController?.invalidate();
  if (changedControl && ["ankiEndpoint", "ankiRequestTimeoutSeconds", "ankiDeck", "ankiModelName"].includes(changedControl)) ankiController?.invalidate();
  if (changedControl && ["ankiEndpoint", "ankiRequestTimeoutSeconds"].includes(changedControl)) catalogController?.invalidate();
  validationMessage = feedback?.message ?? "部分设置填写有误，请检查后再保存。";
  fieldErrors.show(feedback);
  if (focusError) fieldErrors.focus();
  // A field error cannot unlock the pending save or an unrelated connection operation.
  setSaveState(draft?.saving ? "saving" : "error");
  setStatus(validationMessage, "error");
}

function canRunSettingsOperation(): boolean {
  if (settingsLoadState !== "ready") return false;
  if (!formValidationError) return true;
  setStatus(validationMessage, "error");
  fieldErrors.focus();
  return false;
}

function acceptSavedSettings(settings: GlossaSettings): void {
  if (!draft) return;
  const previous = draft.value;
  draft.acceptExternal(settings);
  renderSettings(previous);
  if (!formValidationError && !draft.dirty && statusOutput.dataset.state === "dirty") setStatus("已保存", "success");
}

function renderSettings(previous: GlossaSettings): void {
  if (!draft) return;
  writeSettingsForm(form, draft.value, formValidationError ? previous : undefined);
  if (capturingShortcutName !== "shortcutKey") shortcutCapture.textContent = readFormInput(form, "shortcutKey");
  if (capturingShortcutName !== "translateShortcutKey") translateShortcutCapture.textContent = readFormInput(form, "translateShortcutKey");
  if (formValidationError) setSaveState("error");
  applyProviderFields(form, draft.value.ai.provider);
  updatePreview(draft.value);
  updateControllers(draft.value);
}

async function loadSettings(): Promise<void> {
  settingsLoadState = "loading";
  form.inert = true;
  retrySettingsButton.hidden = true;
  saveButton.disabled = true;
  setStatus("正在加载设置…", "pending");
  try {
    const settings = await getSettings();
    draft = createSettingsDraft({ initial: settings, persist: persistSettings });
    formValidationError = false;
    draft.subscribe((next) => setSaveState(next.saving ? "saving" : next.dirty ? "dirty" : "clean"));
    writeSettingsForm(form, settings);
    shortcutCapture.textContent = settings.shortcutKey;
    translateShortcutCapture.textContent = settings.translateShortcutKey;
    applyProviderFields(form, settings.ai.provider);
    setSelectOptions(ankiDeckSelect, [settings.anki.deck], settings.anki.deck);
    setSelectOptions(ankiModelNameSelect, [settings.anki.modelName], settings.anki.modelName);
    setAnkiSelectsEnabled(false);
    updatePreview(settings);
    createControllers(settings);
    updateControllers(settings);
    settingsLoadState = "ready";
    form.inert = false;
    setSaveState("clean");
    setStatus("", "");
    savedSettings.resume();
    void vocabulary.loadCount();
  } catch {
    settingsLoadState = "error";
    saveButton.disabled = true;
    retrySettingsButton.hidden = false;
    setStatus("设置加载失败，请重试加载。", "error");
  }
}

function createControllers(settings: GlossaSettings): void {
  const aiClient = createAiClient();
  const jevClient = createJevClient();
  const ankiClient = createAnkiClient();
  jevController = createConnectionController<GlossaSettings>({
    identity: jevConnectionKey,
    run: (value, signal) => jevClient.probe(value.jev, signal),
    errorFallback: { reason: "service-error", message: "Jev 连接检测失败", service: "jev" }
  }, settings);
  aiController = createConnectionController<GlossaSettings>({
    identity: aiConnectionKey,
    run: (value, signal) => aiClient.probe(value, signal),
    errorFallback: { reason: "service-error", message: "AI 连接检测失败", service: "ai" }
  }, settings);
  ankiController = createConnectionController<AnkiSettings>({
    identity: (value) => ankiConnectionKey({ ...settings, anki: value }),
    run: (value, signal) => ankiClient.probe(value, signal),
    errorFallback: { reason: "service-error", message: "Anki 连接检测失败", service: "anki" }
  }, settings.anki);
  catalogController = createAnkiCatalogController<AnkiSettings, { decks: string[]; modelNames: string[] }>({
    identity: (value) => JSON.stringify([value.endpoint, value.requestTimeoutMs]),
    run: (value, signal) => ankiClient.loadCatalog(value, signal),
    errorFallback: { reason: "service-error", message: "Anki 选项读取失败", service: "anki" }
  }, settings.anki);
  aiController.subscribe(renderAiState);
  jevController.subscribe(renderJevState);
  ankiController.subscribe(renderAnkiState);
  catalogController.subscribe(renderCatalogState);
}

function updateControllers(settings: GlossaSettings): void {
  applyTranslationFields(form, settings);
  navigation.syncMode(settings.translation.mode);
  aiController?.updateSettings(settings);
  jevController?.updateSettings(settings);
  ankiController?.updateSettings(settings.anki);
  catalogController?.updateSettings(settings.anki);
}

function renderJevState(state: OperationState<void>): void {
  if (state.phase === "pending") {
    setTestState(testJevButton, "loading");
    setJevStatus("正在测试 Jev 连接…", "pending");
  } else if (state.phase === "success") {
    setTestState(testJevButton, "success");
    setJevStatus("Jev 连接可用", "success");
  } else if (state.phase === "error") {
    setTestState(testJevButton, "error");
    setJevStatus(userMessageForError(state.error, "jev"), "error");
  } else {
    setTestState(testJevButton, "idle");
    setJevStatus("", "");
  }
}

function renderAiState(state: OperationState<void>): void {
  if (state.phase === "pending") {
    setTestState(testAiButton, "loading");
    setAiStatus("正在测试 AI 连接…", "pending");
  } else if (state.phase === "success") {
    setTestState(testAiButton, "success");
    setAiStatus("AI 连接可用", "success");
  } else if (state.phase === "error") {
    setTestState(testAiButton, "error");
    setAiStatus(userMessageForError(state.error, "ai"), "error");
  } else {
    setTestState(testAiButton, "idle");
    setAiStatus("", "");
  }
}

function renderAnkiState(state: OperationState<void>, token: OperationToken | undefined): void {
  const ownsOutput = claimFeedback(ankiFeedback, state, token);
  if (state.phase === "pending") {
    setTestState(testAnkiButton, "loading");
    if (ownsOutput) setAnkiStatus("正在测试 Anki 连接…", "pending");
  } else if (state.phase === "success") {
    setTestState(testAnkiButton, "success");
    if (ownsOutput) setAnkiStatus("Anki 连接可用", "success");
  } else if (state.phase === "error") {
    setTestState(testAnkiButton, "error");
    if (ownsOutput) setAnkiStatus(userMessageForError(state.error, "anki"), "error");
  } else {
    setTestState(testAnkiButton, "idle");
    if (ownsOutput) setAnkiStatus("", "");
  }
}

function renderCatalogState(state: OperationState<{ decks: string[]; modelNames: string[] }>, token: OperationToken | undefined): void {
  const ownsOutput = claimFeedback(ankiFeedback, state, token);
  if (!draft) return;
  if (state.phase === "pending") {
    catalogHelp.textContent = "正在读取牌组与模板，请稍候…";
    setTestState(refreshAnkiButton, "loading");
    setAnkiSelectsEnabled(false);
    setCatalogPlaceholders(draft.value.anki);
    if (ownsOutput) setAnkiStatus("正在读取 Anki 牌组与模板…", "pending");
    return;
  }
  if (state.phase === "success") {
    setTestState(refreshAnkiButton, "success");
    const deck = pickExistingValue(draft.value.anki.deck, state.value.decks);
    const modelName = pickExistingValue(draft.value.anki.modelName, state.value.modelNames);
    setSelectOptions(ankiDeckSelect, state.value.decks, deck);
    setSelectOptions(ankiModelNameSelect, state.value.modelNames, modelName);
    ankiDeckSelect.disabled = state.value.decks.length === 0;
    ankiModelNameSelect.disabled = state.value.modelNames.length === 0;
    catalogHelp.textContent = state.value.decks.length === 0 ? "未找到牌组，请在 Anki 中创建牌组后刷新。"
      : state.value.modelNames.length === 0 ? "未找到包含 Front 和 Back 字段的模板，请在 Anki 中添加后刷新。"
      : "牌组与模板已更新，可以选择。";
    const patch: SettingsPatch = { anki: {} };
    if (deck !== draft.value.anki.deck) patch.anki!.deck = deck;
    if (modelName !== draft.value.anki.modelName) patch.anki!.modelName = modelName;
    if (Object.keys(patch.anki!).length > 0) {
      draft.edit(patch);
      updateControllers(draft.value);
    }
    if (ownsOutput) setAnkiStatus(state.value.decks.length > 0 && state.value.modelNames.length > 0 ? "Anki 牌组与模板已更新" : "Anki 没有可用的牌组或模板，请检查后刷新", state.value.decks.length > 0 && state.value.modelNames.length > 0 ? "success" : "error");
    return;
  }
  setTestState(refreshAnkiButton, state.phase === "error" ? "error" : "idle");
  setAnkiSelectsEnabled(false);
  setCatalogPlaceholders(draft.value.anki);
  catalogHelp.textContent = state.phase === "error" ? `${userMessageForError(state.error, "anki")} 请检查后刷新牌组与模板。` : "还没有读取牌组与模板。请先打开 Anki，再点击刷新。";
  if (state.phase === "error" && ownsOutput) setAnkiStatus(userMessageForError(state.error, "anki"), "error");
  if (state.phase === "idle" && ownsOutput) setAnkiStatus("", "");
}

function setCatalogPlaceholders(settings: AnkiSettings): void {
  setSelectOptions(ankiDeckSelect, [settings.deck], settings.deck);
  setSelectOptions(ankiModelNameSelect, [settings.modelName], settings.modelName);
}

function setAnkiSelectsEnabled(enabled: boolean): void {
  ankiDeckSelect.disabled = !enabled;
  ankiModelNameSelect.disabled = !enabled;
}

async function persistSettings(patch: SettingsPatch): Promise<GlossaSettings> {
  const response = await request(createRequestMessage("options", "settings.patch", { patch }));
  return expectResponse(response, "settings.response").payload.settings;
}

async function getSettings(): Promise<GlossaSettings> {
  const response = await request(createRequestMessage("options", "settings.get", {}));
  return expectResponse(response, "settings.response").payload.settings;
}

function request<T extends RuntimeRequestType>(message: RequestMessage<T>): Promise<ResponseMessage<T>> {
  return sendRuntimeRequest(message) as Promise<ResponseMessage<T>>;
}

function expectResponse<T extends RuntimeRequestType, R extends ResponseMessage<T>["type"]>(response: ResponseMessage<T>, type: R): Extract<ResponseMessage<T>, { type: R }> {
  if (response.type === "error") {
    throw diagnosticErrorFrom(response.payload, { reason: "runtime", message: "后台请求失败", service: "runtime" });
  }
  if (response.type !== type) throw new Error(`Unexpected response type: ${response.type}`);
  return response as Extract<ResponseMessage<T>, { type: R }>;
}

async function persistForm(): Promise<void> {
  if (!draft || draft.saving) return;
  if (!syncDraftFromForm(true) || formValidationError) return;
  if (!draft.dirty) {
    setSaveState("clean");
    setStatus("已保存", "success");
    return;
  }
  setSaveState("saving");
  setStatus("正在保存…", "pending");
  const previous = draft.value;
  savedSettings.pause();
  try {
    await draft.save();
    renderSettings(previous);
    if (formValidationError) {
      setSaveState("error");
      return;
    }
    setSaveState(draft.dirty ? "dirty" : "clean");
    setStatus(draft.dirty ? "保存完成，仍有未保存的更改" : "已保存", draft.dirty ? "dirty" : "success");
  } catch {
    if (formValidationError) {
      setSaveState("error");
      setStatus("部分设置填写有误，请修改后再保存", "error");
    } else {
      setSaveState("error");
      setStatus("设置保存失败，请重试", "error");
    }
  } finally {
    savedSettings.resume();
  }
}

function setStatus(value: string, state: "dirty" | "pending" | "success" | "error" | "" = value ? "error" : ""): void {
  statusOutput.value = value;
  statusOutput.dataset.state = state;
}

type SettingsSaveState = "clean" | "dirty" | "saving" | "error";
function setSaveState(state: SettingsSaveState): void {
  const labels: Record<SettingsSaveState, string> = { clean: "保存设置", dirty: "保存设置", saving: "保存中…", error: formValidationError ? "查看问题" : "重试保存" };
  saveButton.dataset.state = state;
  saveButton.disabled = settingsLoadState !== "ready" || state === "saving";
  saveLabel.textContent = labels[state];
}

let previewKey: string | undefined;
function updatePreview(settings: GlossaSettings): void {
  const key = JSON.stringify([settings.appearance, previewDark.getAttribute("aria-pressed")]);
  if (previewKey === key) return;
  previewKey = key;
  glossPreview.setAppearance(settings.appearance);
  const { textColor, backgroundColor, backgroundOpacity } = settings.appearance;
  const page = previewDark.getAttribute("aria-pressed") === "true" ? "#212324" : "#fffdf8";
  const contrast = labelContrast(textColor, backgroundColor, backgroundOpacity, page);
  contrastStatus.value = contrast < 4.5 ? "这组颜色在当前背景下不易看清，试试换文字颜色或提高背景不透明度。" : "";
  const opacityPercent = `${Math.round(settings.appearance.backgroundOpacity * 100)}%`;
  glossBackgroundOpacityValue.value = opacityPercent;
  glossBackgroundOpacityInput.setAttribute("aria-valuetext", opacityPercent);
}

function labelContrast(text: string, background: string, opacity: number, page: string): number {
  const channel = (hex: string, i: number) => Number.parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16) / 255;
  const luminance = (color: string, alpha: number) =>
    [0.2126, 0.7152, 0.0722].reduce((sum, weight, i) => {
      const value = channel(color, i) * alpha + channel(page, i) * (1 - alpha);
      return sum + weight * (value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4);
    }, 0);
  const foreground = luminance(text, 1);
  const blended = luminance(background, opacity);
  return (Math.max(foreground, blended) + .05) / (Math.min(foreground, blended) + .05);
}

async function resetCardHistory(): Promise<void> {
  if (!window.confirm("要重置制卡记录吗？这会清空 Glossa 保存的卡片内容和重复加入记录。Anki 中已有的卡片会保留。")) return;
  const owner = ankiFeedback.claimExternal();
  resetCardHistoryButton.disabled = true;
  setAnkiStatus("正在重置制卡记录…", "pending");
  try {
    const response = await request(createRequestMessage("options", "card.history.reset", {}));
    expectResponse(response, "card.history.reset.ok");
    if (ankiFeedback.owns(owner)) setAnkiStatus("制卡记录已重置，Anki 中已有的卡片已保留", "success");
  } catch (error) {
    if (ankiFeedback.owns(owner)) setAnkiStatus(userMessageForError(diagnosticErrorFrom(error, { reason: "runtime", message: "制卡记录重置失败", service: "runtime" }).payload, "runtime"), "error");
  } finally {
    resetCardHistoryButton.disabled = false;
  }
}

async function clearGlossCache(): Promise<void> {
  clearGlossCacheButton.disabled = true;
  cacheStatus.value = "正在清空…";
  cacheStatus.dataset.state = "pending";
  try {
    const response = await request(createRequestMessage("options", "gloss.cache.clear", {}));
    expectResponse(response, "gloss.cache.cleared");
    cacheStatus.value = "释义缓存已清空";
    cacheStatus.dataset.state = "success";
  } catch (error) {
    cacheStatus.value = userMessageForError(diagnosticErrorFrom(error, { reason: "runtime", message: "翻译缓存清空失败", service: "runtime" }).payload, "runtime");
    cacheStatus.dataset.state = "error";
  } finally {
    clearGlossCacheButton.disabled = false;
  }
}

function setJevStatus(value: string, state: "pending" | "success" | "error" | "" = value ? "error" : ""): void {
  jevStatus.value = value;
  jevStatus.dataset.state = state;
}

function setAiStatus(value: string, state: "pending" | "success" | "error" | "" = value ? "error" : ""): void {
  aiStatus.value = value;
  aiStatus.dataset.state = state;
}

function setAnkiStatus(value: string, state: "pending" | "success" | "error" | "" = value ? "error" : ""): void {
  ankiStatus.value = value;
  ankiStatus.dataset.state = state;
}

function startShortcutCapture(name: "shortcutKey" | "translateShortcutKey", button: HTMLButtonElement): void {
  capturingShortcutName = name;
  pendingShortcut = "";
  shortcutErrorFor(name).textContent = "";
  button.dataset.capturing = "";
  button.textContent = "按下快捷键";
  button.focus();
}

function finishShortcutCapture(): void {
  if (!capturingShortcutName) return;
  const otherName = capturingShortcutName === "shortcutKey" ? "translateShortcutKey" : "shortcutKey";
  if (normalizeShortcut(pendingShortcut) === normalizeShortcut(readFormInput(form, otherName))) {
    shortcutButtonFor(capturingShortcutName).textContent = "按下快捷键";
    shortcutErrorFor(capturingShortcutName).textContent = capturingShortcutName === "shortcutKey" ? "与翻译快捷键冲突，请按其他组合键。" : "与加入 Anki 快捷键冲突，请按其他组合键。";
    pendingShortcut = "";
    return;
  }
  delete shortcutButtonFor(capturingShortcutName).dataset.capturing;
  setFormInput(form, capturingShortcutName, pendingShortcut);
  shortcutButtonFor(capturingShortcutName).textContent = pendingShortcut;
  shortcutErrorFor(capturingShortcutName).textContent = "";
  capturingShortcutName = undefined;
  pendingShortcut = "";
  editDraftFromForm();
}

function isModifierKey(key: string): boolean {
  return key === "Control" || key === "Alt" || key === "Shift" || key === "Meta";
}

function shortcutButtonFor(name: "shortcutKey" | "translateShortcutKey"): HTMLButtonElement {
  return name === "shortcutKey" ? shortcutCapture : translateShortcutCapture;
}

function shortcutErrorFor(name: "shortcutKey" | "translateShortcutKey"): HTMLElement {
  return name === "shortcutKey" ? shortcutCaptureError : translateShortcutCaptureError;
}

function setupSectionNavigation() {
  const select = document.querySelector<HTMLSelectElement>("#section-select")!;
  const header = document.querySelector<HTMLElement>(".workspace-header")!;
  const entries = Array.from(document.querySelectorAll<HTMLAnchorElement>(".section-nav a[href^='#']")).flatMap((link) => {
    const section = document.getElementById(link.hash.slice(1));
    return section ? [{ link, section }] : [];
  });
  let visible = entries;
  let currentMode: string | undefined;
  select.addEventListener("change", () => {
    const entry = visible.find(entry => entry.section.id === select.value);
    if (!entry) return;
    entry.link.click();
    const heading = entry.section.querySelector("h2")!;
    heading.tabIndex = -1;
    heading.focus({ preventScroll: true });
  });
  let animationFrame: number | undefined;
  const render = (): void => {
    animationFrame = undefined;
    const atDocumentEnd = window.scrollY > 0 && window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 2;
    let activeEntry = atDocumentEnd ? visible.at(-1)! : visible[0]!;
    if (!atDocumentEnd) {
      const readingMarker = Math.min(window.innerHeight * 0.32, 240);
      let activeTop = Number.NEGATIVE_INFINITY;
      for (const entry of visible) {
        const sectionTop = entry.section.getBoundingClientRect().top;
        if (sectionTop > readingMarker) break;
        if (sectionTop > activeTop) {
          activeEntry = entry;
          activeTop = sectionTop;
        }
      }
    }
    if (activeEntry.link.hasAttribute("aria-current") && select.value === activeEntry.section.id) return;
    select.value = activeEntry.section.id;
    for (const entry of entries) {
      if (entry === activeEntry) entry.link.setAttribute("aria-current", "location");
      else entry.link.removeAttribute("aria-current");
    }
  };
  const scheduleRender = (): void => {
    if (animationFrame === undefined) animationFrame = window.requestAnimationFrame(render);
  };
  window.addEventListener("scroll", scheduleRender, { passive: true });
  window.addEventListener("resize", scheduleRender);
  window.addEventListener("hashchange", scheduleRender);
  new ResizeObserver(() => {
    document.documentElement.style.scrollPaddingTop = header.offsetHeight + "px";
    scheduleRender();
  }).observe(header);
  return {
    syncMode(mode: string) {
      if (mode === currentMode) return;
      currentMode = mode;
      for (const field of document.querySelectorAll<HTMLElement>("[data-online-settings]")) {
        field.hidden = mode === "dictionary";
      }
      visible = entries.filter(entry => !entry.section.hidden);
      select.replaceChildren(...visible.map(({ link, section }) => new Option(link.textContent!, section.id)));
      render();
    }
  };
}
