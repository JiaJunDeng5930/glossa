import { mergeStoredSettings, settingsOverrides } from "../src/shared/settings";

// Run the built service worker and page in separate message channels. Only
// Chrome's transport and external HTTP effects are replaced in the preview.
function channel<Args extends unknown[]>() {
  const listeners = new Set<(...args: Args) => void>();
  return {
    addListener(listener: (...args: Args) => void) { listeners.add(listener); },
    removeListener(listener: (...args: Args) => void) { listeners.delete(listener); },
    send(...args: Args) { for (const listener of listeners) listener(...args); }
  };
}

type Reply = (value: unknown) => void;
type MessageArgs = [message: unknown, sender: unknown, reply: Reply];
const worker = channel<MessageArgs>();
const content = channel<MessageArgs>();
const connections = channel<[unknown]>();
const changes = channel<[unknown, string]>();
const entry = document.querySelector<HTMLScriptElement>("script[data-preview-entry]")!.dataset.previewEntry!;
const reading = entry === "content";
const saved = () => mergeStoredSettings(JSON.parse(sessionStorage.getItem("preview.preferences") ?? "null") ?? undefined);
const active = () => sessionStorage.getItem("preview.active") !== "false";
const article = "/reading";

function connect({ name }: { name: string }) {
  const inbound = channel<[unknown]>();
  const outbound = channel<[unknown]>();
  const onDisconnect = channel<[]>();
  let connected = true;
  const endpoint = (onMessage: typeof inbound, peer: typeof outbound) => ({
    name, onMessage, onDisconnect,
    disconnect() {
      if (!connected) return;
      connected = false;
      onDisconnect.send();
    },
    postMessage(message: unknown) {
      const copy = structuredClone(message);
      queueMicrotask(() => { if (connected) peer.send(copy); });
    }
  });
  connections.send(endpoint(inbound, outbound));
  return endpoint(outbound, inbound);
}

const runtime = {
  onMessage: worker,
  onInstalled: channel<[]>(),
  onConnect: connections,
  getURL: (path: string) => new URL("/" + path, location.origin).href,
  openOptionsPage() { location.assign("/options/options.html"); },
  sendMessage(message: unknown, reply: Reply) {
    queueMicrotask(() => worker.send(structuredClone(message), { tab: { id: 1 }, frameId: 0 }, reply));
  },
  connect
};

const local = {
  get(_key: string, callback: Reply) {
    const settings = saved();
    if (reading) {
      settings.translation.mode = "dictionary";
      settings.autoTranslateEnabled = active();
    }
    queueMicrotask(() => callback({ settings }));
  },
  set({ settings }: { settings: unknown }, callback: () => void) {
    const previous = saved();
    const next = mergeStoredSettings(settings);
    // Never persist a developer's credentials in a regular browser origin.
    for (const service of [next.ai, next.jev]) if (service.apiKey) service.apiKey = "preview";
    sessionStorage.setItem("preview.preferences", JSON.stringify(settingsOverrides(next)));
    queueMicrotask(() => {
      callback();
      changes.send({ settings: { oldValue: previous, newValue: next } }, "local");
    });
  }
};

// In this preview, opening the popup replaces the article in the same tab.
// Snapshot the reader's live state on departure, including keyboard changes.
if (reading) {
  window.addEventListener("pagehide", () => {
    content.send({ type: "glossa.getTranslationState" }, {}, response => {
      if (response && typeof response === "object" && "enabled" in response && typeof response.enabled === "boolean") {
        sessionStorage.setItem("preview.active", String(response.enabled));
      }
    });
  });
}

const tabs = {
  async query() { return [{ id: 1, status: "complete", url: location.origin + article }]; },
  async sendMessage(_tab: number, message: { type: string; enabled?: boolean }) {
    if (reading) return new Promise<unknown>(reply => content.send(message, {}, reply));
    if (message.type === "glossa.toggleTranslationState") sessionStorage.setItem("preview.active", String(!active()));
    if (message.type === "glossa.setTranslationState") sessionStorage.setItem("preview.active", String(message.enabled));
    return { ok: true, enabled: active() };
  }
};

if (!globalThis.chrome) Reflect.set(globalThis, "chrome", {});
Object.assign(globalThis.chrome, { runtime, storage: { local, onChanged: changes }, tabs });
window.close = () => location.assign(article);
const readAsset = window.fetch.bind(window);
window.fetch = async (request, init) => {
  if (init?.method !== "POST") {
    const url = new URL(request instanceof Request ? request.url : request, location.href);
    if (url.origin !== location.origin) throw new Error("External connections are disabled in preview");
    return readAsset(request, init);
  }
  const data = JSON.parse(String(init.body));
  const actions: Record<string, unknown> = {
    version: 6, deckNames: ["Glossa", "Default", "Reading"],
    modelNames: ["Basic", "Basic (and reversed card)"], modelFieldNames: ["Front", "Back"],
    addNote: Date.now()
  };
  if (data.action) return Response.json({ result: actions[data.action], error: null });
  if (data.questions) return Response.json({ answers: { dictionary_sense: { choice: "sense_1" } } });
  return Response.json({ items: [], output_text: "OK", choices: [{ message: { content: "OK" }, text: "OK" }] });
};

const load = (file: string) => import(file);
await load("/background.js");
runtime.onMessage = content;
await load("/" + entry + ".js");
if (reading) await load("/ui-preview/.generated/translation.js");
