import { createContentMessage } from "../src/shared/messages";
import { sendRuntimeRequest } from "../src/shared/runtimeClient";

const toggle = document.querySelector<HTMLButtonElement>("#switch")!;
const theme = document.querySelector<HTMLButtonElement>("#theme")!;
theme.addEventListener("click", () => {
  const dark = document.body.classList.toggle("dark");
  theme.setAttribute("aria-pressed", String(dark));
  theme.textContent = dark ? "浅色背景" : "深色背景";
});

const settings = await sendRuntimeRequest(createContentMessage("settings.get", {}));
if (settings.type === "settings.response") {
  document.querySelector("#key")!.textContent = settings.payload.settings.translateShortcutKey;
  document.querySelector("#card-key")!.textContent = settings.payload.settings.shortcutKey;
}
toggle.disabled = false;
toggle.addEventListener("click", async () => {
  const response = await chrome.tabs.sendMessage(1, { type: "glossa.toggleTranslationState" });
  if (response?.ok) sessionStorage.setItem("preview.active", String(response.enabled));
});
