import { diagnosticPayloadFrom, isErrorPayload } from "../shared/errors";
import { createRequestMessage } from "../shared/messages";
import { sendRuntimeRequest } from "../shared/runtimeClient";
import { userMessageForError } from "../shared/userMessages";

const DEFAULT_SHORTCUT_SETTINGS_FAILURE_MESSAGE = "无法读取快捷键设置";
const PAGE_REQUEST_LIMIT_MS = 6_000;
const RETRY_DELAYS = [65, 100, 160, 250, 400];
const retryButton = document.querySelector<HTMLButtonElement>("#retry-page")!;
const cardShortcutHint = document.querySelector<HTMLElement>("#card-shortcut-hint")!;
const shortcutError = document.querySelector<HTMLOutputElement>("#shortcut-error")!;
const modeLabel = document.querySelector<HTMLElement>("#reading-mode")!;
const translateButton = document.querySelector<HTMLButtonElement>("#translate-page")!;
const translateButtonLabel = document.querySelector<HTMLElement>("#translate-page-label")!;
const pageStateLabel = document.querySelector<HTMLElement>("#page-state-label")!;
const pageStateMark = document.querySelector<HTMLElement>("#page-state-mark")!;
const optionsButton = document.querySelector<HTMLButtonElement>("#open-options")!;
const statusOutput = document.querySelector<HTMLOutputElement>("#popup-status")!;
const translateShortcutHint = document.querySelector<HTMLElement>("#translate-shortcut-hint")!;
let currentTabId: number | undefined;
let translationEnabled = false;

void initializeTranslationState();
void renderReadingSettings().catch(() => {
  shortcutError.value = DEFAULT_SHORTCUT_SETTINGS_FAILURE_MESSAGE;
});
retryButton.addEventListener("click", () => void initializeTranslationState());
translateButton.addEventListener("click", () => void toggleCurrentTab());
optionsButton.addEventListener("click", () => chrome.runtime.openOptionsPage());

class PageTimeout extends Error {}

async function beforeDeadline<T>(deadline: number, request: () => Promise<T>): Promise<T> {
  const remaining = deadline - performance.now();
  if (remaining <= 0) throw new PageTimeout();
  let timer: number | undefined;
  try {
    return await Promise.race([
      request(),
      new Promise<never>((_, reject) => {
        timer = window.setTimeout(() => reject(new PageTimeout()), remaining);
      })
    ]);
  } finally {
    window.clearTimeout(timer);
  }
}

async function initializeTranslationState(recovery = ""): Promise<void> {
  const deadline = performance.now() + PAGE_REQUEST_LIMIT_MS;
  const restoreFocus = document.activeElement === retryButton;
  currentTabId = undefined;
  translateButton.disabled = true;
  translateButton.hidden = false;
  translateButtonLabel.textContent = "请稍候";
  setStatus("");
  retryButton.hidden = true;
  pageStateLabel.textContent = "正在检查网页…";
  pageStateMark.dataset.state = "checking";
  let loaded = false;
  try {
    const [tab] = await beforeDeadline(deadline, () => chrome.tabs.query({ active: true, currentWindow: true }));
    if (!tab?.id) {
      renderUnavailable();
      return;
    }
    if (tab.url && /^(?:chrome(?:-extension)?|edge|devtools|about|view-source):|^https:\/\/chromewebstore\.google\.com\//i.test(tab.url)) {
      renderUnavailable("请打开普通英文网页。浏览器内部页面和应用商店不允许扩展修改内容。", false);
      return;
    }
    loaded = tab.status === "complete";
    const response = await probeTranslationState(tab.id, loaded, deadline);
    if (!isTranslationStateResponse(response)) {
      renderUnavailable(messageFromControlResponse(response));
      return;
    }
    currentTabId = tab.id;
    translationEnabled = response.enabled;
    renderAvailableState();
    setStatus(recovery);
  } catch (error) {
    if (error instanceof PageTimeout) renderUnavailable("请重新检查，或刷新网页后再试。", true, "连接超时");
    else renderUnavailable(loaded ? "此页尚未加载 Glossa。刷新网页后再试，或换一篇英文网页。" : undefined);
  } finally {
    if (restoreFocus && document.activeElement === document.body) {
      (retryButton.hidden ? translateButton : retryButton).focus();
    }
  }
}

async function probeTranslationState(tabId: number, loaded: boolean, deadline: number): Promise<unknown> {
  // A loading document may have no receiver yet. A booting receiver can also
  // fail to initialize, so both paths share a finite deadline.
  let attempt = 0;
  do {
    try {
      const response = await beforeDeadline(deadline, () =>
        chrome.tabs.sendMessage(tabId, { type: "glossa.getTranslationState" }, { frameId: 0 }));
      if (!isTranslationBootingResponse(response)) return response;
    } catch (error) {
      if (!isReceiverStartupError(error) || (loaded && attempt >= RETRY_DELAYS.length)) throw error;
    }
    const delay = RETRY_DELAYS[Math.min(attempt++, RETRY_DELAYS.length - 1)]!;
    await new Promise<void>(resolve => setTimeout(resolve, Math.min(delay, deadline - performance.now())));
  } while (performance.now() < deadline);
  throw new Error("Translation state unavailable");
}

function isReceiverStartupError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return message.includes("Receiving end does not exist") || message.includes("Could not establish connection");
}

async function toggleCurrentTab(): Promise<void> {
  if (currentTabId === undefined || translateButton.disabled) return;
  const tabId = currentTabId;
  const deadline = performance.now() + PAGE_REQUEST_LIMIT_MS;
  setStatus("");
  translateButton.disabled = true;
  translateButtonLabel.textContent = translationEnabled ? "正在停止…" : "正在开启…";
  try {
    const response = await beforeDeadline(deadline, () =>
      chrome.tabs.sendMessage(tabId, { type: "glossa.toggleTranslationState" }, { frameId: 0 }));
    if (!isTranslationStateResponse(response)) {
      setStatus(messageFromControlResponse(response));
      renderAvailableState();
      return;
    }
    translationEnabled = response.enabled;
    renderAvailableState(true);
  } catch (error) {
    // A lost reply does not tell us whether the click took effect. Never replay a toggle.
    if (error instanceof PageTimeout || isReceiverStartupError(error)) {
      await initializeTranslationState("未收到切换确认，已重新检查本页的翻译状态。");
      return;
    }
    setStatus(userMessageForError(diagnosticPayloadFrom(error, { reason: "runtime", message: "Translation toggle failed", service: "runtime" }), "runtime"));
    renderAvailableState();
    return;
  }

  try {
    // The main page owns its current state, including any newer keyboard action.
    await beforeDeadline(deadline, () =>
      chrome.tabs.sendMessage(tabId, { type: "glossa.setTranslationState", enabled: translationEnabled, childrenOnly: true }));
    window.close();
  } catch {
    renderAvailableState();
    setStatus("本页已切换，部分内嵌页面可能未同步。");
  }
}

function renderAvailableState(syncing = false): void {
  pageStateLabel.textContent = translationEnabled ? "翻译已开启" : "翻译已关闭";
  translateButton.hidden = false;
  translateButton.toggleAttribute("data-active", translationEnabled);
  pageStateMark.dataset.state = translationEnabled ? "active" : "available";
  translateButtonLabel.textContent = syncing ? "正在同步…" : translationEnabled ? "停止翻译" : "翻译本页";
  translateButton.disabled = syncing;
}

function renderUnavailable(message = "这个页面不支持 Glossa 翻译", retryable = true, label = "无法翻译此页面"): void {
  currentTabId = undefined;
  pageStateLabel.textContent = label;
  retryButton.hidden = !retryable;
  translateButton.hidden = true;
  pageStateMark.dataset.state = "unavailable";
  translateButtonLabel.textContent = "当前页面不可用";
  translateButton.disabled = true;
  setStatus(message);
}

function setStatus(value: string): void {
  statusOutput.value = value;
}

async function renderReadingSettings(): Promise<void> {
  const response = await sendRuntimeRequest(createRequestMessage("popup", "settings.get", {}));
  if (response.type === "error") throw new Error(response.payload.message);
  if (response.type !== "settings.response") throw new Error("Unexpected settings response");
  const settings = response.payload.settings;
  const mode = settings.translation.mode;
  modeLabel.textContent = mode === "dictionary" ? "本地词典" : mode === "llm" ? "普通 AI" : "词典 + Jev";
  renderShortcutHint(translateShortcutHint, settings.translateShortcutKey);
  renderShortcutHint(cardShortcutHint, settings.shortcutKey, true);
  document.getElementById("shortcuts")!.hidden = false;
}

function renderShortcutHint(container: HTMLElement, shortcut: string, card = false): void {
  const parts = shortcut.split("+").map(part => part.trim()).filter(Boolean);
  const keys = parts.join("+");
  container.setAttribute("aria-label", card ? `按住 ${keys} 并点击单词` : keys);
  container.replaceChildren(...parts.map((part, index) => {
    const group = document.createElement("span");
    group.className = "shortcut-part";
    if (card && index === 0) group.append("按住");
    if (index > 0) {
      const separator = document.createElement("span");
      separator.className = "shortcut-separator";
      separator.textContent = "+";
      group.append(separator);
    }
    const keycap = document.createElement("kbd");
    keycap.textContent = part;
    group.append(keycap);
    if (card && index === parts.length - 1) group.append("并点击单词");
    return group;
  }));
}

function isTranslationStateResponse(value: unknown): value is { ok: true; enabled: boolean } {
  return typeof value === "object" && value !== null && "ok" in value && value.ok === true && "enabled" in value && typeof value.enabled === "boolean";
}

function isTranslationBootingResponse(value: unknown): value is { phase: "booting" } {
  return typeof value === "object" && value !== null && "phase" in value && value.phase === "booting";
}

function messageFromControlResponse(value: unknown): string {
  if (hasControlError(value)) return userMessageForError(value.error, "runtime");
  return "扩展暂时无法处理请求，请重新打开扩展或刷新页面。";
}

function hasControlError(value: unknown): value is { ok: false; error: Parameters<typeof userMessageForError>[0] } {
  return typeof value === "object" && value !== null && "ok" in value && value.ok === false && "error" in value && isErrorPayload(value.error);
}
