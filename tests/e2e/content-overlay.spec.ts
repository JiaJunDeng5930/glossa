import { expect, test, type Frame, type Page } from "@playwright/test";
import { resolve } from "node:path";
import { DEFAULT_SETTINGS, type GlossaSettings } from "../../src/shared/types";

type RuntimeSettings = Partial<GlossaSettings>;

test("content bundle waits for manual activation before requesting glosses", async ({ page }) => {
  await page.setContent("<main><p>Manual archive appears here.</p></main>");
  await installChromeRuntime(page, {
    shortcutKey: "Alt",
    translateShortcutKey: "Alt+G",
    autoTranslateEnabled: false,
    knownWordList: "junior-high"
  });
  await page.evaluate(() => {
    Reflect.set(window, "__glossaOnScan", (message: { payload: { scanId: string; sentences: Array<{ tokens: Array<{ id: string; surface: string }> }> } }, emit: (response: unknown) => void) => {
      const glossToken = Reflect.get(window, "glossToken") as (scanId: string, tokenId: string, status: string, item?: unknown) => unknown;
      const glossDone = Reflect.get(window, "glossDone") as (scanId: string) => unknown;
      const manualToken = message.payload.sentences
        .flatMap((sentence) => sentence.tokens)
        .find((token) => token.surface.toLowerCase() === "manual");
      if (manualToken) {
        emit(glossToken(message.payload.scanId, manualToken.id, "ready", { tokenId: manualToken.id, targetText: manualToken.surface, display: "手动" }));
      }
      emit(glossDone(message.payload.scanId));
    });
  });
  await page.addScriptTag({ type: "module", path: resolve("dist/content.js") });
  await page.waitForTimeout(300);
  expect(await sentMessageTypes(page)).toEqual(["settings.get"]);

  const controlState = await page.evaluate(async () => {
    const listeners = Reflect.get(window, "__glossaListeners") as Array<(message: unknown, sender: unknown, sendResponse: (response: unknown) => void) => boolean | void>;
    const send = (message: unknown) => new Promise<unknown>((resolve) => {
      let responded = false;
      const sendResponse = (response: unknown) => {
        responded = true;
        resolve(response);
      };
      const pending = listeners[0]?.(message, {}, sendResponse);
      if (pending !== true && !responded) {
        resolve(undefined);
      }
    });
    const before = await send({ type: "glossa.getTranslationState" });
    const enabled = await send({ type: "glossa.setTranslationState", enabled: true });
    return { before, enabled };
  });
  expect(controlState).toEqual({
    before: { ok: true, enabled: false },
    enabled: { ok: true, enabled: true }
  });

  await page.waitForFunction(() => document.querySelector("[data-glossa-token-label]")?.getAttribute("data-glossa-visual") === "手动");
  expect(await sentMessageTypes(page)).toContain("gloss.scan.chunk");
});

test("content bundle applies the automatic default after inactive SPA navigation", async ({ page }) => {
  await page.route("https://route.test/**", (route) => route.fulfill({
    contentType: "text/html",
    body: "<!doctype html><html><body><main><p>Quiet archive appears here.</p></main></body></html>"
  }));
  await page.goto("https://route.test/one");
  await installChromeRuntime(page, {
    autoTranslateEnabled: false,
    knownWordList: "junior-high"
  });
  await page.evaluate(() => {
    Reflect.set(window, "__glossaOnScan", (message: { payload: { scanId: string; sentences: Array<{ tokens: Array<{ id: string; surface: string }> }> } }, emit: (response: unknown) => void) => {
      const glossToken = Reflect.get(window, "glossToken") as (scanId: string, tokenId: string, status: string, item?: unknown) => unknown;
      const glossDone = Reflect.get(window, "glossDone") as (scanId: string) => unknown;
      const automatic = message.payload.sentences
        .flatMap((sentence) => sentence.tokens)
        .find((token) => token.surface.toLowerCase() === "automatic");
      if (automatic) {
        emit(glossToken(message.payload.scanId, automatic.id, "ready", {
          tokenId: automatic.id,
          targetText: automatic.surface,
          display: "自动"
        }));
      }
      emit(glossDone(message.payload.scanId));
    });
  });
  await page.addScriptTag({ type: "module", path: resolve("dist/content.js") });
  await page.waitForTimeout(250);

  await page.evaluate(() => {
    const current = Reflect.get(window, "__glossaRuntimeSettings") as GlossaSettings;
    const changeSettings = Reflect.get(window, "__glossaChangeSettings") as (settings: GlossaSettings) => void;
    changeSettings({ ...current, autoTranslateEnabled: true });
    history.pushState({}, "", "/two");
    document.querySelector("p")!.textContent = "Automatic archive appears on the next route.";
  });

  await expect(page.locator('[data-glossa-token-label][data-glossa-visual="自动"]')).toHaveCount(1, { timeout: 2_000 });
  const nextRouteState = await page.evaluate(async () => {
    const current = Reflect.get(window, "__glossaRuntimeSettings") as GlossaSettings;
    const changeSettings = Reflect.get(window, "__glossaChangeSettings") as (settings: GlossaSettings) => void;
    changeSettings({ ...current, autoTranslateEnabled: false });
    history.pushState({}, "", "/three");
    const listeners = Reflect.get(window, "__glossaListeners") as Array<(message: unknown, sender: unknown, sendResponse: (response: unknown) => void) => boolean | void>;
    return await new Promise<unknown>((resolve) => {
      listeners[0]?.({ type: "glossa.getTranslationState" }, {}, resolve);
    });
  });
  expect(nextRouteState).toEqual({ ok: true, enabled: false });
  await expect(page.locator("[data-glossa-token]")).toHaveCount(0);

  const restoredRouteState = await page.evaluate(async () => {
    const current = Reflect.get(window, "__glossaRuntimeSettings") as GlossaSettings;
    const changeSettings = Reflect.get(window, "__glossaChangeSettings") as (settings: GlossaSettings) => void;
    changeSettings({ ...current, autoTranslateEnabled: true });
    history.pushState({}, "", "/four");
    const listeners = Reflect.get(window, "__glossaListeners") as Array<(message: unknown, sender: unknown, sendResponse: (response: unknown) => void) => boolean | void>;
    return await new Promise<unknown>((resolve) => {
      listeners[0]?.({ type: "glossa.getTranslationState" }, {}, resolve);
    });
  });
  expect(restoredRouteState).toEqual({ ok: true, enabled: true });
  await expect(page.locator('[data-glossa-token-label][data-glossa-visual="自动"]')).toHaveCount(1, { timeout: 2_000 });
});

test("content bundle toggles page translation with the configured shortcut", async ({ page }) => {
  await page.route("https://shortcut.test/**", (route) => route.fulfill({
    contentType: "text/html",
    body: "<!doctype html><html><body><main><p>Shortcut archive appears here.</p></main></body></html>"
  }));
  await page.goto("https://shortcut.test/one");
  await installChromeRuntime(page, {
    shortcutKey: "Alt",
    translateShortcutKey: "Ctrl+Shift+G",
    autoTranslateEnabled: false,
    knownWordList: "junior-high"
  });
  await page.evaluate(() => {
    Reflect.set(window, "__glossaOnScan", (message: { payload: { scanId: string; sentences: Array<{ tokens: Array<{ id: string; surface: string }> }> } }, emit: (response: unknown) => void) => {
      const glossToken = Reflect.get(window, "glossToken") as (scanId: string, tokenId: string, status: string, item?: unknown) => unknown;
      const glossDone = Reflect.get(window, "glossDone") as (scanId: string) => unknown;
      const shortcutToken = message.payload.sentences
        .flatMap((sentence) => sentence.tokens)
        .find((token) => token.surface.toLowerCase() === "shortcut");
      if (shortcutToken) {
        emit(glossToken(message.payload.scanId, shortcutToken.id, "ready", { tokenId: shortcutToken.id, targetText: shortcutToken.surface, display: "快捷" }));
      }
      emit(glossDone(message.payload.scanId));
    });
  });
  await page.addScriptTag({ type: "module", path: resolve("dist/content.js") });
  await page.waitForTimeout(300);
  expect(await sentMessageTypes(page)).toEqual(["settings.get"]);

  await pressTranslationShortcut(page);

  await page.waitForFunction(() => document.querySelector("[data-glossa-token-label]")?.getAttribute("data-glossa-visual") === "快捷");
  expect(await sentMessageTypes(page)).toContain("gloss.scan.chunk");

  const scanCount = (await sentMessageTypes(page)).filter((type) => type === "gloss.scan.chunk").length;

  await pressTranslationShortcut(page);

  await expect(page.locator("[data-glossa-token]")).toHaveCount(0);
  await expect(page.locator("p")).toHaveText("Shortcut archive appears here.");

  await page.locator("p").evaluate((element) => {
    element.textContent = "Shortcut archive mutates while closed.";
  });
  await page.waitForTimeout(250);

  expect((await sentMessageTypes(page)).filter((type) => type === "gloss.scan.chunk")).toHaveLength(scanCount);
  await expect(page.locator("[data-glossa-token]")).toHaveCount(0);

  await pressTranslationShortcut(page);

  await page.waitForFunction(() => document.querySelector("[data-glossa-token-label]")?.getAttribute("data-glossa-visual") === "快捷");
  expect((await sentMessageTypes(page)).filter((type) => type === "gloss.scan.chunk").length).toBe(scanCount + 1);

  await page.evaluate(() => history.pushState({}, "", "/two"));
  await pressTranslationShortcut(page);

  await expect(page.locator('[data-glossa-token-label][data-glossa-visual="快捷"]')).toHaveCount(1, { timeout: 2_000 });
});

test("content bundle applies saved appearance and shortcuts without changing the active route state", async ({ page }) => {
  await page.setContent("<main><p>Dynamic archive appears here.</p></main>");
  await installChromeRuntime(page, {
    shortcutKey: "Alt",
    translateShortcutKey: "Ctrl+Shift+G",
    autoTranslateEnabled: true,
    knownWordList: "junior-high"
  });
  await page.evaluate(() => {
    Reflect.set(window, "__glossaOnScan", (message: { payload: { scanId: string; sentences: Array<{ tokens: Array<{ id: string; surface: string }> }> } }, emit: (response: unknown) => void) => {
      const glossToken = Reflect.get(window, "glossToken") as (scanId: string, tokenId: string, status: string, item?: unknown) => unknown;
      const glossDone = Reflect.get(window, "glossDone") as (scanId: string) => unknown;
      const token = message.payload.sentences
        .flatMap((sentence) => sentence.tokens)
        .find((candidate) => candidate.surface.toLowerCase() === "dynamic");
      if (token) {
        emit(glossToken(message.payload.scanId, token.id, "ready", { tokenId: token.id, targetText: token.surface, display: "动态" }));
      }
      emit(glossDone(message.payload.scanId));
    });
  });
  await page.addScriptTag({ type: "module", path: resolve("dist/content.js") });
  await page.waitForFunction(() => document.querySelector("[data-glossa-token-label]")?.getAttribute("data-glossa-visual") === "动态");

  await page.evaluate(() => {
    const current = Reflect.get(window, "__glossaRuntimeSettings") as GlossaSettings;
    const changeSettings = Reflect.get(window, "__glossaChangeSettings") as (settings: GlossaSettings) => void;
    changeSettings({
      ...current,
      autoTranslateEnabled: false,
      shortcutKey: "Shift",
      translateShortcutKey: "Alt+H",
      appearance: { ...current.appearance, textColor: "#ff0000" }
    });
  });

  await expect.poll(() => page.locator("[data-glossa-token]").evaluate((node) => node.style.getPropertyValue("--glossa-text-color"))).toBe("#ff0000");
  await pressTranslationShortcut(page);
  await expect(page.locator("[data-glossa-token]")).toHaveCount(1);
  await page.keyboard.down("Alt");
  await page.keyboard.press("KeyH");
  await page.keyboard.up("Alt");
  await expect(page.locator("[data-glossa-token]")).toHaveCount(0);
});

async function holdLearningWords(page: Page): Promise<void> {
  await page.route("https://reading.test/**", route => route.fulfill({
    contentType: "text/html", body: "<main><p>We go to school in the morning near a lighthouse.</p></main>"
  }));
  await page.goto("https://reading.test/one");
  await installChromeRuntime(page, { autoTranslateEnabled: true, translateShortcutKey: "Alt+G" });
  await page.evaluate(() => {
    window.fetch = async () => new Response("we go to school in the morning near a");
    const pending: Array<(lemma: string | null) => void> = [];
    Reflect.set(window, "finishReading", (index: number, lemma: string | null) => pending[index]!(lemma));
    Reflect.set(window, "__glossaOnSendMessage", (message: { type: string; requestId: string }) => {
      if (message.type !== "reading.prepare") return;
      return new Promise((resolve, reject) => pending.push(lemma => {
        if (!lemma) return reject(new Error("Failed database read"));
        resolve({
          type: "reading.prepared", version: 1, requestId: message.requestId, source: "service-worker",
          target: "content-script", createdAt: Date.now(), payload: { words: [{ lemma, expiresAt: Date.now() + 60_000 }] }
        });
      }));
    });
    Reflect.set(window, "__glossaOnScan", (message: { payload: { scanId: string; sentences: Array<{ tokens: Array<{ id: string; surface: string }> }> } }, emit: (response: unknown) => void) => {
      const { scanId, sentences } = message.payload;
      for (const token of sentences.flatMap(sentence => sentence.tokens)) {
        emit(Reflect.get(window, "glossToken")(scanId, token.id, "ready", { tokenId: token.id, targetText: token.surface, display: "释义" }));
      }
      emit(Reflect.get(window, "glossDone")(scanId));
    });
  });
  await page.addScriptTag({ type: "module", path: resolve("dist/content.js") });
  await expect(page.locator('[data-glossa-surface="lighthouse"]')).toBeVisible();
}

test("slow learning records do not block reading and a failed preparation can recover", async ({ page }) => {
  await holdLearningWords(page);
  const attempts = async () => (await sentMessageTypes(page)).filter(type => type === "reading.prepare").length;
  expect(await attempts()).toBe(1);
  await page.evaluate(() => Reflect.get(window, "finishReading")(0, null));
  await page.evaluate(() => document.querySelector("main")!.append(document.createElement("p")));
  await expect.poll(attempts).toBe(2);
  await page.evaluate(() => Reflect.get(window, "finishReading")(1, "go"));
  await expect(page.locator('[data-glossa-surface="go"]')).toBeVisible();
  await expect(page.locator('[data-glossa-surface="school"]')).toHaveCount(0);
  expect(await attempts()).toBe(2);
});

test("late learning words cannot cross a switch or a chapter change", async ({ page }) => {
  await holdLearningWords(page);
  const lighthouse = page.locator('[data-glossa-surface="lighthouse"]');
  await page.keyboard.press("Alt+g");
  await expect(lighthouse).toHaveCount(0);
  await page.keyboard.press("Alt+g");
  await expect(lighthouse).toBeVisible();
  await page.evaluate(() => history.pushState({}, "", "/two"));
  await expect.poll(async () => (await sentMessageTypes(page)).filter(type => type === "reading.prepare").length).toBe(3);
  await page.evaluate(() => {
    const finish = Reflect.get(window, "finishReading");
    finish(2, "school");
    finish(1, null);
    finish(0, "go");
  });
  await expect(page.locator('[data-glossa-surface="school"]')).toBeVisible();
  await page.evaluate(() => {
    const p = document.createElement("p");
    p.textContent = "We go to school in the morning.";
    document.querySelector("main")!.replaceChildren(p);
  });
  await expect(page.locator('[data-glossa-surface="school"]')).toBeVisible();
  await expect(page.locator('[data-glossa-surface="go"]')).toHaveCount(0);
  expect((await sentMessageTypes(page)).filter(type => type === "reading.prepare")).toHaveLength(3);
});

test("manual pages defer the word list until activation and honor edits during loading", async ({ page }) => {
  await page.setContent("<main><p>Deferred archive appears here.</p></main>");
  await installChromeRuntime(page, { translateShortcutKey: "Ctrl+Shift+G", autoTranslateEnabled: false, knownWordList: "junior-high" });
  await page.evaluate(() => {
    chrome.runtime.getURL = () => "https://wordlists.test/junior-high.txt";
    let resolveList!: (response: Response) => void;
    Reflect.set(window, "fetch", () => new Promise<Response>((resolve) => {
      resolveList = resolve;
      Reflect.set(window, "__glossaKnownWordsPending", true);
    }));
    Reflect.set(window, "__releaseKnownWords", () => resolveList(new Response("", { status: 200 })));
    Reflect.set(window, "__glossaOnScan", (message: { payload: { scanId: string; sentences: Array<{ tokens: Array<{ id: string; surface: string }> }> } }, emit: (response: unknown) => void) => {
      const glossToken = Reflect.get(window, "glossToken") as (scanId: string, tokenId: string, status: string, item?: unknown) => unknown;
      const glossDone = Reflect.get(window, "glossDone") as (scanId: string) => unknown;
      const token = message.payload.sentences.flatMap((sentence) => sentence.tokens)
        .find((candidate) => candidate.surface.toLowerCase() === "deferred");
      if (token) {
        emit(glossToken(message.payload.scanId, token.id, "ready", { tokenId: token.id, targetText: token.surface, display: "延后" }));
      }
      emit(glossDone(message.payload.scanId));
    });
  });
  await page.addScriptTag({ type: "module", path: resolve("dist/content.js") });
  await page.waitForFunction(() => document.getElementById("glossa-overlay"));
  expect(await page.evaluate(() => Reflect.get(window, "__glossaKnownWordsPending"))).toBeUndefined();
  await pressTranslationShortcut(page);
  await page.waitForFunction(() => Reflect.get(window, "__glossaKnownWordsPending") === true);

  await page.evaluate(() => {
    const current = Reflect.get(window, "__glossaRuntimeSettings") as GlossaSettings;
    const changeSettings = Reflect.get(window, "__glossaChangeSettings") as (settings: GlossaSettings) => void;
    changeSettings({ ...current, autoTranslateEnabled: true });
    (Reflect.get(window, "__releaseKnownWords") as () => void)();
  });

  await expect(page.locator('[data-glossa-token-label][data-glossa-visual="延后"]')).toHaveCount(1, { timeout: 2_000 });
});

test("content bundle synchronizes a late child frame with the top-frame translation state", async ({ page }) => {
  // @verifies glossa.extension_contracts.frame_state_sync.child_apply
  await page.setContent('<iframe srcdoc="<main><p>Deferred archive appears here.</p></main>"></iframe>');
  const frame = page.frames().find((candidate) => candidate.parentFrame() === page.mainFrame());
  if (!frame) {
    throw new Error("Child frame was not created");
  }
  await installChromeRuntime(frame, { autoTranslateEnabled: false, knownWordList: "junior-high" });
  await frame.evaluate(() => {
    Reflect.set(window, "__glossaOnSendMessage", (message: { type: string; requestId: string; source: "content-script" }) => {
      if (message.type !== "translation.state.sync") {
        return undefined;
      }
      return Promise.resolve({
        type: "translation.state.response",
        version: 1,
        requestId: message.requestId,
        source: "service-worker",
        target: message.source,
        createdAt: Date.now(),
        payload: { enabled: true }
      });
    });
    Reflect.set(window, "__glossaOnScan", (message: { payload: { scanId: string; sentences: Array<{ tokens: Array<{ id: string; surface: string }> }> } }, emit: (response: unknown) => void) => {
      const glossToken = Reflect.get(window, "glossToken") as (scanId: string, tokenId: string, status: string, item?: unknown) => unknown;
      const glossDone = Reflect.get(window, "glossDone") as (scanId: string) => unknown;
      const token = message.payload.sentences.flatMap((sentence) => sentence.tokens)
        .find((candidate) => candidate.surface.toLowerCase() === "deferred");
      if (token) {
        emit(glossToken(message.payload.scanId, token.id, "ready", { tokenId: token.id, targetText: token.surface, display: "延后" }));
      }
      emit(glossDone(message.payload.scanId));
    });
  });

  await frame.addScriptTag({ type: "module", path: resolve("dist/content.js") });

  await expect(frame.locator('[data-glossa-token-label][data-glossa-visual="延后"]')).toHaveCount(1, { timeout: 2_000 });
  expect(await frame.evaluate(() => (Reflect.get(window, "__glossaMessages") as Array<{ type?: string }>).some((message) => message.type === "translation.state.sync"))).toBe(true);
});

test("content bundle replaces active glosses after generation settings change", async ({ page }) => {
  await page.setContent("<main><p>Dynamic archive appears here.</p></main>");
  await installChromeRuntime(page, {
    autoTranslateEnabled: true,
    knownWordList: "junior-high",
    modelVersion: "gpt-original"
  });
  await page.evaluate(() => {
    Reflect.set(window, "__glossaRefreshFlags", []);
    Reflect.set(window, "__glossaOnScan", (message: { payload: { scanId: string; sentences: Array<{ tokens: Array<{ id: string; surface: string; forceRefresh?: boolean }> }> } }, emit: (response: unknown) => void) => {
      const glossToken = Reflect.get(window, "glossToken") as (scanId: string, tokenId: string, status: string, item?: unknown) => unknown;
      const glossDone = Reflect.get(window, "glossDone") as (scanId: string) => unknown;
      const settings = Reflect.get(window, "__glossaRuntimeSettings") as GlossaSettings;
      const token = message.payload.sentences
        .flatMap((sentence) => sentence.tokens)
        .find((candidate) => candidate.surface.toLowerCase() === "dynamic");
      if (token) {
        (Reflect.get(window, "__glossaRefreshFlags") as Array<boolean | undefined>).push(token.forceRefresh);
        const display = settings.modelVersion === "gpt-revised" ? "新版" : "旧版";
        emit(glossToken(message.payload.scanId, token.id, "ready", { tokenId: token.id, targetText: token.surface, display }));
      }
      emit(glossDone(message.payload.scanId));
    });
  });
  await page.addScriptTag({ type: "module", path: resolve("dist/content.js") });
  await page.waitForFunction(() => document.querySelector("[data-glossa-token-label]")?.getAttribute("data-glossa-visual") === "旧版");

  await page.evaluate(() => {
    const current = Reflect.get(window, "__glossaRuntimeSettings") as GlossaSettings;
    const changeSettings = Reflect.get(window, "__glossaChangeSettings") as (settings: GlossaSettings) => void;
    changeSettings({ ...current, modelVersion: "gpt-revised" });
  });

  await page.waitForFunction(() => document.querySelector("[data-glossa-token-label]")?.getAttribute("data-glossa-visual") === "新版");
  expect(await page.evaluate(() => Reflect.get(window, "__glossaRefreshFlags"))).toEqual([undefined, true]);
});

test("content bundle preserves generation refresh eligibility outside the viewport", async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 500 });
  await page.setContent("<main><p id=\"target\">Deferred archive appears here.</p><div style=\"height: 1600px\"></div></main>");
  await installChromeRuntime(page, { autoTranslateEnabled: true, knownWordList: "junior-high", modelVersion: "gpt-original" });
  await page.evaluate(() => {
    Reflect.set(window, "__glossaRefreshFlags", []);
    Reflect.set(window, "__glossaOnScan", (message: { payload: { scanId: string; sentences: Array<{ tokens: Array<{ id: string; surface: string; forceRefresh?: boolean }> }> } }, emit: (response: unknown) => void) => {
      const glossToken = Reflect.get(window, "glossToken") as (scanId: string, tokenId: string, status: string, item?: unknown) => unknown;
      const glossDone = Reflect.get(window, "glossDone") as (scanId: string) => unknown;
      const settings = Reflect.get(window, "__glossaRuntimeSettings") as GlossaSettings;
      const token = message.payload.sentences.flatMap((sentence) => sentence.tokens)
        .find((candidate) => candidate.surface.toLowerCase() === "deferred");
      if (token) {
        (Reflect.get(window, "__glossaRefreshFlags") as Array<boolean | undefined>).push(token.forceRefresh);
        emit(glossToken(message.payload.scanId, token.id, "ready", {
          tokenId: token.id,
          targetText: token.surface,
          display: settings.modelVersion === "gpt-revised" ? "新版" : "旧版"
        }));
      }
      emit(glossDone(message.payload.scanId));
    });
  });
  await page.addScriptTag({ type: "module", path: resolve("dist/content.js") });
  await expect(page.locator('[data-glossa-token-label][data-glossa-visual="旧版"]')).toHaveCount(1);

  await page.evaluate(() => scrollTo(0, 1200));
  await expect.poll(() => page.locator("#target").evaluate((element) => element.getBoundingClientRect().bottom < 0)).toBe(true);
  await page.evaluate(() => {
    const current = Reflect.get(window, "__glossaRuntimeSettings") as GlossaSettings;
    const changeSettings = Reflect.get(window, "__glossaChangeSettings") as (settings: GlossaSettings) => void;
    changeSettings({ ...current, modelVersion: "gpt-revised" });
  });
  await expect(page.locator("[data-glossa-token]")).toHaveCount(0);
  await page.evaluate(() => scrollTo(0, 0));

  await expect(page.locator('[data-glossa-token-label][data-glossa-visual="新版"]')).toHaveCount(1, { timeout: 2_000 });
  expect(await page.evaluate(() => Reflect.get(window, "__glossaRefreshFlags"))).toEqual([undefined, true]);
});

test("content bundle collects generation refresh keys from open shadow roots", async ({ page }) => {
  await page.setContent("<main><article id=\"host\"></article></main>");
  await page.locator("#host").evaluate((host) => {
    const shadow = host.attachShadow({ mode: "open" });
    shadow.innerHTML = "<p>Quizzical archive appears here.</p>";
  });
  await installChromeRuntime(page, { autoTranslateEnabled: true, knownWordList: "junior-high", modelVersion: "gpt-original" });
  await page.evaluate(() => {
    Reflect.set(window, "__glossaRefreshFlags", []);
    Reflect.set(window, "__glossaOnScan", (message: { payload: { scanId: string; sentences: Array<{ tokens: Array<{ id: string; surface: string; forceRefresh?: boolean }> }> } }, emit: (response: unknown) => void) => {
      const glossToken = Reflect.get(window, "glossToken") as (scanId: string, tokenId: string, status: string, item?: unknown) => unknown;
      const glossDone = Reflect.get(window, "glossDone") as (scanId: string) => unknown;
      const settings = Reflect.get(window, "__glossaRuntimeSettings") as GlossaSettings;
      const token = message.payload.sentences.flatMap((sentence) => sentence.tokens)
        .find((candidate) => candidate.surface.toLowerCase() === "quizzical");
      if (token) {
        (Reflect.get(window, "__glossaRefreshFlags") as Array<boolean | undefined>).push(token.forceRefresh);
        emit(glossToken(message.payload.scanId, token.id, "ready", {
          tokenId: token.id,
          targetText: token.surface,
          display: settings.modelVersion === "gpt-revised" ? "新版" : "旧版"
        }));
      }
      emit(glossDone(message.payload.scanId));
    });
  });
  await page.addScriptTag({ type: "module", path: resolve("dist/content.js") });
  await page.waitForFunction(() => document.querySelector("#host")?.shadowRoot?.querySelector("[data-glossa-token-label]")?.getAttribute("data-glossa-visual") === "旧版");

  await page.evaluate(() => {
    const current = Reflect.get(window, "__glossaRuntimeSettings") as GlossaSettings;
    const changeSettings = Reflect.get(window, "__glossaChangeSettings") as (settings: GlossaSettings) => void;
    changeSettings({ ...current, modelVersion: "gpt-revised" });
  });

  await page.waitForFunction(() => document.querySelector("#host")?.shadowRoot?.querySelector("[data-glossa-token-label]")?.getAttribute("data-glossa-visual") === "新版");
  expect(await page.evaluate(() => Reflect.get(window, "__glossaRefreshFlags"))).toEqual([undefined, true]);
});

test("content bundle refreshes every pending occurrence of a repeated lemma", async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 500 });
  await page.setContent("<main><p>Dynamic first passage appears here.</p><p id=\"second\" style=\"margin-top: 1000px\">Dynamic second passage appears here.</p></main>");
  await installChromeRuntime(page, { autoTranslateEnabled: true, knownWordList: "junior-high", modelVersion: "gpt-original" });
  await page.evaluate(() => {
    Reflect.set(window, "__glossaOnScan", (message: { payload: { scanId: string; sentences: Array<{ tokens: Array<{ id: string; surface: string; forceRefresh?: boolean }> }> } }, emit: (response: unknown) => void) => {
      const glossToken = Reflect.get(window, "glossToken") as (scanId: string, tokenId: string, status: string, item?: unknown) => unknown;
      const glossDone = Reflect.get(window, "glossDone") as (scanId: string) => unknown;
      const settings = Reflect.get(window, "__glossaRuntimeSettings") as GlossaSettings;
      for (const token of message.payload.sentences.flatMap((sentence) => sentence.tokens).filter((candidate) => candidate.surface.toLowerCase() === "dynamic")) {
        emit(glossToken(message.payload.scanId, token.id, "ready", {
          tokenId: token.id,
          targetText: token.surface,
          display: settings.modelVersion === "gpt-revised" ? "新版" : "旧版"
        }));
      }
      emit(glossDone(message.payload.scanId));
    });
  });
  await page.addScriptTag({ type: "module", path: resolve("dist/content.js") });
  await expect(page.locator('[data-glossa-token-label][data-glossa-visual="旧版"]')).toHaveCount(1);
  await page.evaluate(() => scrollTo(0, 1000));
  await expect(page.locator('[data-glossa-token-label][data-glossa-visual="旧版"]')).toHaveCount(2, { timeout: 2_000 });

  await page.evaluate(() => {
    document.querySelector<HTMLElement>("#second")!.style.marginTop = "0";
    scrollTo(0, 0);
    const current = Reflect.get(window, "__glossaRuntimeSettings") as GlossaSettings;
    const changeSettings = Reflect.get(window, "__glossaChangeSettings") as (settings: GlossaSettings) => void;
    changeSettings({ ...current, modelVersion: "gpt-revised" });
  });

  await expect(page.locator('[data-glossa-token-label][data-glossa-visual="新版"]')).toHaveCount(2, { timeout: 2_000 });
});

test("content bundle reloads the selected word list and rescans the open page", async ({ page }) => {
  await page.setContent("<main><p>A curious archive appears here.</p></main>");
  await installChromeRuntime(page, {
    autoTranslateEnabled: true,
    knownWordList: "junior-high"
  });
  await page.evaluate(() => {
    chrome.runtime.getURL = (path: string) => `https://wordlists.test/${path}`;
    Reflect.set(window, "fetch", async (input: RequestInfo | URL) => {
      const text = String(input).includes("senior-high.txt") ? "archive" : "";
      return new Response(text, { status: 200 });
    });
    Reflect.set(window, "__glossaOnScan", (message: { payload: { scanId: string; sentences: Array<{ tokens: Array<{ id: string; surface: string }> }> } }, emit: (response: unknown) => void) => {
      const glossToken = Reflect.get(window, "glossToken") as (scanId: string, tokenId: string, status: string, item?: unknown) => unknown;
      const glossDone = Reflect.get(window, "glossDone") as (scanId: string) => unknown;
      const token = message.payload.sentences
        .flatMap((sentence) => sentence.tokens)
        .find((candidate) => candidate.surface.toLowerCase() === "archive");
      if (token) {
        emit(glossToken(message.payload.scanId, token.id, "ready", { tokenId: token.id, targetText: token.surface, display: "档案" }));
      }
      emit(glossDone(message.payload.scanId));
    });
  });
  await page.addScriptTag({ type: "module", path: resolve("dist/content.js") });
  await page.waitForFunction(() => document.querySelector("[data-glossa-token-label]")?.getAttribute("data-glossa-visual") === "档案");

  await page.evaluate(() => {
    const current = Reflect.get(window, "__glossaRuntimeSettings") as GlossaSettings;
    const changeSettings = Reflect.get(window, "__glossaChangeSettings") as (settings: GlossaSettings) => void;
    changeSettings({ ...current, knownWordList: "senior-high" });
  });

  await expect(page.locator("[data-glossa-token]")).toHaveCount(0);
  await expect(page.locator("p")).toHaveText("A curious archive appears here.");
});

test("content bundle keeps the latest word list when an earlier load finishes later", async ({ page }) => {
  await page.setContent("<main><p>A curious archive appears here.</p></main>");
  await installChromeRuntime(page, {
    autoTranslateEnabled: true,
    knownWordList: "junior-high"
  });
  await page.evaluate(() => {
    chrome.runtime.getURL = (path: string) => `https://wordlists.test/${path}`;
    const pending = new Map<string, (response: Response) => void>();
    Reflect.set(window, "__resolveWordList", (name: string, text: string) => {
      pending.get(name)?.(new Response(text, { status: 200 }));
      pending.delete(name);
    });
    Reflect.set(window, "fetch", async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("junior-high.txt")) {
        return new Response("", { status: 200 });
      }
      const name = url.includes("senior-high.txt") ? "senior-high" : "cet4";
      return await new Promise<Response>((resolve) => pending.set(name, resolve));
    });
    Reflect.set(window, "__glossaOnScan", (message: { payload: { scanId: string; sentences: Array<{ tokens: Array<{ id: string; surface: string }> }> } }, emit: (response: unknown) => void) => {
      const glossToken = Reflect.get(window, "glossToken") as (scanId: string, tokenId: string, status: string, item?: unknown) => unknown;
      const glossDone = Reflect.get(window, "glossDone") as (scanId: string) => unknown;
      const token = message.payload.sentences
        .flatMap((sentence) => sentence.tokens)
        .find((candidate) => candidate.surface.toLowerCase() === "archive");
      if (token) {
        emit(glossToken(message.payload.scanId, token.id, "ready", { tokenId: token.id, targetText: token.surface, display: "档案" }));
      }
      emit(glossDone(message.payload.scanId));
    });
  });
  await page.addScriptTag({ type: "module", path: resolve("dist/content.js") });
  await page.waitForFunction(() => document.querySelector("[data-glossa-token-label]")?.getAttribute("data-glossa-visual") === "档案");

  await page.evaluate(() => {
    const changeSettings = Reflect.get(window, "__glossaChangeSettings") as (settings: GlossaSettings) => void;
    const initial = Reflect.get(window, "__glossaRuntimeSettings") as GlossaSettings;
    changeSettings({ ...initial, knownWordList: "senior-high" });
    const senior = Reflect.get(window, "__glossaRuntimeSettings") as GlossaSettings;
    changeSettings({ ...senior, knownWordList: "cet4" });
    const resolveWordList = Reflect.get(window, "__resolveWordList") as (name: string, text: string) => void;
    resolveWordList("cet4", "archive");
  });

  await expect(page.locator("[data-glossa-token]")).toHaveCount(0);
  await page.evaluate(() => {
    const resolveWordList = Reflect.get(window, "__resolveWordList") as (name: string, text: string) => void;
    resolveWordList("senior-high", "");
  });
  await page.waitForTimeout(150);
  await expect(page.locator("[data-glossa-token]")).toHaveCount(0);
});

test("content bundle keeps plugin shortcut chords while exiting selection mode", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setContent("<main><p>Shortcut archive appears here.</p></main>");
  await installChromeRuntime(page, {
    shortcutKey: "Alt",
    translateShortcutKey: "Alt+G",
    autoTranslateEnabled: true,
    knownWordList: "junior-high"
  });
  await page.evaluate(() => {
    Reflect.set(window, "__glossaOnScan", (message: { payload: { scanId: string; sentences: Array<{ tokens: Array<{ id: string; surface: string }> }> } }, emit: (response: unknown) => void) => {
      const glossToken = Reflect.get(window, "glossToken") as (scanId: string, tokenId: string, status: string, item?: unknown) => unknown;
      const glossDone = Reflect.get(window, "glossDone") as (scanId: string) => unknown;
      const shortcutToken = message.payload.sentences
        .flatMap((sentence) => sentence.tokens)
        .find((token) => token.surface.toLowerCase() === "shortcut");
      if (shortcutToken) {
        emit(glossToken(message.payload.scanId, shortcutToken.id, "ready", { tokenId: shortcutToken.id, targetText: shortcutToken.surface, display: "??" }));
      }
      emit(glossDone(message.payload.scanId));
    });
  });
  await page.addScriptTag({ type: "module", path: resolve("dist/content.js") });
  await page.waitForFunction(() => document.querySelector("[data-glossa-token-label]")?.getAttribute("data-glossa-visual") === "??");
  expect(await page.locator("#glossa-overlay").evaluate((host) => {
    const veil = host.shadowRoot!.querySelector<HTMLElement>(".selection-veil")!;
    const note = host.shadowRoot!.querySelector<HTMLElement>(".selection-note")!;
    return {
      veil: getComputedStyle(veil).transitionDuration,
      note: getComputedStyle(note).transitionDuration
    };
  })).toEqual({ veil: "0s", note: "0s" });

  await page.keyboard.down("Alt");
  await expect(page.locator("#glossa-overlay")).toHaveAttribute("data-glossa-selecting", "true");
  await page.keyboard.press("KeyG");

  await expect(page.locator("#glossa-overlay")).not.toHaveAttribute("data-glossa-selecting", "true");
  await expect(page.locator("[data-glossa-token]")).toHaveCount(0);
  await page.keyboard.up("Alt");
});

test("content bundle drops pending shortcut glosses after translation is toggled off", async ({ page }) => {
  await page.setContent("<main><p>Pending archive appears here.</p></main>");
  await installChromeRuntime(page, {
    shortcutKey: "Alt",
    translateShortcutKey: "Ctrl+Shift+G",
    autoTranslateEnabled: false,
    knownWordList: "junior-high"
  });
  await page.evaluate(() => {
    Reflect.set(window, "__glossaOnScan", (message: { payload: { scanId: string; sentences: Array<{ tokens: Array<{ id: string; surface: string }> }> } }, emit: (response: unknown) => void) => {
      const glossToken = Reflect.get(window, "glossToken") as (scanId: string, tokenId: string, status: string, item?: unknown) => unknown;
      const pendingToken = message.payload.sentences
        .flatMap((sentence) => sentence.tokens)
        .find((token) => token.surface.toLowerCase() === "pending");
      if (!pendingToken) {
        return;
      }
      emit(glossToken(message.payload.scanId, pendingToken.id, "pending"));
      Reflect.set(window, "__glossaEmitLateReady", () => {
        emit(glossToken(message.payload.scanId, pendingToken.id, "ready", { tokenId: pendingToken.id, targetText: pendingToken.surface, display: "待定" }));
      });
    });
  });
  await page.addScriptTag({ type: "module", path: resolve("dist/content.js") });
  await page.waitForTimeout(300);

  await pressTranslationShortcut(page);
  await page.waitForFunction(() => document.querySelector("[data-glossa-token-label]")?.getAttribute("data-glossa-visual") === "...");
  await expect(page.locator("[data-glossa-token]")).toHaveAttribute("aria-label", "Pending：正在生成释义");
  await expect(page.locator("[data-glossa-token]")).toHaveAttribute("title", "Pending：正在生成释义");

  await pressTranslationShortcut(page);
  await expect(page.locator("[data-glossa-token]")).toHaveCount(0);
  await expect.poll(async () => page.evaluate(() => Reflect.get(window, "__glossaDisconnects"))).toBe(1);

  await page.evaluate(() => {
    (Reflect.get(window, "__glossaEmitLateReady") as () => void)();
  });
  await page.waitForTimeout(200);

  await expect(page.locator("[data-glossa-token]")).toHaveCount(0);
  await expect(page.locator("p")).toHaveText("Pending archive appears here.");
});

test("content bundle renders inline glosses and captures shortcut word selection", async ({ page }) => {
  const messages: unknown[] = [];
  await page.setContent(`
    <main>
      <p>Press the submit button to finish.</p>
      <button id="save">Save draft</button>
      <script>
        window.buttonClicks = 0;
        document.querySelector("#save").addEventListener("click", () => { window.buttonClicks += 1; });
      </script>
    </main>
  `);
  await installChromeRuntime(page, {
    shortcutKey: "Alt",
    autoTranslateEnabled: true,
    knownWordList: "junior-high",
    appearance: {
      textColor: "#ff5500",
      backgroundColor: "#113355",
      cardSuccessBackgroundColor: "#228833",
      cardErrorBackgroundColor: "#cc2222",
      backgroundOpacity: 0.65,
      fontFamily: "Georgia, Times New Roman, serif",
      fontSize: 18
    }
  });
  await page.evaluate(() => {
    Reflect.set(window, "__glossaOnScan", (message: { payload: { scanId: string; sentences: Array<{ tokens: Array<{ id: string; surface: string }> }> } }, emit: (response: unknown) => void) => {
      const glossToken = Reflect.get(window, "glossToken") as (scanId: string, tokenId: string, status: string, item?: unknown) => unknown;
      const glossDone = Reflect.get(window, "glossDone") as (scanId: string) => unknown;
      const submit = message.payload.sentences
        .flatMap((sentence) => sentence.tokens)
        .find((token) => token.surface.toLowerCase() === "submit");
      if (submit) {
        emit(glossToken(message.payload.scanId, submit.id, "ready", { tokenId: submit.id, targetText: submit.surface, display: "提交" }));
      }
      emit(glossDone(message.payload.scanId));
    });
  });
  await page.addScriptTag({ type: "module", path: resolve("dist/content.js") });

  await expect(page.locator("#glossa-overlay")).toHaveCount(1);
  await expect(page.locator("#glossa-overlay")).toHaveCSS("--glossa-text-color", "#ff5500");
  await expect(page.locator("#glossa-overlay")).toHaveCSS("--glossa-bg-alpha", "65%");
  await expect(page.locator("#glossa-overlay")).toHaveCSS("--glossa-font-size", "18px");
  await page.waitForFunction(() => {
    const sent = Reflect.get(window, "__glossaMessages") as Array<{ type: string }>;
    return sent.some((message) => message.type === "gloss.scan.chunk");
  });
  await expect(page.locator("main p")).toHaveText("Press the submit button to finish.");
  await page.keyboard.down("Alt");
  await expect(page.locator("#glossa-overlay")).toHaveAttribute("data-glossa-selecting", "true");
  const before = await page.locator("#save").boundingBox();
  await clickWord(page, "#save", "Save");
  await page.keyboard.up("Alt");
  await expect(page.locator("#glossa-overlay")).not.toHaveAttribute("data-glossa-selecting", "true");

  expect(await page.evaluate(() => Reflect.get(window, "buttonClicks"))).toBe(0);
  messages.push(...await page.evaluate(() => Reflect.get(window, "__glossaMessages") as unknown[]));
  expect(messages).toEqual(expect.arrayContaining([
    expect.objectContaining({ type: "gloss.scan.chunk" }),
    expect.objectContaining({ type: "word.clicked" })
  ]));
  await expect(page.locator("#glossa-overlay").getByRole("status")).toContainText(/Save.*已加入 Anki/);
  expect(await page.locator("#save").boundingBox()).toEqual(before);
  expect(await page.locator("#save").evaluate(button => button.innerHTML)).toBe("Save draft");
  await page.locator("#save").click();
  expect(await page.evaluate(() => Reflect.get(window, "buttonClicks"))).toBe(1);
});

test("content bundle ignores shortcut clicks in blank space resolved to a word end boundary", async ({ page }) => {
  await page.setContent(`
    <main>
      <p id="target" style="font: 32px Arial, sans-serif; margin: 48px;">Save  draft</p>
    </main>
  `);
  await installChromeRuntime(page, {
    shortcutKey: "Alt",
    autoTranslateEnabled: false,
    knownWordList: "junior-high"
  });
  await page.addScriptTag({ type: "module", path: resolve("dist/content.js") });
  await page.waitForTimeout(300);

  const point = await page.locator("#target").evaluate((element) => {
    const text = element.firstChild;
    if (!text) {
      throw new Error("expected target text");
    }
    const range = document.createRange();
    range.setStart(text, 0);
    range.setEnd(text, 4);
    const rect = range.getBoundingClientRect();
    range.detach();
    return {
      x: rect.right + 1,
      y: rect.top + rect.height / 2
    };
  });
  await expect.poll(async () => page.evaluate(({ x, y }) => {
    return document.caretPositionFromPoint?.(x, y)?.offset ?? document.caretRangeFromPoint?.(x, y)?.startOffset;
  }, point)).toBe(4);

  await page.keyboard.down("Alt");
  await page.mouse.click(point.x, point.y);
  await page.keyboard.up("Alt");
  await page.waitForTimeout(100);

  expect((await sentMessageTypes(page)).filter((type) => type === "word.clicked")).toHaveLength(0);
});

test("content bundle captures shortcut clicks on a word-end glyph boundary", async ({ page }) => {
  await page.setContent(`
    <main>
      <p id="target" style="font: 32px Arial, sans-serif; margin: 48px;">Save  draft</p>
    </main>
  `);
  await installChromeRuntime(page, {
    shortcutKey: "Alt",
    autoTranslateEnabled: false,
    knownWordList: "junior-high"
  });
  await page.addScriptTag({ type: "module", path: resolve("dist/content.js") });
  await page.waitForTimeout(300);

  const point = await page.locator("#target").evaluate((element) => {
    const text = element.firstChild;
    if (!text) {
      throw new Error("expected target text");
    }
    const range = document.createRange();
    range.setStart(text, 0);
    range.setEnd(text, 4);
    const rect = range.getBoundingClientRect();
    range.detach();
    return {
      x: rect.right - 0.5,
      y: rect.top + rect.height / 2
    };
  });
  await expect.poll(async () => page.evaluate(({ x, y }) => {
    return document.caretPositionFromPoint?.(x, y)?.offset ?? document.caretRangeFromPoint?.(x, y)?.startOffset;
  }, point)).toBe(4);

  await page.keyboard.down("Alt");
  await page.mouse.click(point.x, point.y);
  await page.keyboard.up("Alt");

  await expect.poll(async () => (await sentMessageTypes(page)).filter((type) => type === "word.clicked").length).toBe(1);
});

test("content bundle marks an existing gloss after confirmed card creation", async ({ page }) => {
  await page.setContent("<main><p id=\"target\">Press the submit button.</p></main>");
  await installChromeRuntime(page, {
    shortcutKey: "Alt",
    autoTranslateEnabled: true,
    knownWordList: "junior-high",
    appearance: {
      textColor: "#ffffff",
      backgroundColor: "#113355",
      cardSuccessBackgroundColor: "#228833",
      cardErrorBackgroundColor: "#cc2222",
      backgroundOpacity: 0.65,
      fontFamily: "Arial, sans-serif",
      fontSize: 16
    }
  });
  await page.evaluate(() => {
    Reflect.set(window, "__glossaOnScan", (message: { payload: { scanId: string; sentences: Array<{ tokens: Array<{ id: string; surface: string }> }> } }, emit: (response: unknown) => void) => {
      const glossToken = Reflect.get(window, "glossToken") as (scanId: string, tokenId: string, status: string, item?: unknown) => unknown;
      const glossDone = Reflect.get(window, "glossDone") as (scanId: string) => unknown;
      const submit = message.payload.sentences.flatMap((sentence) => sentence.tokens).find((token) => token.surface.toLowerCase() === "submit");
      if (submit) {
        emit(glossToken(message.payload.scanId, submit.id, "ready", { tokenId: submit.id, targetText: submit.surface, display: "提交" }));
      }
      emit(glossDone(message.payload.scanId));
    });
  });
  await page.addScriptTag({ type: "module", path: resolve("dist/content.js") });
  await page.waitForFunction(() => document.querySelector("[data-glossa-token-label]")?.getAttribute("data-glossa-visual") === "提交");

  await page.keyboard.down("Alt");
  await page.locator("[data-glossa-token]").click();
  await page.keyboard.up("Alt");

  await page.waitForFunction(() => {
    const node = document.querySelector<HTMLElement>("[data-glossa-token]");
    return node?.dataset.glossaFeedback === "card-success"
      && node.querySelector("[data-glossa-token-label]")?.getAttribute("data-glossa-visual") === "✓ 提交";
  });
});

test("content bundle preserves pending card feedback through a generation rescan", async ({ page }) => {
  await page.setContent("<main><p>Press the submit button.</p></main>");
  await installChromeRuntime(page, { shortcutKey: "Alt", autoTranslateEnabled: true, knownWordList: "junior-high", modelVersion: "gpt-original" });
  await page.evaluate(() => {
    Reflect.set(window, "__glossaOnScan", (message: { payload: { scanId: string; sentences: Array<{ tokens: Array<{ id: string; surface: string }> }> } }, emit: (response: unknown) => void) => {
      const glossToken = Reflect.get(window, "glossToken") as (scanId: string, tokenId: string, status: string, item?: unknown) => unknown;
      const glossDone = Reflect.get(window, "glossDone") as (scanId: string) => unknown;
      const settings = Reflect.get(window, "__glossaRuntimeSettings") as GlossaSettings;
      const token = message.payload.sentences.flatMap((sentence) => sentence.tokens)
        .find((candidate) => candidate.surface.toLowerCase() === "submit");
      if (token) {
        emit(glossToken(message.payload.scanId, token.id, "ready", {
          tokenId: token.id,
          targetText: token.surface,
          display: settings.modelVersion === "gpt-revised" ? "新版" : "旧版"
        }));
      }
      emit(glossDone(message.payload.scanId));
    });
    Reflect.set(window, "__glossaOnSendMessage", (message: { type: string; requestId: string; source: "content-script" }) => {
      if (message.type !== "word.clicked") {
        return undefined;
      }
      return new Promise((resolve) => {
        Reflect.set(window, "__resolvePendingCard", () => resolve({
          type: "word.clicked.ok",
          version: 1,
          requestId: message.requestId,
          source: "service-worker",
          target: message.source,
          createdAt: Date.now(),
          payload: { noteId: 42 }
        }));
      });
    });
  });
  await page.addScriptTag({ type: "module", path: resolve("dist/content.js") });
  await expect(page.locator('[data-glossa-token-label][data-glossa-visual="旧版"]')).toHaveCount(1);

  await page.keyboard.down("Alt");
  await page.locator("[data-glossa-token]").click();
  await page.keyboard.up("Alt");
  await expect(page.locator("[data-glossa-token]")).toHaveAttribute("data-glossa-feedback", "card-pending");
  await page.evaluate(() => {
    const current = Reflect.get(window, "__glossaRuntimeSettings") as GlossaSettings;
    const changeSettings = Reflect.get(window, "__glossaChangeSettings") as (settings: GlossaSettings) => void;
    changeSettings({ ...current, modelVersion: "gpt-revised" });
  });
  await expect(page.locator("[data-glossa-token]")).toHaveAttribute("data-glossa-feedback", "card-pending", { timeout: 2_000 });
  await expect(page.locator("[data-glossa-token]")).toHaveAttribute("data-glossa-status", "ready");

  await page.evaluate(() => (Reflect.get(window, "__resolvePendingCard") as () => void)());
  await expect(page.locator("[data-glossa-token]")).toHaveAttribute("data-glossa-feedback", "card-success");
  await expect(page.locator("[data-glossa-token-label]")).toHaveAttribute("data-glossa-visual", "✓ 新版");
});

test("content bundle marks card failures with the shared badge renderer", async ({ page }) => {
  await page.setContent("<main><p id=\"target\">Create archive card.</p></main>");
  await installChromeRuntime(page, {
    shortcutKey: "Alt",
    autoTranslateEnabled: false,
    knownWordList: "junior-high",
    appearance: {
      textColor: "#ffffff",
      backgroundColor: "#113355",
      cardSuccessBackgroundColor: "#228833",
      cardErrorBackgroundColor: "#cc2222",
      backgroundOpacity: 0.65,
      fontFamily: "Arial, sans-serif",
      fontSize: 16
    }
  });
  await page.evaluate(() => {
    let attempts = 0;
    Reflect.set(window, "__glossaOnSendMessage", (message: { type: string; requestId: string; source: "content-script" }, callback?: (response: unknown) => void) => {
      if (message.type !== "word.clicked") {
        return undefined;
      }
      attempts += 1;
      const response = attempts === 1 ? {
        type: "error",
        version: 1,
        requestId: message.requestId,
        source: "service-worker",
        target: message.source,
        createdAt: Date.now(),
        payload: { reason: "network", message: "AnkiConnect failed", service: "anki" }
      } : attempts === 2 ? {
        type: "error",
        version: 1,
        requestId: message.requestId,
        source: "service-worker",
        target: message.source,
        createdAt: Date.now(),
        payload: { reason: "outcome-unknown", message: "Anki response was lost", service: "anki" }
      } : {
        type: "word.clicked.ok",
        version: 1,
        requestId: message.requestId,
        source: "service-worker",
        target: message.source,
        createdAt: Date.now(),
        payload: { noteId: 11 }
      };
      callback?.(response);
      return Promise.resolve(response);
    });
  });
  await page.addScriptTag({ type: "module", path: resolve("dist/content.js") });

  await page.keyboard.down("Alt");
  await clickWord(page, "#target", "archive");
  await page.keyboard.up("Alt");

  await page.waitForFunction(() => {
    const node = document.querySelector<HTMLElement>("[data-glossa-token]");
    return node?.dataset.glossaFeedback === "card-error"
      && node.querySelector("[data-glossa-token-label]")?.getAttribute("data-glossa-visual") === "×"
      && node.title === "无法连接 Anki，请确认 Anki 已打开且已安装 AnkiConnect。";
  });
  expect(await page.evaluate(() => {
    const label = document.querySelector<HTMLElement>("[data-glossa-token-label]")!;
    const rect = label.getBoundingClientRect();
    const before = getComputedStyle(label, "::before");
    const after = getComputedStyle(label, "::after");
    return {
      square: Math.abs(rect.width - rect.height) < 1,
      hasDrawnCross: before.content === "\"\"" && after.content === "\"\"",
      beforeVisible: before.backgroundColor !== "rgba(0, 0, 0, 0)",
      afterVisible: after.backgroundColor !== "rgba(0, 0, 0, 0)"
    };
  })).toEqual({
    square: true,
    hasDrawnCross: true,
    beforeVisible: true,
    afterVisible: true
  });

  await page.keyboard.down("Alt");
  await page.locator("[data-glossa-token]").click();
  await page.keyboard.up("Alt");

  await page.waitForFunction(() => {
    const node = document.querySelector<HTMLElement>("[data-glossa-token]");
    return node?.dataset.glossaFeedback === "card-unknown"
      && node.querySelector("[data-glossa-token-label]")?.getAttribute("data-glossa-visual") === "?"
      && node.title === "无法确认卡片是否已加入，请先到 Anki 中查看，再决定是否重试。";
  });

  await page.keyboard.down("Alt");
  await page.locator("[data-glossa-token]").click();
  await page.keyboard.up("Alt");

  await page.waitForFunction(() => {
    const node = document.querySelector<HTMLElement>("[data-glossa-token]");
    return node?.dataset.glossaFeedback === "card-success"
      && node.dataset.glossaDisplayKind === "feedback"
      && node.querySelector("[data-glossa-token-label]")?.getAttribute("data-glossa-visual") === "✓";
  });
});

test("content bundle exposes user-readable gloss failure text", async ({ page }) => {
  await page.setContent("<main><p>Unusual archive appears here.</p></main>");
  await installChromeRuntime(page, {
    shortcutKey: "Alt",
    autoTranslateEnabled: true,
    knownWordList: "junior-high"
  });
  await page.evaluate(() => {
    Reflect.set(window, "__glossaOnScan", (message: { payload: { scanId: string; sentences: Array<{ tokens: Array<{ id: string; surface: string }> }> } }, emit: (response: unknown) => void) => {
      const glossToken = Reflect.get(window, "glossToken") as (scanId: string, tokenId: string, status: string, item?: unknown, error?: unknown) => unknown;
      const glossDone = Reflect.get(window, "glossDone") as (scanId: string) => unknown;
      const unusual = message.payload.sentences
        .flatMap((sentence) => sentence.tokens)
        .find((token) => token.surface.toLowerCase() === "unusual");
      if (unusual) {
        emit(glossToken(message.payload.scanId, unusual.id, "error", undefined, {
          reason: "invalid-response",
          message: "bad json",
          service: "ai"
        }));
      }
      emit(glossDone(message.payload.scanId));
    });
  });
  await page.addScriptTag({ type: "module", path: resolve("dist/content.js") });

  await page.waitForFunction(() => {
    const node = document.querySelector<HTMLElement>("[data-glossa-token]");
    return node?.dataset.glossaStatus === "error"
      && node.title === "无法读取 AI 返回的内容，请检查接口和模型设置。"
      && node.getAttribute("aria-label") === "无法读取 AI 返回的内容，请检查接口和模型设置。";
  });
});

test("content bundle shows card loading feedback before creation finishes", async ({ page }) => {
  await page.setContent("<main><p id=\"target\">Create archive card.</p></main>");
  await installChromeRuntime(page, {
    shortcutKey: "Alt",
    autoTranslateEnabled: false,
    knownWordList: "junior-high"
  });
  await page.evaluate(() => {
    Reflect.set(window, "__cardClickCount", 0);
    Reflect.set(window, "__glossaOnSendMessage", (message: { type: string; requestId: string; source: "content-script" }, callback?: (response: unknown) => void) => {
      if (message.type !== "word.clicked") {
        return undefined;
      }
      Reflect.set(window, "__cardClickCount", Number(Reflect.get(window, "__cardClickCount")) + 1);
      return new Promise((resolve) => {
        Reflect.set(window, "__resolveCardClick", () => {
          const response = {
            type: "word.clicked.ok",
            version: 1,
            requestId: message.requestId,
            source: "service-worker",
            target: message.source,
            createdAt: Date.now(),
            payload: { noteId: 12 }
          };
          callback?.(response);
          resolve(response);
        });
      });
    });
  });
  await page.addScriptTag({ type: "module", path: resolve("dist/content.js") });

  await page.keyboard.down("Alt");
  await clickWord(page, "#target", "archive");
  await page.keyboard.up("Alt");

  await page.waitForFunction(() => {
    const node = document.querySelector<HTMLElement>("[data-glossa-token]");
    return node?.dataset.glossaFeedback === "card-pending"
      && node.dataset.glossaDisplayKind === "feedback"
      && node.querySelector("[data-glossa-token-label]")?.getAttribute("data-glossa-visual") === "...";
  });
  await expect(page.locator("[data-glossa-token]")).toHaveAttribute("aria-label", "archive：正在加入 Anki");

  await page.keyboard.down("Alt");
  await page.locator("[data-glossa-token]").click();
  await page.keyboard.up("Alt");
  expect(await page.evaluate(() => Reflect.get(window, "__cardClickCount"))).toBe(1);

  await page.evaluate(() => {
    const resolveCardClick = Reflect.get(window, "__resolveCardClick") as () => void;
    resolveCardClick();
  });

  await page.waitForFunction(() => {
    const node = document.querySelector<HTMLElement>("[data-glossa-token]");
    return node?.dataset.glossaFeedback === "card-success"
      && node.querySelector("[data-glossa-token-label]")?.getAttribute("data-glossa-visual") === "✓";
  });
  await expect(page.locator("[data-glossa-token]")).toHaveAttribute("aria-label", "archive：已加入 Anki");
});

test("content bundle asks before creating another card for a carded word", async ({ page }, testInfo) => {
  await page.setContent(`<style>
    button, [role=dialog] { display: none !important; pointer-events: none !important; }
    span { width: 1px !important; overflow: hidden !important; }
    body { background: #171814; color: #fff; }
  </style><main><p id="target" tabindex="0">Create archive card.</p></main>`);
  await installChromeRuntime(page, {
    shortcutKey: "Alt",
    autoTranslateEnabled: false,
    knownWordList: "junior-high"
  });
  await page.evaluate(() => {
    const messages: unknown[] = [];
    Reflect.set(window, "__duplicateMessages", messages);
    Reflect.set(window, "__glossaOnSendMessage", (message: { type: string; requestId: string; source: "content-script"; payload?: { allowDuplicateCard?: boolean } }, callback?: (response: unknown) => void) => {
      if (message.type !== "word.clicked") {
        return undefined;
      }
      messages.push(message);
      const response = message.payload?.allowDuplicateCard === true ? {
        type: "word.clicked.ok",
        version: 1,
        requestId: message.requestId,
        source: "service-worker",
        target: message.source,
        createdAt: Date.now(),
        payload: { noteId: 12 }
      } : {
        type: "word.card.duplicate",
        version: 1,
        requestId: message.requestId,
        source: "service-worker",
        target: message.source,
        createdAt: Date.now(),
        payload: { lang: "en", lemma: "archive", surface: "archive", promptMs: 5_000 }
      };
      callback?.(response);
      return Promise.resolve(response);
    });
  });
  await page.addScriptTag({ type: "module", path: resolve("dist/content.js") });

  await page.locator("#target").focus();
  await page.keyboard.down("Alt");
  await clickWord(page, "#target", "archive");
  await page.keyboard.up("Alt");

  await expect(page.locator("[data-glossa-duplicate-card-prompt]")).toBeVisible();
  await expect(page.locator("[data-glossa-duplicate-card-prompt]")).not.toHaveAttribute("aria-modal", "true");
  await expect(page.getByRole("button", { name: "再加一张" })).toBeFocused();
  await expect(page.getByRole("dialog", { name: "再次加入 Anki" })).toHaveCSS("color-scheme", "dark");
  await page.keyboard.press("Tab");
  await expect(page.getByRole("button", { name: "取消加入 Anki" })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(page.getByRole("button", { name: "再加一张" })).not.toBeFocused();
  await page.getByRole("button", { name: "取消加入 Anki" }).focus();
  await page.keyboard.press("Escape");
  await expect(page.locator("[data-glossa-duplicate-card-prompt]")).toHaveCount(0);
  await expect(page.locator("#target")).toBeFocused();
  expect(await page.evaluate(() => {
    const messages = Reflect.get(window, "__duplicateMessages") as Array<{ payload?: { allowDuplicateCard?: boolean } }>;
    return messages.map((message) => message.payload?.allowDuplicateCard === true);
  })).toEqual([false]);

  await page.setViewportSize({ width: 320, height: 720 });
  await page.keyboard.down("Alt");
  await clickWord(page, "#target", "archive");
  await expect(page.locator("[data-glossa-duplicate-card-prompt]")).toBeVisible();
  const narrowPromptLayout = await page.locator("[data-glossa-duplicate-card-prompt]").evaluate((prompt) => {
    const text = prompt.querySelector("span")!.getBoundingClientRect();
    const confirm = prompt.querySelector("button")!.getBoundingClientRect();
    const cancel = prompt.querySelectorAll("button")[1]!.getBoundingClientRect();
    return {
      columns: getComputedStyle(prompt).gridTemplateColumns.split(" ").length,
      textWidth: text.width,
      textBottom: text.bottom,
      confirmTop: confirm.top,
      cancelTop: cancel.top
    };
  });
  expect(narrowPromptLayout.columns).toBe(2);
  expect(narrowPromptLayout.textWidth).toBeGreaterThan(200);
  expect(narrowPromptLayout.confirmTop).toBeGreaterThanOrEqual(narrowPromptLayout.textBottom);
  expect(Math.abs(narrowPromptLayout.confirmTop - narrowPromptLayout.cancelTop)).toBeLessThan(1);
  await page.keyboard.up('Alt');
  await page.keyboard.down('Alt');
  await expect(page.locator('html')).toHaveAttribute('data-glossa-selecting', 'true');
  const promptRect = await page.locator('[data-glossa-duplicate-card-prompt]').boundingBox();
  const noteRect = await page.locator('#glossa-overlay .selection-note').boundingBox();
  const selectedWord = await page.locator('[data-glossa-surface="archive"]').boundingBox();
  expect(selectedWord!.y + selectedWord!.height).toBeLessThan(promptRect!.y);
  expect(promptRect && noteRect && promptRect.width > 0 && noteRect.width > 0 && promptRect.height > 0 && noteRect.height > 0 && promptRect.y + promptRect.height < noteRect.y).toBe(true);
  await expect(page.locator('#glossa-overlay .selection-note')).toHaveCSS('opacity', '1');
  await page.screenshot({ path: testInfo.outputPath('reading-duplicate-selection-320.png') });
  await page.getByRole("button", { name: "再加一张" }).click();
  await page.keyboard.up("Alt");

  await page.waitForFunction(() => {
    const node = document.querySelector<HTMLElement>("[data-glossa-token]");
    return node?.dataset.glossaFeedback === "card-success";
  });
  expect(await page.evaluate(() => {
    const messages = Reflect.get(window, "__duplicateMessages") as Array<{ payload?: { allowDuplicateCard?: boolean } }>;
    return messages.map((message) => message.payload?.allowDuplicateCard === true);
  })).toEqual([false, false, true]);
});

test("content bundle cancels duplicate card prompts after their timeout", async ({ page }) => {
  await page.setContent("<main><p id=\"target\">Create archive card.</p><button id=outside>网页操作</button></main>");
  await installChromeRuntime(page, {
    shortcutKey: "Alt",
    autoTranslateEnabled: false,
    knownWordList: "junior-high"
  });
  await page.evaluate(() => {
    const messages: unknown[] = [];
    Reflect.set(window, "__duplicateMessages", messages);
    Reflect.set(window, "__glossaOnSendMessage", (message: { type: string; requestId: string; source: "content-script" }, callback?: (response: unknown) => void) => {
      if (message.type !== "word.clicked") {
        return undefined;
      }
      messages.push(message);
      const response = {
        type: "word.card.duplicate",
        version: 1,
        requestId: message.requestId,
        source: "service-worker",
        target: message.source,
        createdAt: Date.now(),
        payload: { lang: "en", lemma: "archive", surface: "archive", promptMs: 300 }
      };
      callback?.(response);
      return Promise.resolve(response);
    });
  });
  await page.addScriptTag({ type: "module", path: resolve("dist/content.js") });

  await page.keyboard.down("Alt");
  await clickWord(page, "#target", "archive");
  await page.keyboard.up("Alt");

  await expect(page.locator("[data-glossa-duplicate-card-prompt]")).toBeVisible();
  await expect(page.locator("[data-glossa-duplicate-card-prompt]")).not.toHaveAttribute("aria-modal", "true");
  await page.locator("#outside").click();
  await expect(page.locator("#outside")).toBeFocused();
  await expect(page.locator("[data-glossa-duplicate-card-prompt]")).toHaveCount(0, { timeout: 2_000 });
  await expect(page.locator("#outside")).toBeFocused();
  expect(await page.evaluate(() => (Reflect.get(window, "__duplicateMessages") as unknown[]).length)).toBe(1);
});

test("content bundle cancels the active duplicate prompt when a new one opens", async ({ page }) => {
  await page.setContent("<main><p><span id=\"first\">archive</span> <span id=\"second\">submit</span></p></main>");
  await installChromeRuntime(page, {
    shortcutKey: "Alt",
    autoTranslateEnabled: false,
    knownWordList: "junior-high"
  });
  await page.evaluate(() => {
    const messages: unknown[] = [];
    Reflect.set(window, "__duplicateMessages", messages);
    Reflect.set(window, "__glossaOnSendMessage", (message: { type: string; requestId: string; source: "content-script"; payload?: { token?: { surface?: string } } }, callback?: (response: unknown) => void) => {
      if (message.type !== "word.clicked") {
        return undefined;
      }
      messages.push(message);
      const surface = message.payload?.token?.surface ?? "word";
      const response = {
        type: "word.card.duplicate",
        version: 1,
        requestId: message.requestId,
        source: "service-worker",
        target: message.source,
        createdAt: Date.now(),
        payload: { lang: "en", lemma: surface.toLocaleLowerCase("en-US"), surface, promptMs: 5_000 }
      };
      callback?.(response);
      return Promise.resolve(response);
    });
  });
  await page.addScriptTag({ type: "module", path: resolve("dist/content.js") });

  await page.keyboard.down("Alt");
  await clickWord(page, "#first", "archive");
  await page.keyboard.up("Alt");
  await expect(page.locator("[data-glossa-duplicate-card-prompt]")).toBeVisible();

  await page.keyboard.down("Alt");
  await clickWord(page, "#second", "submit");
  await page.keyboard.up("Alt");

  await expect(page.locator("[data-glossa-duplicate-card-prompt]")).toContainText("submit");
  await page.locator("#second").evaluate(row => { row.textContent = "different"; });
  await expect(page.locator("[data-glossa-duplicate-card-prompt]")).toHaveCount(0, { timeout: 1000 });
  expect(await page.evaluate(() => document.querySelectorAll("[data-glossa-feedback=\"card-pending\"]").length)).toBe(0);
  expect(await page.evaluate(() => (Reflect.get(window, "__duplicateMessages") as unknown[]).length)).toBe(2);
});

test("content bundle cancels duplicate prompts when translation is disabled", async ({ page }) => {
  await page.setContent("<main><p id=\"target\">Create archive card.</p></main>");
  await installChromeRuntime(page, {
    shortcutKey: "Alt",
    translateShortcutKey: "Alt+G",
    autoTranslateEnabled: true,
    knownWordList: "junior-high"
  });
  await page.evaluate(() => {
    const messages: unknown[] = [];
    Reflect.set(window, "__duplicateMessages", messages);
    Reflect.set(window, "__glossaOnSendMessage", (message: { type: string; requestId: string; source: "content-script" }, callback?: (response: unknown) => void) => {
      if (message.type !== "word.clicked") {
        return undefined;
      }
      messages.push(message);
      const response = {
        type: "word.card.duplicate",
        version: 1,
        requestId: message.requestId,
        source: "service-worker",
        target: message.source,
        createdAt: Date.now(),
        payload: { lang: "en", lemma: "archive", surface: "archive", promptMs: 5_000 }
      };
      callback?.(response);
      return Promise.resolve(response);
    });
  });
  await page.addScriptTag({ type: "module", path: resolve("dist/content.js") });

  // Selection listeners attach after the asynchronous boot scan, not after script loading.
  await expect.poll(() => sentMessageTypes(page)).toContain("gloss.scan.end");
  await page.keyboard.down("Alt");
  await expect(page.locator("html")).toHaveAttribute("data-glossa-selecting", "true");
  await clickWord(page, "#target", "archive");
  await page.keyboard.up("Alt");
  await expect(page.locator("[data-glossa-duplicate-card-prompt]")).toBeVisible();

  await page.keyboard.press("Alt+G");

  await expect(page.locator("[data-glossa-duplicate-card-prompt]")).toHaveCount(0);
  expect(await page.evaluate(() => document.querySelectorAll("[data-glossa-feedback=\"card-pending\"]").length)).toBe(0);
  expect(await page.evaluate(() => (Reflect.get(window, "__duplicateMessages") as unknown[]).length)).toBe(1);
});

test("content bundle keeps waiting for slow card creation Anki errors", async ({ page }) => {
  await page.setContent("<main><p id=\"target\">Create archive card.</p></main>");
  await installChromeRuntime(page, {
    shortcutKey: "Alt",
    autoTranslateEnabled: false,
    knownWordList: "junior-high"
  });
  await page.evaluate(() => {
    Reflect.set(window, "__glossaOnSendMessage", (message: { type: string; requestId: string; source: "content-script" }, callback?: (response: unknown) => void) => {
      if (message.type !== "word.clicked") {
        return undefined;
      }
      return new Promise((resolve) => {
        setTimeout(() => {
          const response = {
            type: "error",
            version: 1,
            requestId: message.requestId,
            source: "service-worker",
            target: message.source,
            createdAt: Date.now(),
            payload: { reason: "service-error", code: "anki-model-not-found", message: "model was not found: Basic", service: "anki" }
          };
          callback?.(response);
          resolve(response);
        }, 5_200);
      });
    });
  });
  await page.addScriptTag({ type: "module", path: resolve("dist/content.js") });

  await page.keyboard.down("Alt");
  await clickWord(page, "#target", "archive");
  await page.keyboard.up("Alt");

  await page.waitForFunction(() => {
    const node = document.querySelector<HTMLElement>("[data-glossa-token]");
    return node?.dataset.glossaFeedback === "card-pending";
  });

  await page.waitForFunction(() => {
    const node = document.querySelector<HTMLElement>("[data-glossa-token]");
    return node?.dataset.glossaFeedback === "card-error"
      && node.querySelector("[data-glossa-token-label]")?.getAttribute("data-glossa-visual") === "×"
      && node.title === "找不到所选 Anki 卡片模板，请在设置中刷新并重新选择。";
  }, undefined, { timeout: 10_000 });
});

test("content bundle scans text added after boot", async ({ page }) => {
  await page.setContent("<main id=\"app\"></main>");
  await installChromeRuntime(page, { shortcutKey: "Alt", autoTranslateEnabled: true, knownWordList: "junior-high" });
  await page.evaluate(() => {
    Reflect.set(window, "__glossaOnScan", (message: { payload: { scanId: string; sentences: Array<{ tokens: Array<{ id: string; surface: string }> }> } }, emit: (response: unknown) => void) => {
      const glossToken = Reflect.get(window, "glossToken") as (scanId: string, tokenId: string, status: string, item?: unknown) => unknown;
      const glossDone = Reflect.get(window, "glossDone") as (scanId: string) => unknown;
      const dynamicToken = message.payload.sentences
        .flatMap((sentence) => sentence.tokens)
        .find((token) => token.surface.toLowerCase() === "dynamic");
      if (dynamicToken) {
        emit(glossToken(message.payload.scanId, dynamicToken.id, "ready", { tokenId: dynamicToken.id, targetText: dynamicToken.surface, display: "动态" }));
      }
      emit(glossDone(message.payload.scanId));
    });
  });
  await page.addScriptTag({ type: "module", path: resolve("dist/content.js") });
  await page.locator("#app").evaluate((element) => {
    element.textContent = "A dynamic paragraph appears after boot.";
  });

  await page.waitForFunction(() => {
    const host = document.querySelector("#glossa-overlay");
    return document.querySelector("[data-glossa-token-label]")?.getAttribute("data-glossa-visual") === "动态" && host !== null;
  });
});

test("content bundle scans only currently viewport-visible text and keeps rendered glosses outside the viewport", async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 480 });
  await page.setContent(`
    <main>
      <p id="visible">Quizzical archive appears here.</p>
      <div style="height: 1200px"></div>
      <p id="offscreen">Obscure quarry appears below.</p>
    </main>
  `);
  await installChromeRuntime(page, { shortcutKey: "Alt", autoTranslateEnabled: true, knownWordList: "junior-high" });
  await page.evaluate(() => {
    Reflect.set(window, "__glossaSeenSurfaces", []);
    Reflect.set(window, "__glossaOnScan", (message: { payload: { scanId: string; sentences: Array<{ tokens: Array<{ id: string; surface: string }> }> } }, emit: (response: unknown) => void) => {
      const glossToken = Reflect.get(window, "glossToken") as (scanId: string, tokenId: string, status: string, item?: unknown) => unknown;
      const glossDone = Reflect.get(window, "glossDone") as (scanId: string) => unknown;
      const tokens = message.payload.sentences.flatMap((sentence) => sentence.tokens);
      const seen = Reflect.get(window, "__glossaSeenSurfaces") as string[];
      seen.push(...tokens.map((token) => token.surface));
      const quizzical = tokens.find((token) => token.surface.toLowerCase() === "quizzical");
      const obscure = tokens.find((token) => token.surface.toLowerCase() === "obscure");
      if (quizzical) {
        emit(glossToken(message.payload.scanId, quizzical.id, "ready", { tokenId: quizzical.id, targetText: quizzical.surface, display: "奇特" }));
      }
      if (obscure) {
        emit(glossToken(message.payload.scanId, obscure.id, "ready", { tokenId: obscure.id, targetText: obscure.surface, display: "晦涩" }));
      }
      emit(glossDone(message.payload.scanId));
    });
  });
  await page.addScriptTag({ type: "module", path: resolve("dist/content.js") });

  await page.waitForFunction(() => document.querySelector("[data-glossa-token-label]")?.getAttribute("data-glossa-visual") === "奇特");
  expect(await page.evaluate(() => Reflect.get(window, "__glossaSeenSurfaces") as string[])).not.toContain("Obscure");

  await page.locator("#offscreen").scrollIntoViewIfNeeded();
  await page.waitForFunction(() => document.querySelectorAll("[data-glossa-token-label]").length >= 2);

  const labels = await page.locator("[data-glossa-token-label]").evaluateAll((nodes) => {
    return nodes.map((node) => (node as HTMLElement).dataset.glossaVisual ?? "");
  });
  expect(labels).toEqual(expect.arrayContaining(["奇特", "晦涩"]));
});

test("content bundle rescans newly visible text inside overflow scrollers", async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 480 });
  await page.setContent(`
    <main>
      <section id="scroller" style="height: 160px; overflow: auto;">
        <p id="visible">Quizzical archive appears here.</p>
        <div style="height: 240px"></div>
        <p id="inner">Obscure quarry appears inside.</p>
      </section>
    </main>
  `);
  await installChromeRuntime(page, { shortcutKey: "Alt", autoTranslateEnabled: true, knownWordList: "junior-high" });
  await page.evaluate(() => {
    Reflect.set(window, "__glossaSeenSurfaces", []);
    Reflect.set(window, "__glossaOnScan", (message: { payload: { scanId: string; sentences: Array<{ tokens: Array<{ id: string; surface: string }> }> } }, emit: (response: unknown) => void) => {
      const glossToken = Reflect.get(window, "glossToken") as (scanId: string, tokenId: string, status: string, item?: unknown) => unknown;
      const glossDone = Reflect.get(window, "glossDone") as (scanId: string) => unknown;
      const tokens = message.payload.sentences.flatMap((sentence) => sentence.tokens);
      const seen = Reflect.get(window, "__glossaSeenSurfaces") as string[];
      seen.push(...tokens.map((token) => token.surface));
      const quizzical = tokens.find((token) => token.surface.toLowerCase() === "quizzical");
      const obscure = tokens.find((token) => token.surface.toLowerCase() === "obscure");
      if (quizzical) {
        emit(glossToken(message.payload.scanId, quizzical.id, "ready", { tokenId: quizzical.id, targetText: quizzical.surface, display: "奇特" }));
      }
      if (obscure) {
        emit(glossToken(message.payload.scanId, obscure.id, "ready", { tokenId: obscure.id, targetText: obscure.surface, display: "晦涩" }));
      }
      emit(glossDone(message.payload.scanId));
    });
  });
  await page.addScriptTag({ type: "module", path: resolve("dist/content.js") });

  await page.waitForFunction(() => document.querySelector("[data-glossa-token-label]")?.getAttribute("data-glossa-visual") === "奇特");
  expect(await page.evaluate(() => Reflect.get(window, "__glossaSeenSurfaces") as string[])).not.toContain("Obscure");

  await page.locator("#scroller").evaluate((element) => {
    element.scrollTop = element.scrollHeight;
    element.dispatchEvent(new Event("scroll"));
  });
  await page.waitForFunction(() => {
    return Array.from(document.querySelectorAll("[data-glossa-token-label]"))
      .some((label) => label.getAttribute("data-glossa-visual") === "晦涩");
  });

  expect(await page.evaluate(() => Reflect.get(window, "__glossaSeenSurfaces") as string[])).toContain("Obscure");
});

test("content bundle rescans newly visible text inside shadow-root overflow scrollers", async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 480 });
  await page.setContent("<main><article id=\"host\"></article></main>");
  await page.locator("#host").evaluate((host) => {
    const shadow = host.attachShadow({ mode: "open" });
    shadow.innerHTML = `
      <section id="scroller" style="height: 160px; overflow: auto;">
        <p id="visible">Quizzical archive appears here.</p>
        <div style="height: 240px"></div>
        <p id="inner">Obscure quarry appears inside.</p>
      </section>
    `;
  });
  await installChromeRuntime(page, { shortcutKey: "Alt", autoTranslateEnabled: true, knownWordList: "junior-high" });
  await page.evaluate(() => {
    Reflect.set(window, "__glossaSeenSurfaces", []);
    Reflect.set(window, "__glossaOnScan", (message: { payload: { scanId: string; sentences: Array<{ tokens: Array<{ id: string; surface: string }> }> } }, emit: (response: unknown) => void) => {
      const glossToken = Reflect.get(window, "glossToken") as (scanId: string, tokenId: string, status: string, item?: unknown) => unknown;
      const glossDone = Reflect.get(window, "glossDone") as (scanId: string) => unknown;
      const tokens = message.payload.sentences.flatMap((sentence) => sentence.tokens);
      const seen = Reflect.get(window, "__glossaSeenSurfaces") as string[];
      seen.push(...tokens.map((token) => token.surface));
      const quizzical = tokens.find((token) => token.surface.toLowerCase() === "quizzical");
      const obscure = tokens.find((token) => token.surface.toLowerCase() === "obscure");
      if (quizzical) {
        emit(glossToken(message.payload.scanId, quizzical.id, "ready", { tokenId: quizzical.id, targetText: quizzical.surface, display: "奇特" }));
      }
      if (obscure) {
        emit(glossToken(message.payload.scanId, obscure.id, "ready", { tokenId: obscure.id, targetText: obscure.surface, display: "晦涩" }));
      }
      emit(glossDone(message.payload.scanId));
    });
  });
  await page.addScriptTag({ type: "module", path: resolve("dist/content.js") });

  await page.waitForFunction(() => {
    return document.querySelector("#host")?.shadowRoot?.querySelector("[data-glossa-token-label]")?.getAttribute("data-glossa-visual") === "奇特";
  });
  expect(await page.evaluate(() => Reflect.get(window, "__glossaSeenSurfaces") as string[])).not.toContain("Obscure");

  await page.locator("#host").evaluate((host) => {
    const scroller = host.shadowRoot?.querySelector<HTMLElement>("#scroller");
    if (!scroller) {
      throw new Error("expected shadow scroller");
    }
    scroller.scrollTop = scroller.scrollHeight;
    scroller.dispatchEvent(new Event("scroll"));
  });
  await page.waitForFunction(() => {
    const labels = document.querySelector("#host")?.shadowRoot?.querySelectorAll("[data-glossa-token-label]") ?? [];
    return Array.from(labels)
      .some((label) => label.getAttribute("data-glossa-visual") === "晦涩");
  });

  expect(await page.evaluate(() => Reflect.get(window, "__glossaSeenSurfaces") as string[])).toContain("Obscure");
});

test("content bundle replaces pending gloss spinners with ready labels", async ({ page }) => {
  await page.setContent("<main><p id=\"target\">Pending archive appears here.</p></main>");
  await installChromeRuntime(page, { shortcutKey: "Alt", autoTranslateEnabled: true, knownWordList: "junior-high" });
  await page.evaluate(() => {
    Reflect.set(window, "__glossaOnScan", (message: { payload: { scanId: string; sentences: Array<{ tokens: Array<{ id: string; surface: string }> }> } }, emit: (response: unknown) => void) => {
      const glossToken = Reflect.get(window, "glossToken") as (scanId: string, tokenId: string, status: string, item?: unknown) => unknown;
      const glossDone = Reflect.get(window, "glossDone") as (scanId: string) => unknown;
      const pending = message.payload.sentences
        .flatMap((sentence) => sentence.tokens)
        .find((token) => token.surface.toLowerCase() === "pending");
      if (!pending) {
        emit(glossDone(message.payload.scanId));
        return;
      }
      emit(glossToken(message.payload.scanId, pending.id, "pending"));
      Reflect.set(window, "__resolvePendingGloss", () => {
        emit(glossToken(message.payload.scanId, pending.id, "ready", { tokenId: pending.id, targetText: pending.surface, display: "等待" }));
        emit(glossDone(message.payload.scanId));
      });
    });
  });
  await page.addScriptTag({ type: "module", path: resolve("dist/content.js") });

  await page.waitForFunction(() => document.querySelector("[data-glossa-token-label]")?.getAttribute("data-glossa-visual") === "...");
  await expect(page.locator("[data-glossa-token]")).toHaveAttribute("aria-label", "Pending：正在生成释义");
  await expect(page.locator("[data-glossa-token]")).toHaveAttribute("title", "Pending：正在生成释义");
  const pendingGeometry = await tokenGeometry(page);
  expect(pendingGeometry.label.bottom).toBeLessThanOrEqual(pendingGeometry.surface.top);
  expect(Math.abs(pendingGeometry.label.centerX - pendingGeometry.surface.centerX)).toBeLessThan(0.5);

  await page.evaluate(() => {
    (Reflect.get(window, "__resolvePendingGloss") as () => void)();
  });
  await page.waitForFunction(() => document.querySelector("[data-glossa-token-label]")?.getAttribute("data-glossa-visual") === "等待");
  await expect(page.locator("[data-glossa-token]")).toHaveAttribute("aria-label", "Pending：等待");
});

test("content bundle resolves pending glosses after external page mutations", async ({ page }) => {
  await page.setContent("<main><p id=\"target\">Pending archive appears here.</p><p id=\"dynamic\"></p></main>");
  await installChromeRuntime(page, { shortcutKey: "Alt", autoTranslateEnabled: true, knownWordList: "junior-high" });
  await page.evaluate(() => {
    Reflect.set(window, "__glossaOnScan", (message: { payload: { scanId: string; sentences: Array<{ tokens: Array<{ id: string; surface: string }> }> } }, emit: (response: unknown) => void) => {
      const glossToken = Reflect.get(window, "glossToken") as (scanId: string, tokenId: string, status: string, item?: unknown) => unknown;
      const glossDone = Reflect.get(window, "glossDone") as (scanId: string) => unknown;
      const pending = message.payload.sentences
        .flatMap((sentence) => sentence.tokens)
        .find((token) => token.surface.toLowerCase() === "pending");
      if (pending && !Reflect.get(window, "__pendingGlossHeld")) {
        Reflect.set(window, "__pendingGlossHeld", true);
        emit(glossToken(message.payload.scanId, pending.id, "pending"));
        Reflect.set(window, "__resolvePendingAfterMutation", () => {
          emit(glossToken(message.payload.scanId, pending.id, "ready", { tokenId: pending.id, targetText: pending.surface, display: "等待" }));
          emit(glossDone(message.payload.scanId));
        });
        return;
      }
      emit(glossDone(message.payload.scanId));
    });
  });
  await page.addScriptTag({ type: "module", path: resolve("dist/content.js") });
  await page.waitForFunction(() => document.querySelector("[data-glossa-token-label]")?.getAttribute("data-glossa-visual") === "...");

  await page.locator("#dynamic").evaluate((element) => {
    element.textContent = "A dynamic paragraph appears after boot.";
  });
  await page.waitForFunction(() => {
    const sent = Reflect.get(window, "__glossaMessages") as Array<{ type: string }>;
    return sent.filter((message) => message.type === "gloss.scan.chunk").length > 1;
  });
  await page.evaluate(() => {
    (Reflect.get(window, "__resolvePendingAfterMutation") as () => void)();
  });

  await page.waitForFunction(() => document.querySelector("[data-glossa-token-label]")?.getAttribute("data-glossa-visual") === "等待");
});

test("content bundle drops pending glosses after their source text is replaced", async ({ page }) => {
  await page.setContent("<main><p id=\"target\">Pending archive appears here.</p></main>");
  await installChromeRuntime(page, { shortcutKey: "Alt", autoTranslateEnabled: true, knownWordList: "junior-high" });
  await page.evaluate(() => {
    Reflect.set(window, "__glossaOnScan", (message: { payload: { scanId: string; sentences: Array<{ tokens: Array<{ id: string; surface: string }> }> } }, emit: (response: unknown) => void) => {
      const glossToken = Reflect.get(window, "glossToken") as (scanId: string, tokenId: string, status: string, item?: unknown) => unknown;
      const glossDone = Reflect.get(window, "glossDone") as (scanId: string) => unknown;
      const pending = message.payload.sentences
        .flatMap((sentence) => sentence.tokens)
        .find((token) => token.surface.toLowerCase() === "pending");
      if (pending && !Reflect.get(window, "__removedPendingGlossHeld")) {
        Reflect.set(window, "__removedPendingGlossHeld", true);
        emit(glossToken(message.payload.scanId, pending.id, "pending"));
        Reflect.set(window, "__resolveRemovedPendingGloss", () => {
          emit(glossToken(message.payload.scanId, pending.id, "ready", { tokenId: pending.id, targetText: pending.surface, display: "等待" }));
          emit(glossDone(message.payload.scanId));
        });
        return;
      }
      emit(glossDone(message.payload.scanId));
    });
  });
  await page.addScriptTag({ type: "module", path: resolve("dist/content.js") });
  await page.waitForFunction(() => document.querySelector("[data-glossa-token-label]")?.getAttribute("data-glossa-visual") === "...");

  await page.locator("#target").evaluate((element) => {
    element.textContent = "Replacement archive appears here.";
  });
  await page.evaluate(() => {
    (Reflect.get(window, "__resolveRemovedPendingGloss") as () => void)();
  });

  await page.waitForTimeout(300);
  expect(await page.locator('[data-glossa-token-label][data-glossa-visual="等待"]').count()).toBe(0);
});

test("content bundle leaves hidden tokens as original page text", async ({ page }) => {
  await page.setContent("<main><p id=\"target\">Ignored archive appears here.</p></main>");
  await installChromeRuntime(page, { shortcutKey: "Alt", autoTranslateEnabled: true, knownWordList: "junior-high" });
  await page.evaluate(() => {
    Reflect.set(window, "__glossaOnScan", (message: { payload: { scanId: string; sentences: Array<{ tokens: Array<{ id: string; surface: string }> }> } }, emit: (response: unknown) => void) => {
      const glossToken = Reflect.get(window, "glossToken") as (scanId: string, tokenId: string, status: string) => unknown;
      const glossDone = Reflect.get(window, "glossDone") as (scanId: string) => unknown;
      const ignored = message.payload.sentences
        .flatMap((sentence) => sentence.tokens)
        .find((token) => token.surface.toLowerCase() === "ignored");
      if (ignored) {
        emit(glossToken(message.payload.scanId, ignored.id, "hidden"));
      }
      emit(glossDone(message.payload.scanId));
    });
  });
  await page.addScriptTag({ type: "module", path: resolve("dist/content.js") });
  await page.waitForFunction(() => {
    const sent = Reflect.get(window, "__glossaMessages") as Array<{ type: string }>;
    return sent.some((message) => message.type === "gloss.scan.chunk");
  });

  await expect(page.locator("[data-glossa-token]")).toHaveCount(0);
  await expect(page.locator("#target")).toHaveText("Ignored archive appears here.");
});

test("content bundle stops quietly when gloss messaging sees an invalidated extension context", async ({ page }) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await page.setContent("<main><p>Obscure archive appears here.</p></main>");
  await installChromeRuntime(page, { shortcutKey: "Alt", autoTranslateEnabled: true, knownWordList: "junior-high" });
  await page.evaluate(() => {
    Reflect.set(window, "__glossaOnScan", () => {
      throw new Error("Extension context invalidated.");
    });
  });

  await page.addScriptTag({ type: "module", path: resolve("dist/content.js") });
  await page.waitForTimeout(300);

  expect(pageErrors).toEqual([]);
});

test("content bundle handles invalidated extension context during word click", async ({ page }) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await page.setContent("<main><p id=\"target\">Submit draft carefully.</p></main>");
  await installChromeRuntime(page, { shortcutKey: "Alt", autoTranslateEnabled: true, knownWordList: "junior-high" });
  await page.evaluate(() => {
    Reflect.set(window, "__glossaOnScan", (message: { payload: { scanId: string } }, emit: (response: unknown) => void) => {
      const glossDone = Reflect.get(window, "glossDone") as (scanId: string) => unknown;
      emit(glossDone(message.payload.scanId));
    });
    Reflect.set(window, "__glossaOnSendMessage", (message: { type: string }) => {
      if (message.type === "word.clicked") {
        throw new Error("Extension context invalidated.");
      }
      return undefined;
    });
  });
  await page.addScriptTag({ type: "module", path: resolve("dist/content.js") });
  await page.waitForFunction(() => {
    const sent = Reflect.get(window, "__glossaMessages") as Array<{ type: string }>;
    return sent.some((message) => message.type === "gloss.scan.chunk");
  });

  await page.keyboard.down("Alt");
  await clickWord(page, "#target", "Submit");
  await page.keyboard.up("Alt");
  await page.waitForTimeout(300);

  expect(pageErrors).toEqual([]);
});

test("content bundle accepts the first runtime message result when callback and promise both settle", async ({ page }) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await page.setContent("<main><p>Manual archive appears here.</p></main>");
  await installUnhandledRejectionCapture(page);
  await installChromeRuntime(page, {
    shortcutKey: "Alt",
    translateShortcutKey: "Alt+G",
    autoTranslateEnabled: false,
    knownWordList: "junior-high"
  });
  await page.evaluate(() => {
    Reflect.set(window, "__glossaOnSendMessage", (message: { type: string; requestId: string; source: "content-script" }, callback?: (response: unknown) => void) => {
      if (message.type !== "settings.get") {
        return undefined;
      }
      const settings = Reflect.get(window, "__glossaRuntimeSettings");
      const response = {
        type: "settings.response",
        version: 1,
        requestId: message.requestId,
        source: "service-worker",
        target: message.source,
        createdAt: Date.now(),
        payload: { settings }
      };
      callback?.(response);
      return Promise.resolve({ ...response, requestId: "late-channel" });
    });
  });

  await page.addScriptTag({ type: "module", path: resolve("dist/content.js") });
  await expect(page.locator("#glossa-overlay")).toHaveCount(1);
  await page.waitForTimeout(100);

  expect(pageErrors).toEqual([]);
  expect(await page.evaluate(() => Reflect.get(window, "__glossaUnhandledRejections"))).toEqual([]);
  expect(await sentMessageTypes(page)).toEqual(["settings.get"]);
});

test("content bundle stops startup after a settings request timeout", async ({ page }) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await page.setContent("<main><p>Manual archive appears here.</p></main>");
  await installTraceCapture(page);
  await page.evaluate(() => {
    const nativeSetTimeout = window.setTimeout.bind(window);
    window.setTimeout = ((handler: TimerHandler, timeout?: number, ...args: unknown[]) => {
      return nativeSetTimeout(handler, timeout === 5_000 ? 10 : timeout, ...args);
    }) as typeof window.setTimeout;
  });
  await installChromeRuntime(page, {
    shortcutKey: "Alt",
    translateShortcutKey: "Alt+G",
    autoTranslateEnabled: false,
    knownWordList: "junior-high"
  });
  await page.evaluate(() => {
    Reflect.set(window, "__glossaOnSendMessage", (message: { type: string }, callback?: (response: unknown) => void) => {
      if (message.type !== "settings.get") {
        return undefined;
      }
      window.setTimeout(() => callback?.({ malformed: true }), 20);
      return new Promise(() => undefined);
    });
  });

  await page.addScriptTag({ type: "module", path: resolve("dist/content.js") });
  await page.waitForFunction(() => {
    const traces = Reflect.get(window, "__glossaTraceEvents") as Array<{ operation?: string; result?: string }>;
    return traces.some((event) => event.operation === "settings.get" && event.result === "error");
  });
  await page.waitForTimeout(50);

  expect(pageErrors).toEqual([]);
  await expect(page.locator("#glossa-overlay")).toHaveCount(0);
  expect(await sentMessageTypes(page)).toEqual(["settings.get"]);
});

test("content bundle stops startup after settings read throws", async ({ page }) => {
  await page.setContent("<main><p>Manual archive appears here.</p></main>");
  await installTraceCapture(page);
  await installChromeRuntime(page, {
    shortcutKey: "Alt",
    translateShortcutKey: "Alt+G",
    autoTranslateEnabled: false,
    knownWordList: "junior-high"
  });
  await page.evaluate(() => {
    Reflect.set(window, "__glossaOnSendMessage", (message: { type: string }) => {
      if (message.type === "settings.get") {
        throw new Error("settings unavailable");
      }
      return undefined;
    });
  });

  await page.addScriptTag({ type: "module", path: resolve("dist/content.js") });
  await page.waitForFunction(() => {
    const traces = Reflect.get(window, "__glossaTraceEvents") as Array<{ operation?: string; result?: string }>;
    return traces.some((event) => event.operation === "settings.get" && event.result === "error");
  });

  await expect(page.locator("#glossa-overlay")).toHaveCount(0);
  expect(await page.evaluate(() => (Reflect.get(window, "__glossaListeners") as unknown[]).length)).toBe(0);
});

test("content bundle keeps invalidated settings reads quiet", async ({ page }) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await page.setContent("<main><p>Manual archive appears here.</p></main>");
  await installTraceCapture(page);
  await installChromeRuntime(page, {
    shortcutKey: "Alt",
    translateShortcutKey: "Alt+G",
    autoTranslateEnabled: false,
    knownWordList: "junior-high"
  });
  await page.evaluate(() => {
    Reflect.set(window, "__glossaOnSendMessage", (message: { type: string }) => {
      if (message.type === "settings.get") {
        throw new Error("Extension context invalidated.");
      }
      return undefined;
    });
  });

  await page.addScriptTag({ type: "module", path: resolve("dist/content.js") });
  await page.waitForTimeout(100);

  expect(pageErrors).toEqual([]);
  expect(await page.evaluate(() => Reflect.get(window, "__glossaTraceEvents"))).toEqual([]);
  await expect(page.locator("#glossa-overlay")).toHaveCount(0);
});

test("content bundle removes page and runtime listeners when content stops", async ({ page }) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await page.setContent("<main><p id=\"target\">Submit draft carefully.</p><article id=\"host\"></article></main>");
  await page.locator("#host").evaluate((host) => {
    const shadow = host.attachShadow({ mode: "open" });
    shadow.innerHTML = "<p>Shadow archive appears carefully.</p>";
  });
  await installLifecycleListenerTracker(page);
  await installChromeRuntime(page, {
    shortcutKey: "Alt",
    translateShortcutKey: "Alt+G",
    autoTranslateEnabled: false,
    knownWordList: "junior-high"
  });
  await page.evaluate(() => {
    Reflect.set(window, "__glossaOnSendMessage", (message: { type: string }) => {
      if (message.type === "word.clicked") {
        throw new Error("Extension context invalidated.");
      }
      return undefined;
    });
  });
  await page.addScriptTag({ type: "module", path: resolve("dist/content.js") });
  await page.waitForFunction(() => {
    const listeners = Reflect.get(window, "__glossaTrackedListeners") as () => unknown[];
    return (Reflect.get(window, "__glossaListeners") as unknown[]).length === 1 && listeners().length > 0;
  });

  await page.keyboard.down("Alt");
  await clickWord(page, "#target", "Submit");
  await page.keyboard.up("Alt");

  await page.waitForFunction(() => {
    const listeners = Reflect.get(window, "__glossaTrackedListeners") as () => unknown[];
    return (Reflect.get(window, "__glossaListeners") as unknown[]).length === 0 && listeners().length === 0;
  });
  expect(pageErrors).toEqual([]);
});

test("content bundle lays out inline glosses without label or source overlap", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 720 });
  await page.setContent("<main><p id=\"target\">Obscure archive archive terms appear here.</p></main>");
  await installChromeRuntime(page, {
    shortcutKey: "Alt",
    autoTranslateEnabled: true,
    knownWordList: "junior-high",
    appearance: {
      textColor: "#111111",
      backgroundColor: "#ffffff",
      cardSuccessBackgroundColor: "#16a34a",
      cardErrorBackgroundColor: "#dc2626",
      backgroundOpacity: 1,
      fontFamily: "Arial, sans-serif",
      fontSize: 16
    }
  });
  await page.evaluate(() => {
    Reflect.set(window, "__glossaOnScan", (message: { payload: { scanId: string; sentences: Array<{ tokens: Array<{ id: string; surface: string }> }> } }, emit: (response: unknown) => void) => {
      const glossToken = Reflect.get(window, "glossToken") as (scanId: string, tokenId: string, status: string, item?: unknown) => unknown;
      const glossDone = Reflect.get(window, "glossDone") as (scanId: string) => unknown;
      const tokens = message.payload.sentences.flatMap((sentence) => sentence.tokens);
      tokens
        .filter((token) => ["obscure", "archive"].includes(token.surface.toLowerCase()))
        .forEach((token, index) => {
          emit(glossToken(message.payload.scanId, token.id, "ready", {
            tokenId: token.id,
            targetText: token.surface,
            display: index === 0 ? "极其晦涩且非常冗长的模型输出需要保持在窄屏阅读区域以内" : "长期归档资料"
          }));
        });
      emit(glossDone(message.payload.scanId));
    });
  });
  await page.addScriptTag({ type: "module", path: resolve("dist/content.js") });

  await page.waitForFunction(() => document.querySelectorAll("[data-glossa-token]").length === 2);
  const geometry = await page.evaluate(() => {
    const wrappers = Array.from(document.querySelectorAll<HTMLElement>("[data-glossa-token]"));
    const paragraph = document.querySelector("#target")!;
    const plainText = Array.from(paragraph.childNodes)
      .find((node): node is Text => node.nodeType === Node.TEXT_NODE && (node.nodeValue ?? "").includes("archive terms"));
    const plainRange = document.createRange();
    if (!plainText) {
      throw new Error("expected plain text after rendered gloss wrappers");
    }
    plainRange.setStart(plainText, 1);
    plainRange.setEnd(plainText, 8);
    const plainArchive = plainRange.getBoundingClientRect();
    plainRange.detach();
    return wrappers.map((wrapper) => {
      const label = wrapper.querySelector<HTMLElement>("[data-glossa-token-label]")!.getBoundingClientRect();
      const surface = wrapper.querySelector<HTMLElement>("[data-glossa-token-surface]")!.getBoundingClientRect();
      return {
        label: rect(label),
        surface: rect(surface),
        plainArchive: rect(plainArchive)
      };
    });

    function rect(value: DOMRect): { left: number; right: number; top: number; bottom: number; centerX: number } {
      return {
        left: value.left,
        right: value.right,
        top: value.top,
        bottom: value.bottom,
        centerX: value.left + value.width / 2
      };
    }
  });

  expect(geometry).toHaveLength(2);
  const [first, second] = geometry;
  if (!first || !second) {
    throw new Error("expected two rendered gloss wrappers");
  }
  const fontWeights = await page.locator("[data-glossa-token]").first().evaluate((wrapper) => ({
    label: getComputedStyle(wrapper.querySelector<HTMLElement>("[data-glossa-token-label]")!).fontWeight,
    widthProbe: getComputedStyle(wrapper.querySelector<HTMLElement>("[data-glossa-token-width]")!).fontWeight
  }));
  expect(fontWeights).toEqual({ label: "600", widthProbe: "600" });
  for (const item of [first, second]) {
    expect(Math.abs(item.label.centerX - item.surface.centerX)).toBeLessThan(0.5);
    expect(item.label.bottom).toBeLessThanOrEqual(item.surface.top);
    expect(item.label.right - item.label.left).toBeLessThanOrEqual(140);
  }
  expect(overlaps(second.surface, second.plainArchive)).toBe(false);
  expect(overlaps(second.label, second.plainArchive)).toBe(false);
  expect(overlaps(first.label, second.label)).toBe(false);
  expect(overlaps(first.surface, second.surface)).toBe(false);
});

test("content bundle drops async glosses after the source paragraph changes", async ({ page }) => {
  await page.setContent("<main><p id=\"target\">Obscure archive appears here.</p></main>");
  await installChromeRuntime(page, { shortcutKey: "Alt", autoTranslateEnabled: true, knownWordList: "junior-high" });
  await page.evaluate(() => {
    Reflect.set(window, "__glossaOnScan", (message: { payload: { scanId: string; sentences: Array<{ tokens: Array<{ id: string; surface: string }> }> } }, emit: (response: unknown) => void) => {
      const glossToken = Reflect.get(window, "glossToken") as (scanId: string, tokenId: string, status: string, item?: unknown) => unknown;
      const glossDone = Reflect.get(window, "glossDone") as (scanId: string) => unknown;
      if (!Reflect.get(window, "__firstGlossHeld")) {
        Reflect.set(window, "__firstGlossHeld", true);
        const token = message.payload.sentences
          .flatMap((sentence) => sentence.tokens)
          .find((item) => item.surface.toLowerCase() === "obscure");
        Reflect.set(window, "__resolveFirstGloss", () => {
          if (token) {
            emit(glossToken(message.payload.scanId, token.id, "ready", { tokenId: token.id, targetText: token.surface, display: "晦涩" }));
          }
          emit(glossDone(message.payload.scanId));
        });
        return;
      }
      emit(glossDone(message.payload.scanId));
    });
  });
  await page.addScriptTag({ type: "module", path: resolve("dist/content.js") });
  await page.waitForFunction(() => typeof Reflect.get(window, "__resolveFirstGloss") === "function");

  await page.locator("#target").evaluate((element) => {
    element.textContent = "Replacement archive appears here.";
  });
  await page.evaluate(() => {
    (Reflect.get(window, "__resolveFirstGloss") as () => void)();
  });

  await page.waitForTimeout(300);
  expect(await page.locator('[data-glossa-token-label][data-glossa-visual="晦涩"]').count()).toBe(0);
});

test("content bundle preserves existing glosses while mutation rescans wait for responses", async ({ page }) => {
  await page.setContent("<main><p id=\"stable\">Obscure archive appears here.</p><p id=\"dynamic\"></p></main>");
  await installChromeRuntime(page, { shortcutKey: "Alt", autoTranslateEnabled: true, knownWordList: "junior-high" });
  await page.evaluate(() => {
    Reflect.set(window, "__glossaOnScan", (message: { payload: { scanId: string; sentences: Array<{ tokens: Array<{ id: string; surface: string }> }> } }, emit: (response: unknown) => void) => {
      const glossToken = Reflect.get(window, "glossToken") as (scanId: string, tokenId: string, status: string, item?: unknown) => unknown;
      const glossDone = Reflect.get(window, "glossDone") as (scanId: string) => unknown;
      const tokens = message.payload.sentences.flatMap((sentence) => sentence.tokens);
      const obscure = tokens.find((token) => token.surface.toLowerCase() === "obscure");
      if (obscure && !Reflect.get(window, "__initialGlossRendered")) {
        Reflect.set(window, "__initialGlossRendered", true);
        emit(glossToken(message.payload.scanId, obscure.id, "ready", { tokenId: obscure.id, targetText: obscure.surface, display: "晦涩" }));
        emit(glossDone(message.payload.scanId));
        return;
      }
      // A boot scan may flush multiple chunks; only the newly inserted source owns this response.
      if (!tokens.some(token => token.surface.toLowerCase() === "dynamic")) {
        emit(glossDone(message.payload.scanId));
        return;
      }
      Reflect.set(window, "__mutationGlossHeld", true);
      Reflect.set(window, "__resolveMutationGloss", () => {
        const dynamic = tokens.find((token) => token.surface.toLowerCase() === "dynamic");
        if (dynamic) {
          emit(glossToken(message.payload.scanId, dynamic.id, "ready", { tokenId: dynamic.id, targetText: dynamic.surface, display: "动态" }));
        }
        emit(glossDone(message.payload.scanId));
      });
    });
  });
  await page.addScriptTag({ type: "module", path: resolve("dist/content.js") });
  await page.waitForFunction(() => document.querySelector("[data-glossa-token-label]")?.getAttribute("data-glossa-visual") === "晦涩");

  await page.locator("#dynamic").evaluate((element) => {
    element.textContent = "A dynamic paragraph appears after boot.";
  });
  await page.waitForFunction(() => Reflect.get(window, "__mutationGlossHeld") === true);

  expect(await page.locator('[data-glossa-token-label][data-glossa-visual="晦涩"]').count()).toBe(1);

  await page.evaluate(() => {
    (Reflect.get(window, "__resolveMutationGloss") as () => void)();
  });
  await page.waitForFunction(() => {
    return Array.from(document.querySelectorAll("[data-glossa-token-label]"))
      .some((label) => label.getAttribute("data-glossa-visual") === "动态");
  });
});

test("content bundle renders each frozen chunk while continuing a large text-node scan", async ({ page }) => {
  const words = largeWordList(150);
  const target = words[140]!;
  await page.setContent(`<main><p>${words.join(" ")}.</p></main>`);
  await installChromeRuntime(page, { shortcutKey: "Alt", autoTranslateEnabled: true, knownWordList: "junior-high" });
  await page.evaluate(() => {
    Reflect.set(window, "__glossaOnScan", (message: { payload: { scanId: string; sentences: Array<{ tokens: Array<{ id: string; surface: string }> }> } }, emit: (response: unknown) => void) => {
      const glossToken = Reflect.get(window, "glossToken") as (scanId: string, tokenId: string, status: string, item?: unknown) => unknown;
      const glossDone = Reflect.get(window, "glossDone") as (scanId: string) => unknown;
      for (const token of message.payload.sentences.flatMap((sentence) => sentence.tokens)) {
        emit(glossToken(message.payload.scanId, token.id, "ready", {
          tokenId: token.id,
          targetText: token.surface,
          display: token.surface.toUpperCase()
        }));
      }
      if (Reflect.get(window, "__firstChunkPaint") === undefined) {
        const sent = Reflect.get(window, "__glossaMessages") as Array<{ type: string }>;
        Reflect.set(window, "__firstChunkPaint", document.querySelectorAll("[data-glossa-token]").length > 0 && !sent.some(item => item.type === "gloss.scan.end"));
      }
      emit(glossDone(message.payload.scanId));
    });
  });
  await page.addScriptTag({ type: "module", path: resolve("dist/content.js") });

  await page.waitForFunction((surface) => {
    if (typeof surface !== "string") {
      return false;
    }
    const wrapper = document.querySelector<HTMLElement>(`[data-glossa-surface="${surface}"]`);
    return wrapper?.querySelector("[data-glossa-token-label]")?.getAttribute("data-glossa-visual") === surface.toUpperCase();
  }, target);

  const scannedTokenCount = await page.evaluate(() => {
    const sent = Reflect.get(window, "__glossaMessages") as Array<{ type: string; payload?: { sentences?: Array<{ tokens?: unknown[] }> } }>;
    return sent
      .filter((message) => message.type === "gloss.scan.chunk")
      .reduce((total, message) => total + (message.payload?.sentences ?? []).reduce((innerTotal, sentence) => {
        return innerTotal + (sentence.tokens?.length ?? 0);
      }, 0), 0);
  });
  expect(scannedTokenCount).toBe(words.length);
  expect(await page.evaluate(() => Reflect.get(window, "__firstChunkPaint"))).toBe(true);
});

test("content bundle yields during empty discovery and paints before scan completion", async ({ page }) => {
  await page.setContent(`<main><p>Quizzical archive appears here.</p><section>${'<span>12345</span>'.repeat(40000)}</section></main>`);
  await installChromeRuntime(page, { autoTranslateEnabled: true, knownWordList: "junior-high" });
  await page.evaluate(() => {
    const events: Array<{ event: string; at: number }> = [];
    Reflect.set(window, "__discoveryEvents", events);
    let firstChunkSeen = false;
    Reflect.set(window, "__glossaOnScan", (message: { payload: { scanId: string; sentences: Array<{ tokens: Array<{ id: string; surface: string }> }> } }, emit: (response: unknown) => void) => {
      if (firstChunkSeen) {
        emit((Reflect.get(window, "glossDone") as (id: string) => unknown)(message.payload.scanId));
        return;
      }
      firstChunkSeen = true;
      events.push({ event: "first-chunk", at: performance.now() });
      const token = message.payload.sentences.flatMap(sentence => sentence.tokens)[0]!;
      const glossToken = Reflect.get(window, "glossToken") as (scanId: string, tokenId: string, status: string, item: unknown) => unknown;
      emit(glossToken(message.payload.scanId, token.id, "ready", { tokenId: token.id, display: "释义", targetText: token.surface }));
      if (document.querySelector("[data-glossa-token]")) events.push({ event: "first-render", at: performance.now() });
      setTimeout(() => {
        const sent = Reflect.get(window, "__glossaMessages") as Array<{ type: string }>;
        events.push({ event: sent.some(item => item.type === "gloss.scan.end") ? "timer-after-end" : "timer-during-discovery", at: performance.now() });
      }, 0);
      emit((Reflect.get(window, "glossDone") as (id: string) => unknown)(message.payload.scanId));
    });
  });
  await page.addScriptTag({ type: "module", path: resolve("dist/content.js") });
  await expect.poll(async () => (await sentMessageTypes(page)).includes("gloss.scan.end")).toBe(true);
  const events = await page.evaluate(() => Reflect.get(window, "__discoveryEvents") as Array<{ event: string; at: number }>);
  expect(events.map(item => item.event)).toEqual(["first-chunk", "first-render", "timer-during-discovery"]);
  console.log("content.discovery.evidence", JSON.stringify(events));
});

test("content bundle preserves already rendered outcomes after scan invalidation", async ({ page }) => {
  const words = largeWordList(150);
  const target = words[0]!;
  await page.setContent(`<main><p>${words.join(" ")}.</p><p id="mutating">before</p></main>`);
  await installChromeRuntime(page, { shortcutKey: "Alt", autoTranslateEnabled: true, knownWordList: "junior-high" });
  await page.evaluate(() => {
    Reflect.set(window, "__glossaOnScan", (message: { payload: { scanId: string; sentences: Array<{ tokens: Array<{ id: string; surface: string }> }> } }, emit: (response: unknown) => void) => {
      const glossToken = Reflect.get(window, "glossToken") as (scanId: string, tokenId: string, status: string, item?: unknown) => unknown;
      const glossDone = Reflect.get(window, "glossDone") as (scanId: string) => unknown;
      const token = message.payload.sentences
        .flatMap((sentence) => sentence.tokens)
        .find((item) => item.surface === "worda");
      if (token) {
        emit(glossToken(message.payload.scanId, token.id, "ready", {
          tokenId: token.id,
          targetText: token.surface,
          display: "QUEUED"
        }));
      }
      if (!Reflect.get(window, "__queuedInvalidationTriggered")) {
        Reflect.set(window, "__queuedInvalidationTriggered", true);
        document.querySelector("#mutating")!.textContent = "after";
      }
      emit(glossDone(message.payload.scanId));
    });
  });
  await page.addScriptTag({ type: "module", path: resolve("dist/content.js") });

  await page.waitForFunction((surface) => {
    if (typeof surface !== "string") {
      return false;
    }
    const wrapper = document.querySelector<HTMLElement>(`[data-glossa-surface="${surface}"]`);
    return wrapper?.querySelector("[data-glossa-token-label]")?.getAttribute("data-glossa-visual") === "QUEUED";
  }, target);
  await expect(page.locator("#mutating")).toHaveText("after");
});

test("content bundle aborts chunk scans after a gloss error", async ({ page }) => {
  const words = largeWordList(150);
  await page.setContent(`<main><p>${words.join(" ")}.</p></main>`);
  await installChromeRuntime(page, { shortcutKey: "Alt", autoTranslateEnabled: true, knownWordList: "junior-high" });
  await page.evaluate(() => {
    Reflect.set(window, "__glossaSuppressChunkAck", true);
    Reflect.set(window, "__glossaOnScan", (message: { payload: { scanId: string } }, emit: (response: unknown) => void) => {
      if (Reflect.get(window, "__glossaErrorSent")) {
        return;
      }
      Reflect.set(window, "__glossaErrorSent", true);
      const glossError = Reflect.get(window, "glossError") as (scanId: string, message: string) => unknown;
      emit(glossError(message.payload.scanId, "boom"));
    });
  });
  await page.addScriptTag({ type: "module", path: resolve("dist/content.js") });

  await page.waitForFunction(() => Reflect.get(window, "__glossaErrorSent") === true);
  await page.waitForTimeout(300);
  const sentTypes = await sentMessageTypes(page);
  expect(sentTypes.filter((type) => type === "gloss.scan.chunk")).toHaveLength(1);
  expect(sentTypes).not.toContain("gloss.scan.end");
});

test("content bundle does not let a retired attempt create a wrapper while a newer scan collects", async ({ page }) => {
  const words = largeWordList(180);
  await page.setContent(`<main><p>${words.join(" ")}.</p><p id="mutating">before</p></main>`);
  await installChromeRuntime(page, { shortcutKey: "Alt", autoTranslateEnabled: true, knownWordList: "junior-high" });
  await page.evaluate(() => {
    let firstScanId: string | undefined;
    let firstToken: { id: string; surface: string } | undefined;
    let emitFirst: ((response: unknown) => void) | undefined;
    Reflect.set(window, "__glossaOnScan", (
      message: { payload: { scanId: string; sentences: Array<{ tokens: Array<{ id: string; surface: string }> }> } },
      emit: (response: unknown) => void
    ) => {
      const tokens = message.payload.sentences.flatMap((sentence) => sentence.tokens);
      if (!firstScanId) {
        firstScanId = message.payload.scanId;
        firstToken = tokens.find((token) => token.surface === "worda");
        emitFirst = emit;
        Reflect.set(window, "__retiredAttemptCaptured", firstToken !== undefined);
        return;
      }
      if (message.payload.scanId === firstScanId || Reflect.get(window, "__retiredReadyReleased")) {
        return;
      }
      if (!firstToken || !emitFirst) {
        throw new Error("The first scan did not capture worda");
      }
      const glossToken = Reflect.get(window, "glossToken") as (scanId: string, tokenId: string, status: string, item?: unknown) => unknown;
      const glossDone = Reflect.get(window, "glossDone") as (scanId: string) => unknown;
      emitFirst(glossToken(firstScanId, firstToken.id, "ready", {
        tokenId: firstToken.id,
        targetText: firstToken.surface,
        display: "RETIRED"
      }));
      emitFirst(glossDone(firstScanId));
      Reflect.set(window, "__retiredReadyReleased", true);
      Reflect.set(window, "__newerScanId", message.payload.scanId);
    });
  });
  await page.addScriptTag({ type: "module", path: resolve("dist/content.js") });
  await page.waitForFunction(() => Reflect.get(window, "__retiredAttemptCaptured") === true);

  await page.locator("#mutating").evaluate((element) => {
    element.textContent = "after";
  });
  await page.waitForFunction(() => Reflect.get(window, "__retiredReadyReleased") === true);
  await page.waitForFunction(() => {
    const scanId = Reflect.get(window, "__newerScanId");
    const messages = Reflect.get(window, "__glossaMessages") as Array<{ type: string; payload?: { scanId?: string } }>;
    return typeof scanId === "string"
      && messages.some((message) => message.type === "gloss.scan.end" && message.payload?.scanId === scanId);
  });

  await expect(page.locator('[data-glossa-surface="worda"]')).toHaveCount(0, { timeout: 500 });
});

test("content bundle finalizes pending wrappers when the gloss port disconnects before ACK", async ({ page }) => {
  await page.setContent("<main><p>Obscure archive appears here.</p></main>");
  await installChromeRuntime(page, { shortcutKey: "Alt", autoTranslateEnabled: true, knownWordList: "junior-high" });
  await page.evaluate(() => {
    Reflect.set(window, "__glossaSuppressChunkAck", true);
    Reflect.set(window, "__glossaOnScan", (
      message: { payload: { scanId: string; sentences: Array<{ tokens: Array<{ id: string; surface: string }> }> } },
      emit: (response: unknown) => void
    ) => {
      if (Reflect.get(window, "__pendingDisconnectToken")) {
        return;
      }
      const token = message.payload.sentences
        .flatMap((sentence) => sentence.tokens)
        .find((candidate) => candidate.surface.toLowerCase() === "obscure");
      if (!token) {
        return;
      }
      const glossToken = Reflect.get(window, "glossToken") as (scanId: string, tokenId: string, status: string) => unknown;
      Reflect.set(window, "__pendingDisconnectToken", token.id);
      emit(glossToken(message.payload.scanId, token.id, "pending"));
    });
  });
  await page.addScriptTag({ type: "module", path: resolve("dist/content.js") });
  const wrapper = page.locator('[data-glossa-surface="Obscure"]');
  await expect(wrapper).toHaveAttribute("data-glossa-status", "pending");
  await page.waitForFunction(() => {
    const messages = Reflect.get(window, "__glossaMessages") as Array<{ type: string }>;
    return messages.some((message) => message.type === "gloss.scan.end");
  });

  await page.evaluate(() => (Reflect.get(window, "__disconnectLatestGlossPort") as () => void)());

  await expect(wrapper).toHaveAttribute("data-glossa-status", "error", { timeout: 500 });
});

function largeWordList(count: number): string[] {
  return Array.from({ length: count }, (_, index) => `word${letters(index)}`);
}

function letters(value: number): string {
  let current = value;
  let output = "";
  do {
    output = String.fromCharCode(97 + (current % 26)) + output;
    current = Math.floor(current / 26) - 1;
  } while (current >= 0);
  return output;
}

function overlaps(
  left: { left: number; right: number; top: number; bottom: number },
  right: { left: number; right: number; top: number; bottom: number }
): boolean {
  return left.left < right.right
    && left.right > right.left
    && left.top < right.bottom
    && left.bottom > right.top;
}

async function tokenGeometry(page: Page): Promise<{
  label: { top: number; bottom: number; centerX: number };
  surface: { top: number; bottom: number; centerX: number };
}> {
  return await page.evaluate(() => {
    const wrapper = document.querySelector<HTMLElement>("[data-glossa-token]");
    if (!wrapper) {
      throw new Error("expected gloss token wrapper");
    }
    const label = wrapper.querySelector<HTMLElement>("[data-glossa-token-label]")!.getBoundingClientRect();
    const surface = wrapper.querySelector<HTMLElement>("[data-glossa-token-surface]")!.getBoundingClientRect();
    return {
      label: rect(label),
      surface: rect(surface)
    };

    function rect(value: DOMRect): { top: number; bottom: number; centerX: number } {
      return {
        top: value.top,
        bottom: value.bottom,
        centerX: value.left + value.width / 2
      };
    }
  });
}

async function installUnhandledRejectionCapture(page: Page): Promise<void> {
  await page.evaluate(() => {
    const reasons: string[] = [];
    Reflect.set(window, "__glossaUnhandledRejections", reasons);
    window.addEventListener("unhandledrejection", (event) => {
      const reason = event.reason;
      reasons.push(reason instanceof Error ? reason.message : String(reason));
    });
  });
}

async function installTraceCapture(page: Page): Promise<void> {
  await page.evaluate(() => {
    const traces: unknown[] = [];
    const originalWarn = console.warn.bind(console);
    const originalDebug = console.debug.bind(console);
    Reflect.set(window, "__glossaTraceEvents", traces);
    console.warn = (...args: unknown[]) => {
      if (args[0] === "[glossa-trace]") {
        traces.push(args[1]);
      }
      originalWarn(...args);
    };
    console.debug = (...args: unknown[]) => {
      if (args[0] === "[glossa-trace]") {
        traces.push(args[1]);
      }
      originalDebug(...args);
    };
  });
}

async function installLifecycleListenerTracker(page: Page): Promise<void> {
  await page.evaluate(() => {
    type TrackedListener = {
      target: string;
      type: string;
      listener: EventListenerOrEventListenerObject;
      capture: boolean;
    };
    const trackedTypes = new Set(["click", "keydown", "keyup", "scroll"]);
    const active: TrackedListener[] = [];
    const originalAdd = EventTarget.prototype.addEventListener;
    const originalRemove = EventTarget.prototype.removeEventListener;
    const targetName = (target: EventTarget): string | undefined => {
      if (target === document) {
        return "document";
      }
      if (target === window) {
        return "window";
      }
      if (typeof ShadowRoot !== "undefined" && target instanceof ShadowRoot) {
        return "shadowRoot";
      }
      return undefined;
    };
    const captureOf = (options?: boolean | AddEventListenerOptions): boolean => {
      return typeof options === "boolean" ? options : options?.capture === true;
    };
    EventTarget.prototype.addEventListener = function (
      type: string,
      listener: EventListenerOrEventListenerObject | null,
      options?: boolean | AddEventListenerOptions
    ): void {
      const target = targetName(this);
      if (target && listener && trackedTypes.has(type)) {
        active.push({ target, type, listener, capture: captureOf(options) });
      }
      return originalAdd.call(this, type, listener, options);
    };
    EventTarget.prototype.removeEventListener = function (
      type: string,
      listener: EventListenerOrEventListenerObject | null,
      options?: boolean | EventListenerOptions
    ): void {
      const target = targetName(this);
      if (target && listener && trackedTypes.has(type)) {
        const capture = captureOf(options);
        const index = active.findIndex((item) => item.target === target && item.type === type && item.listener === listener && item.capture === capture);
        if (index >= 0) {
          active.splice(index, 1);
        }
      }
      return originalRemove.call(this, type, listener, options);
    };
    Reflect.set(window, "__glossaTrackedListeners", () => active.map((item) => ({
      target: item.target,
      type: item.type,
      capture: item.capture
    })));
  });
}

async function sentMessageTypes(page: Page): Promise<string[]> {
  return await page.evaluate(() => {
    const sent = Reflect.get(window, "__glossaMessages") as Array<{ type: string }>;
    return sent.map((message) => message.type);
  });
}

async function clickWord(page: Page, selector: string, word: string): Promise<void> {
  const point = await page.locator(selector).evaluate((element, targetWord) => {
    const document = element.ownerDocument;
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    const expected = targetWord.toLocaleLowerCase("en-US");
    let current: Node | null = walker.nextNode();
    while (current) {
      const text = current.nodeValue ?? "";
      const index = text.toLocaleLowerCase("en-US").indexOf(expected);
      if (index >= 0) {
        const range = document.createRange();
        range.setStart(current, index);
        range.setEnd(current, index + targetWord.length);
        const rect = Array.from(range.getClientRects()).find((item) => item.width > 0 && item.height > 0)
          ?? range.getBoundingClientRect();
        range.detach();
        if (rect.width > 0 && rect.height > 0) {
          return {
            x: rect.left + rect.width / 2,
            y: rect.top + rect.height / 2
          };
        }
      }
      current = walker.nextNode();
    }
    throw new Error(`expected visible word ${targetWord}`);
  }, word);
  await page.mouse.click(point.x, point.y);
}

async function pressTranslationShortcut(page: Page): Promise<void> {
  await page.keyboard.down("Control");
  await page.keyboard.down("Shift");
  await page.keyboard.press("KeyG");
  await page.keyboard.up("Shift");
  await page.keyboard.up("Control");
}

async function installChromeRuntime(page: Page | Frame, settings: RuntimeSettings): Promise<void> {
  const runtimeSettings = completeRuntimeSettings(settings);
  await page.evaluate((settings) => {
    const sent: unknown[] = [];
    const activationListeners: Array<(message: unknown, sender: unknown, sendResponse: (response: unknown) => void) => boolean | void> = [];
    const storageListeners: Array<(changes: Record<string, chrome.storage.StorageChange>, areaName: string) => void> = [];
    const endedScans = new Set<string>();
    const pendingDone = new Map<string, unknown>();
    Reflect.set(window, "__glossaRuntimeSettings", settings);
    Reflect.set(window, "__glossaMessages", sent);
    Reflect.set(window, "__glossaListeners", activationListeners);
    Reflect.set(window, "__glossaChangeSettings", (nextSettings: GlossaSettings) => {
      const previousSettings = Reflect.get(window, "__glossaRuntimeSettings") as GlossaSettings;
      Reflect.set(window, "__glossaRuntimeSettings", nextSettings);
      for (const listener of storageListeners) {
        listener({ settings: { oldValue: previousSettings, newValue: nextSettings } }, "local");
      }
    });
    Reflect.set(window, "__glossaDisconnects", 0);
    Reflect.set(window, "glossToken", (scanId: string, tokenId: string, status: string, item?: unknown, error?: { message?: string }) => ({
      type: "gloss.token",
      version: 1,
      createdAt: Date.now(),
      payload: {
        scanId,
        tokenId,
        status,
        ...(item ? { item } : {}),
        ...(error ? { error } : {})
      }
    }));
    Reflect.set(window, "glossDone", (scanId: string) => ({
      type: "gloss.done",
      version: 1,
      createdAt: Date.now(),
      payload: { scanId }
    }));
    Reflect.set(window, "glossError", (scanId: string, message: string) => ({
      type: "gloss.error",
      version: 1,
      createdAt: Date.now(),
      payload: { scanId, reason: "runtime", service: "runtime", message }
    }));
    const glossChunkAck = (scanId: string, chunkId: string, acceptedTokens: number) => ({
      type: "gloss.chunk.ack",
      version: 1,
      createdAt: Date.now(),
      payload: { scanId, chunkId, acceptedTokens }
    });
    Reflect.set(window, "chrome", {
      storage: {
        onChanged: {
          addListener(listener: (changes: Record<string, chrome.storage.StorageChange>, areaName: string) => void) {
            storageListeners.push(listener);
          },
          removeListener(listener: (changes: Record<string, chrome.storage.StorageChange>, areaName: string) => void) {
            const index = storageListeners.indexOf(listener);
            if (index >= 0) {
              storageListeners.splice(index, 1);
            }
          }
        }
      },
      runtime: {
        getURL: () => "/missing-known-word-list.txt",
        onMessage: {
          addListener(listener: (message: unknown, sender: unknown, sendResponse: (response: unknown) => void) => boolean | void) {
            activationListeners.push(listener);
          },
          removeListener(listener: (message: unknown, sender: unknown, sendResponse: (response: unknown) => void) => boolean | void) {
            const index = activationListeners.indexOf(listener);
            if (index >= 0) {
              activationListeners.splice(index, 1);
            }
          }
        },
        connect() {
          const messageListeners: Array<(message: unknown) => void> = [];
          const disconnectListeners: Array<() => void> = [];
          let disconnected = false;
          const port = {
            name: "gloss.session",
            onMessage: {
              addListener(listener: (message: unknown) => void) {
                messageListeners.push(listener);
              }
            },
            onDisconnect: {
              addListener(listener: () => void) {
                disconnectListeners.push(listener);
              }
            },
            postMessage(message: { type: string; payload?: { scanId?: string } }) {
              if (disconnected) {
                throw new Error("Port is disconnected");
              }
              sent.push(message);
              const emit = (response: unknown) => {
                if (
                  typeof response === "object"
                  && response !== null
                  && "type" in response
                  && response.type === "gloss.done"
                  && "payload" in response
                  && typeof response.payload === "object"
                  && response.payload !== null
                  && "scanId" in response.payload
                  && typeof response.payload.scanId === "string"
                ) {
                  if (endedScans.has(response.payload.scanId)) {
                    for (const listener of messageListeners) {
                      listener(response);
                    }
                  } else {
                    pendingDone.set(response.payload.scanId, response);
                  }
                  return;
                }
                for (const listener of messageListeners) {
                  listener(response);
                }
              };
              if (
                message.type === "gloss.scan.chunk"
                && message.payload
                && "chunkId" in message.payload
                && typeof message.payload.scanId === "string"
                && typeof message.payload.chunkId === "string"
                && "sentences" in message.payload
                && Array.isArray(message.payload.sentences)
              ) {
                const acceptedTokens = message.payload.sentences.reduce((total: number, sentence: { tokens?: unknown[] }) => {
                  return total + (Array.isArray(sentence.tokens) ? sentence.tokens.length : 0);
                }, 0);
                if (Reflect.get(window, "__glossaSuppressChunkAck") !== true) {
                  emit(glossChunkAck(message.payload.scanId, message.payload.chunkId, acceptedTokens));
                }
                const responder = Reflect.get(window, "__glossaOnScan");
                if (typeof responder === "function") {
                  responder(message, emit);
                }
              }
              if (message.type === "gloss.scan.end" && message.payload?.scanId) {
                endedScans.add(message.payload.scanId);
                const done = pendingDone.get(message.payload.scanId);
                if (done) {
                  pendingDone.delete(message.payload.scanId);
                  for (const listener of messageListeners) {
                    listener(done);
                  }
                }
              }
            },
            disconnect() {
              if (disconnected) {
                return;
              }
              disconnected = true;
              const disconnects = Reflect.get(window, "__glossaDisconnects") as number;
              Reflect.set(window, "__glossaDisconnects", disconnects + 1);
              for (const listener of disconnectListeners) {
                listener();
              }
            }
          };
          Reflect.set(window, "__disconnectLatestGlossPort", () => port.disconnect());
          return port;
        },
        sendMessage(message: { type: string; requestId: string; source: "content-script" }, callback?: (response: unknown) => void) {
          sent.push(message);
          const override = Reflect.get(window, "__glossaOnSendMessage");
          if (typeof override === "function") {
            const result = override(message, callback);
            if (result !== undefined) {
              return result;
            }
          }
          const response = message.type === "reading.prepare"
            ? { type: "reading.prepared", version: 1, requestId: message.requestId, source: "service-worker",
                target: message.source, createdAt: Date.now(), payload: { words: [] } }
            : message.type === "settings.get"
            ? {
              type: "settings.response",
              version: 1,
              requestId: message.requestId,
              source: "service-worker",
              target: message.source,
              createdAt: Date.now(),
              payload: { settings: Reflect.get(window, "__glossaRuntimeSettings") }
            }
            : {
              type: "word.clicked.ok",
              version: 1,
              requestId: message.requestId,
              source: "service-worker",
              target: message.source,
              createdAt: Date.now(),
              payload: { noteId: 7 }
            };
          callback?.(response);
          return Promise.resolve(response);
        }
      }
    });
  }, runtimeSettings);
}

function completeRuntimeSettings(settings: RuntimeSettings): GlossaSettings {
  return {
    ...DEFAULT_SETTINGS,
    ...settings,
    appearance: {
      ...DEFAULT_SETTINGS.appearance,
      ...(settings.appearance ?? {})
    },
    prompts: {
      ...DEFAULT_SETTINGS.prompts,
      ...(settings.prompts ?? {})
    },
    ai: {
      ...DEFAULT_SETTINGS.ai,
      ...(settings.ai ?? {})
    },
    anki: {
      ...DEFAULT_SETTINGS.anki,
      ...(settings.anki ?? {})
    }
  };
}

test.describe('annotation interactions', () => {
  test.use({ hasTouch: true });
for (const viewportWidth of [1440, 390, 320]) {
  test(`content bundle expands glosses and preserves host links at ${viewportWidth}px`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width: viewportWidth, height: 900 });
    await page.route('https://reading.test/**', route => route.fulfill({ contentType: 'text/html', body: '<html><body></body></html>' }));
    await page.goto('https://reading.test/');
    await page.setContent(`<style>body{margin:18px;background:${viewportWidth === 390 ? '#20221f;color:#faf8f1' : '#faf8f1;color:#171814'};font:18px/1.8 Georgia}a{color:#1462c4;text-decoration:underline;text-decoration-color:#1462c4;text-decoration-thickness:2px}p{max-width:680px}</style><main><h1>Reading context</h1><p id="target"><a id="host-link" href="#destination">Obscure archive</a> remains uncertain. Elaborate resilience enhances comprehension through contextual interpretation.</p><button id="outside">网页操作</button></main>`);
    const source = await page.locator('#target').textContent();
    await installChromeRuntime(page, { shortcutKey: 'Alt', translateShortcutKey: 'Ctrl+Shift+G', autoTranslateEnabled: true, knownWordList: 'junior-high' });
    await page.evaluate(() => {
      Reflect.set(window, '__glossaOnScan', (message: { payload: { scanId: string; sentences: Array<{ tokens: Array<{ id: string; surface: string }> }> } }, emit: (response: unknown) => void) => {
        const tokenResponse = Reflect.get(window, 'glossToken') as (scanId: string, id: string, status: string, item?: unknown) => unknown;
        const done = Reflect.get(window, 'glossDone') as (scanId: string) => unknown;
        for (const token of message.payload.sentences.flatMap(sentence => sentence.tokens)) {
          emit(tokenResponse(message.payload.scanId, token.id, 'ready', { tokenId: token.id, targetText: token.surface, display: token.surface.toLowerCase() === 'archive' ? '将重要历史记录与相关研究资料完整归档以便后续检索和长期保存' : token.surface.toLowerCase() === 'resilience' ? '理解依赖具体语境' : '语境释义' }));
        }
        emit(done(message.payload.scanId));
      });
      let attempts = 0;
      Reflect.set(window, '__glossaOnSendMessage', (message: { type: string; requestId: string; source: string }, callback?: (response: unknown) => void) => {
        if (message.type !== 'word.clicked') return undefined;
        attempts++;
        const response = { type: attempts === 3 ? 'word.clicked.ok' : 'error', version: 1, requestId: message.requestId, source: 'service-worker', target: message.source, createdAt: Date.now(), payload: attempts === 3 ? { noteId: 11 } : { reason: attempts === 1 ? 'network' : 'outcome-unknown', message: 'Anki request failed', service: 'anki' } };
        callback?.(response);
        return Promise.resolve(response);
      });
    });
    await page.addScriptTag({ type: 'module', path: resolve('dist/content.js') });
    const archive = page.locator('[data-glossa-token][data-glossa-surface="archive"]');
    const label = archive.locator('[data-glossa-token-label]');
    await expect(label).toHaveAttribute('role', 'button');
    // The same definition may fit one font and wrap another. Only clipped
    // labels have a disclosure in this fixture, which has no alternate senses.
    await expect.poll(() => page.locator('[data-glossa-token-label]').evaluateAll(labels =>
      labels.filter(label => (label.scrollWidth > label.clientWidth) !== !!label.closest('[data-glossa-expandable]')).length
    )).toBe(0);
    await expect(page.locator('[data-glossa-surface=Obscure]')).not.toHaveAttribute('data-glossa-expandable');
    await expect(page.locator('[data-glossa-token-label][tabindex="0"]')).toHaveCount(1);
    expect(await page.locator('#target').textContent()).toBe(source);
    expect(await archive.locator('[data-glossa-token-surface]').evaluate(node => getComputedStyle(node).textDecorationLine)).toBe('underline');
    expect(await page.locator('#host-link').evaluate(node => getComputedStyle(node).textDecorationColor)).toBe('rgb(20, 98, 196)');
    await label.focus();
    await page.keyboard.press('Enter');
    const expanded = page.locator('[data-glossa-expanded-gloss]');
    await expect(expanded).toContainText('将重要历史记录与相关研究资料完整归档以便后续检索和长期保存');
    if (viewportWidth === 390) await expect(expanded).toHaveCSS("color-scheme", "dark");
    if (viewportWidth <= 390) {
      const rect = await expanded.boundingBox();
      const target = await archive.boundingBox();
      expect(rect!.y).toBeGreaterThan(target!.y + target!.height);
      expect(rect!.y + rect!.height).toBeLessThanOrEqual(900);
    }
    await expect(label).toHaveAttribute('aria-expanded', 'true');
    await expect(label).toHaveCSS('opacity', '1');
    await page.screenshot({ path: testInfo.outputPath(`reading-long-${viewportWidth}.png`) });
    await page.keyboard.press('Escape');
    await expect(expanded).toHaveCount(0);
    await expect(label).toBeFocused();
    await label.tap();
    await expect(expanded).toBeVisible();
    await page.getByRole('button', { name: '关闭释义' }).click();
    expect((await sentMessageTypes(page)).filter(type => type === 'word.clicked')).toHaveLength(0);
    for (const [word, symbol] of [['Obscure', '×'], ['archive', '?'], ['uncertain', '✓']]) {
      await page.keyboard.down('Alt');
      await clickWord(page, '#target', word!);
      await page.keyboard.up('Alt');
      await expect(page.locator(`[data-glossa-token][data-glossa-surface="${word}"] [data-glossa-token-label]`)).toHaveAttribute('data-glossa-visual', new RegExp(`^${symbol === '?' ? '\\?' : symbol} `));
    }
    expect(await page.locator('#target').textContent()).toBe(source);
    await page.waitForTimeout(200);
    await page.screenshot({ path: testInfo.outputPath(`reading-feedback-${viewportWidth}.png`) });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await label.click();
    await expect(expanded).toBeVisible();
    if (viewportWidth === 1440) {
      const responsiveGloss = page.locator('[data-glossa-surface=resilience]');
      const responsiveLabel = responsiveGloss.locator('[data-glossa-token-label]');
      await expect(responsiveGloss).toHaveAttribute('data-glossa-expandable', 'true');
      await responsiveGloss.evaluate(node => {
        // A wide source makes the viewport, rather than the source width,
        // the limiting factor for this label.
        node.parentElement!.style.fontSize = '52px';
        (node as HTMLElement).style.setProperty('--glossa-font-size', '20px');
      });
      await expect(responsiveGloss).not.toHaveAttribute('data-glossa-expandable');
      await page.setViewportSize({ width: 320, height: 900 });
      await expect(responsiveGloss).toHaveAttribute('data-glossa-expandable', 'true');
      await responsiveGloss.evaluate(node => (node as HTMLElement).style.setProperty('--glossa-font-size', '10px'));
      await expect(responsiveGloss).not.toHaveAttribute('data-glossa-expandable');
      await expect(responsiveLabel).toHaveAttribute('role', 'button');
      await responsiveGloss.evaluate(node => (node as HTMLElement).style.setProperty('--glossa-font-size', '20px'));
      await expect(responsiveGloss).toHaveAttribute('data-glossa-expandable', 'true');
      await page.setViewportSize({ width: 1440, height: 900 });
      await expect(responsiveGloss).not.toHaveAttribute('data-glossa-expandable');
      await archive.locator('[data-glossa-token-surface]').click();
      await expect.poll(() => page.evaluate(() => location.hash)).toBe('#destination');
      await page.evaluate(() => { history.pushState({}, '', '/next'); window.dispatchEvent(new Event('scroll')); });
      await expect(expanded).toHaveCount(0);
    } else if (viewportWidth === 390) {
      await page.locator('#outside').click();
      await pressTranslationShortcut(page);
      await expect(expanded).toHaveCount(0);
      await expect(page.locator('[data-glossa-token]')).toHaveCount(0);
      await expect(page.locator('#outside')).toBeFocused();
      expect(await page.locator('#target').textContent()).toBe(source);
    } else {
      await page.locator('#target').evaluate(node => { node.textContent = 'The source paragraph was replaced.'; });
      await expect(expanded).toHaveCount(0);
    }
  });
}

});

async function installReadingPage(page: Page, html: string): Promise<void> {
  await page.setContent(`<!doctype html><meta charset="utf-8"><style>
    body { margin: 0; font: 16px/1.6 Georgia; } p { margin: 0; }
  </style>${html}`);
  await installChromeRuntime(page, { autoTranslateEnabled: true, translateShortcutKey: "Ctrl+Shift+G" });
  await installTraceCapture(page);
  await page.evaluate(() => {
    type Chunk = { payload: { scanId: string; sentences: { tokens: { id: string; surface: string }[] }[] } };
    Reflect.set(window, "__glossaOnScan", ({ payload }: Chunk, emit: (response: unknown) => void) => {
      const token = Reflect.get(window, "glossToken") as (...args: unknown[]) => unknown;
      const done = Reflect.get(window, "glossDone") as (id: string) => unknown;
      for (const item of payload.sentences.flatMap(sentence => sentence.tokens)) {
        emit(token(payload.scanId, item.id, "ready", { tokenId: item.id, targetText: item.surface, display: "释义" }));
      }
      emit(done(payload.scanId));
    });
  });
  await page.addScriptTag({ type: "module", path: resolve("dist/content.js") });
}

test("ignores decorative animations and keeps visible repeated lemmas sparse through rescans", async ({ page }) => {
  await installReadingPage(page, `
    <style>body { height: 200vh }</style><aside><i id="spinner"></i></aside>
    <article><p>We found a lantern again.</p><p>We found a lantern again.</p></article>
    <p id="next" style="display:none">An unusual amphibian is here.</p>
  `);
  const lanterns = page.locator('[data-glossa-surface="lantern"]');
  await expect(lanterns).toHaveCount(1);
  const scans = () => page.evaluate(() =>
    (Reflect.get(window, "__glossaTraceEvents") as { operation: string }[]).filter(t => t.operation === "content.scan").length);
  await expect.poll(scans).toBeGreaterThan(0);
  const before = await scans();
  await page.evaluate(async () => {
    const spinner = document.getElementById("spinner")!;
    for (let i = 0; i < 12; i++) {
      spinner.style.transform = "rotate(" + i + "deg)";
      spinner.classList.toggle("active");
      await new Promise(requestAnimationFrame);
    }
  });
  expect(await scans()).toBe(before);
  await page.locator("#next").evaluate(node => { node.style.display = "block"; });
  await expect(page.locator('[data-glossa-surface="amphibian"]')).toBeVisible();
  await expect(lanterns).toHaveCount(1);
  await page.evaluate(() => window.scrollBy(0, 4));
  await expect.poll(scans).toBeGreaterThan(before + 1);
  await expect(lanterns).toHaveCount(1);
});

test("does not request hidden words again until their sentence or reading session changes", async ({ page }) => {
  await page.setContent("<style>body { height: 200vh }</style><p>The quizzical is in the <em>house</em>.</p>");
  await installChromeRuntime(page, { autoTranslateEnabled: true, translateShortcutKey: "Alt+G" });
  await installTraceCapture(page);
  await page.evaluate(() => {
    type Chunk = { payload: { scanId: string; sentences: { tokens: { id: string }[] }[] } };
    Reflect.set(window, "__glossaOnScan", ({ payload }: Chunk, emit: (value: unknown) => void) => {
      for (const item of payload.sentences.flatMap(sentence => sentence.tokens)) {
        emit(Reflect.get(window, "glossToken")(payload.scanId, item.id, "hidden"));
      }
      emit(Reflect.get(window, "glossDone")(payload.scanId));
    });
  });
  await page.addScriptTag({ type: "module", path: resolve("dist/content.js") });
  const requests = () => page.evaluate(() => {
    type Chunk = { type: string; payload: { sentences: { tokens: { surface: string }[] }[] } };
    return (Reflect.get(window, "__glossaMessages") as Chunk[]).filter(message => message.type === "gloss.scan.chunk")
      .flatMap(message => message.payload.sentences.flatMap(sentence => sentence.tokens))
      .filter(token => token.surface === "quizzical").length;
  });
  await expect.poll(requests).toBe(1);
  await page.evaluate(() => window.scrollBy(0, 4));
  await page.waitForFunction(() => (Reflect.get(window, "__glossaTraceEvents") as { operation: string }[])
    .filter(t => t.operation === "content.scan").length > 1);
  expect(await requests()).toBe(1);
  await page.locator("em").evaluate(node => { node.textContent = "room"; });
  await expect.poll(requests).toBe(2);
  await page.keyboard.press("Alt+g");
  await page.keyboard.press("Alt+g");
  await expect.poll(requests).toBe(3);
});

test("long articles revisit only visible text and preserve earlier glosses after a deep jump", async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 480 });
  const paragraphs = Array.from({ length: 4000 }, (_, i) =>
    `<p style="height:90px">The <em>archive${letters(i)}</em> is in the room.</p>`).join("");
  await installReadingPage(page, `<article>${paragraphs}</article>`);
  const first = page.locator("p").first().locator("em [data-glossa-token]");
  await expect(first).toHaveCount(1);
  await page.waitForFunction(() => (Reflect.get(window, "__glossaTraceEvents") as { operation: string }[]).some(e => e.operation === "content.scan"));
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  await expect(page.locator("p").last().locator("em [data-glossa-token]")).toHaveCount(1);
  await expect(first).toHaveCount(1);
  const scans = await page.evaluate(() => {
    const events = Reflect.get(window, "__glossaTraceEvents") as { operation: string; details: { scannedTextNodes: number } }[];
    return events.filter(e => e.operation === "content.scan").map(e => e.details.scannedTextNodes);
  });
  expect(scans.length).toBeGreaterThan(1);
  expect(Math.max(...scans)).toBeLessThan(60);
  expect(await page.locator("p").nth(2900).locator("[data-glossa-token]").count()).toBe(0);
});

test("reveals collapsed text, rescans on resize, and leaves editor shortcuts alone", async ({ page }) => {
  await page.setViewportSize({ width: 690, height: 480 });
  await installReadingPage(page, `
    <style>@media (max-width: 700px) { #wide { display: none } }</style>
    <article>
      <details><summary>Examples</summary><p id="fold">The quizzical expression.</p></details>
      <p id="wide">A wider illustration.</p>
      <section id="private" contenteditable="plaintext-only">Never translate drafts.</section>
      <div role="textbox" tabindex="0">A private editor.</div>
      <nav>Interactive navigation.</nav>
      <p id="plain">Start reading here.</p>
    </article>`);
  await expect(page.locator("#plain [data-glossa-token]").first()).toBeVisible();
  await expect(page.locator("#fold [data-glossa-token],#wide [data-glossa-token],#private [data-glossa-token],nav [data-glossa-token]")).toHaveCount(0);
  for (const selector of ["#private", "[role=textbox]"]) {
    await page.locator(selector).focus();
    await pressTranslationShortcut(page);
    await page.keyboard.down("Alt");
    await expect(page.locator("html")).not.toHaveAttribute("data-glossa-selecting", "true");
    await page.keyboard.up("Alt");
  }
  await expect(page.locator("#plain [data-glossa-token]").first()).toBeVisible();
  await page.locator("summary").click();
  await expect(page.locator("#fold [data-glossa-surface=quizzical]")).toBeVisible();
  await page.setViewportSize({ width: 920, height: 480 });
  await expect(page.locator("#wide [data-glossa-surface=wider]")).toBeVisible();
  await page.locator("#private").evaluate(element => element.removeAttribute("contenteditable"));
  await expect(page.locator("#private [data-glossa-surface=drafts]")).toBeVisible();
});

test("keeps pace with a continuously changing feed and reused rows", async ({ page }) => {
  await installReadingPage(page, '<div id="ticker" aria-hidden="true"></div><article><p>Original paragraph here.</p></article>');
  await expect(page.locator("[data-glossa-surface=Original]")).toBeVisible();
  await page.evaluate(() => {
    const ticker = document.querySelector("#ticker")!;
    const timer = setInterval(() => { ticker.textContent = String(performance.now()); }, 20);
    Reflect.set(window, "__ticker", timer);
    document.querySelector("article p")!.textContent = "Replacement narrative here.";
  });
  await expect(page.locator("[data-glossa-surface=Replacement]")).toBeVisible();
  await expect(page.locator("[data-glossa-surface=Original]")).toHaveCount(0);
  await page.evaluate(() => clearInterval(Reflect.get(window, "__ticker") as number));
  await pressTranslationShortcut(page);
  await expect(page.locator("article")).toHaveText("Replacement narrative here.");
  await expect(page.locator("article [data-glossa-token]")).toHaveCount(0);
});

test("preserves article text, type and structure inside a dark site with aggressive span styles", async ({ page }) => {
  const sentence = "We archive remarkable stories.";
  await installReadingPage(page, `<style>
    body { background: #18191e; color: #fafafa; }
    article span, article button, article ruby { display: none !important; }
    article p { font: italic 22px/2 Georgia; letter-spacing: .2px; }
    .flex { display: flex; gap: 12px }
    .grid { display: grid; grid-template-columns: 1fr 1fr; }
    .clip { width: 110px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  </style><article>
    <section class="flex" id="direct">Interdependent components.</section>
    <section class="grid"><p>${sentence}</p><div class="clip">Intentionally clipped title</div></section>
    <code>import framework from "dictionary"</code>
  </article>`);
  const word = page.locator('article p [data-glossa-surface="archive"]');
  await expect(word).toBeVisible();
  await expect(word.locator("[data-glossa-token-surface]")).toHaveCSS("font-style", "italic");
  await expect(word.locator("[data-glossa-token-surface]")).toHaveCSS("color", "rgb(250, 250, 250)");
  await expect(word.locator("[data-glossa-token-label]")).toHaveCSS("font-style", "normal");
  await expect(page.locator("#direct [data-glossa-token],.clip [data-glossa-token],code [data-glossa-token]")).toHaveCount(0);
  expect(await page.locator("article p").evaluate(node => {
    const selection = window.getSelection()!;
    selection.selectAllChildren(node);
    return selection.toString();
  })).toBe(sentence);
  await page.emulateMedia({ media: "print" });
  await expect(word.locator("[data-glossa-token-label]")).toBeHidden();
  await page.emulateMedia({ media: "screen" });
  await expect(word.locator("[data-glossa-token-label]")).toBeVisible();
  await page.locator("article p").evaluate(element => element.setAttribute("contenteditable", "true"));
  await expect(page.locator("article p [data-glossa-token]")).toHaveCount(0);
  await expect(page.locator("article p")).toHaveText(sentence);
});

test("a single chapter-sized text node keeps complete words and sentence offsets through deep scrolling", async ({ page }) => {
  const size = 8192;
  const line = (i: number) => "The quasar" + letters(i) + " is in the room.";
  const chapter = Array.from({ length: size }, (_, index) => line(index)).join("\n");
  await page.evaluate(() => {
    const original = Range.prototype.getClientRects;
    let reads = 0;
    Range.prototype.getClientRects = function () {
      Reflect.set(window, "rangeReads", ++reads);
      return original.call(this);
    };
  });
  await installReadingPage(page, `<article><p id="reader" style="white-space:pre-wrap;overflow:auto;
    width:540px;height:270px;line-height:36px">${chapter}</p></article>`);
  const reader = page.locator("#reader");
  const label = (i: number) => reader.locator('[data-glossa-surface="quasar' + letters(i) + '"]');
  await expect(label(0)).toBeVisible();
  await expect(label(4097)).toHaveCount(0);
  await reader.evaluate(node => { node.scrollTop = node.scrollHeight / 2; });
  await expect(label(4099)).toBeVisible();
  await reader.evaluate(node => { node.scrollTop = node.scrollHeight; });
  await expect(label(size - 1)).toBeVisible();
  await expect(label(1000)).toHaveCount(0);
  expect(await reader.textContent()).toBe(chapter);
  const { sentences, reads } = await page.evaluate(() => {
    type Chunk = { type: string; payload: { sentences: { text: string; tokens: { surface: string; startOffset: number; endOffset: number }[] }[] } };
    const messages = Reflect.get(window, "__glossaMessages") as Chunk[];
    return {
      reads: Reflect.get(window, "rangeReads") as number,
      sentences: messages.filter(item => item.type === "gloss.scan.chunk").flatMap(item => item.payload.sentences)
    };
  });
  expect(reads).toBeLessThan(800);
  expect(sentences.length).toBeGreaterThan(12);
  for (const sentence of sentences) {
    expect(sentence.text).toMatch(/^The quasar[a-z]+ is in the room\.$/);
    for (const token of sentence.tokens) expect(sentence.text.slice(token.startOffset, token.endOffset)).toBe(token.surface);
  }
  await page.keyboard.press("Control+Shift+g");
  await expect(reader.locator("glossa-word")).toHaveCount(0);
  expect(await reader.evaluate(node => node.childNodes.length)).toBe(1);
  expect(await reader.textContent()).toBe(chapter);
});

test("keeps private addresses out of gloss requests and the selected card without editing page text", async ({ page }) => {
  const expected = "Dr. Kim asked … to visit … for assistance.";
  await installReadingPage(page, `
    <p>Earlier news. Dr. Kim asked someone@<span>private</span>.test to visit https://site.test/<em>account</em>?key=secret for <b>assistance</b>. Later news.</p>
  `);
  const source = page.locator("p");
  const text = await source.textContent();
  const word = source.locator("[data-glossa-surface=assistance]");
  await expect(word).toHaveAttribute("data-glossa-status", "ready");
  await expect(source.locator("span glossa-word,em glossa-word")).toHaveCount(0);
  await page.keyboard.down("Alt");
  try {
    await page.locator("p span").click();
    await page.locator("p em").click();
    await word.locator("glossa-source").click();
  } finally {
    await page.keyboard.up("Alt");
  }
  await expect(word).toHaveAttribute("data-glossa-feedback", "card-success");
  const result = await page.evaluate(() => {
    type Token = { startOffset: number; endOffset: number; surface: string };
    type Message = { type: string; payload: { sentences: Array<{ text: string }>; sentence: string; token: Token } };
    const messages = Reflect.get(window, "__glossaMessages") as Message[];
    return {
      texts: messages.filter(item => item.type === "gloss.scan.chunk").flatMap(item => item.payload.sentences.map(s => s.text)),
      cards: messages.filter(item => item.type === "word.clicked").map(item => item.payload)
    };
  });
  expect(result.texts).toContain(expected);
  expect(result.cards).toHaveLength(1);
  expect(result.cards[0]!.sentence).toBe(expected);
  const { startOffset, endOffset } = result.cards[0]!.token;
  expect(expected.slice(startOffset, endOffset)).toBe("assistance");
  expect(JSON.stringify(result)).not.toMatch(/someone|private|account|secret|site\.test/);
  expect(await source.textContent()).toBe(text);
});

test("sleeping pages do no mutation work and honor a shortcut edited during a local settings read", async ({ page }) => {
  await page.setContent('<main><p>The distant lighthouse shines.</p><i>0</i></main>');
  await installChromeRuntime(page, { autoTranslateEnabled: false, translateShortcutKey: "Alt+g" });
  await page.evaluate(() => {
    const NativeObserver = window.MutationObserver;
    let count = 0;
    window.MutationObserver = class extends NativeObserver {
      constructor(callback: MutationCallback) {
        super((records, observer) => {
          count += records.length;
          callback(records, observer);
        });
      }
    };
    Reflect.set(window, "exercisePage", async () => {
      const timer = document.querySelector("i")!;
      count = 0;
      for (let index = 0; index < 100; index++) {
        timer.firstChild!.nodeValue = String(index);
        timer.style.transform = "rotate(" + index + "deg)";
        await Promise.resolve();
      }
      return count;
    });
    Reflect.set(chrome.storage, "local", {
      get(_key: string, callback: (data: unknown) => void) {
        const settings = Reflect.get(window, "__glossaRuntimeSettings");
        Reflect.set(window, "finishReadingSettings", () => callback({ settings }));
      }
    });
  });
  await page.addScriptTag({ type: "module", path: resolve("dist/content.js") });
  await page.waitForFunction(() => !!Reflect.get(window, "finishReadingSettings"));
  await page.evaluate(() => {
    const update = Reflect.get(window, "__glossaChangeSettings");
    update({ ...Reflect.get(window, "__glossaRuntimeSettings"), translateShortcutKey: "Ctrl+Shift+G" });
    Reflect.get(window, "finishReadingSettings")();
  });
  await expect(page.locator("#glossa-overlay")).toBeAttached();
  const updateCounter = () => page.evaluate(() => Reflect.get(window, "exercisePage")() as Promise<number>);
  expect(await updateCounter()).toBe(0);
  await page.keyboard.press("Alt+g");
  expect(await sentMessageTypes(page)).toEqual([]);
  await page.keyboard.press("Control+Shift+g");
  await expect.poll(() => sentMessageTypes(page)).toContain("gloss.scan.chunk");
  expect(await updateCounter()).toBeGreaterThan(0);
  await page.keyboard.press("Control+Shift+g");
  await expect(page.locator("glossa-word")).toHaveCount(0);
  expect(await updateCounter()).toBe(0);
});

for (const scroller of ["page", "column"]) {
  test(`toggling a long chapter preserves the word in view in the ${scroller} and yields to manual scrolling`, async ({ page }) => {
    await page.setViewportSize({ width: 630, height: 630 });
    const chapter = Array.from({ length: 150 }, (_, i) =>
      "The quasar" + String.fromCharCode(97 + Math.floor(i / 26), 97 + i % 26) + " is high in the sky."
    ).join(" ");
    await installReadingPage(page, `<style>
      body { margin: 0 auto; max-width: 340px; font: 18px/1.4 Georgia; }
      section { ${scroller === "column" ? "margin-top:108px; height:360px; overflow:auto; overflow-anchor:none" : ""} }
    </style><section>${chapter}</section>`);
    const wrapper = page.locator("glossa-word");
    const owner = page.locator(scroller === "page" ? "html" : "section");
    await expect(wrapper.first()).toBeAttached();
    const near = () => wrapper.evaluateAll(words => words.map(word => ({
      key: word.getAttribute("data-glossa-surface")!,
      y: word.querySelector("glossa-source")!.getBoundingClientRect().top
    })).sort((a, b) => Math.abs(a.y - 210) - Math.abs(b.y - 210))[0]);
    for (let step = 0; step < 4; step++) {
      await owner.evaluate(el => el.scrollBy(0, el.clientHeight * .78));
      await expect.poll(async () => Math.abs((await near())!.y - 210)).toBeLessThan(36);
    }
    const { key, y } = (await near())!;
    await page.keyboard.press("Control+Shift+g");
    await expect(wrapper).toHaveCount(0);
    const closedY = await page.locator("section").evaluate((section, word) => {
      const node = section.firstChild!;
      const start = node.textContent!.indexOf(word);
      const range = document.createRange();
      range.setStart(node, start);
      range.setEnd(node, start + word.length);
      return range.getBoundingClientRect().top;
    }, key);
    expect(Math.abs(closedY - y)).toBeLessThan(25);
    await page.keyboard.press("Control+Shift+g");
    const anchor = page.locator(`[data-glossa-surface="${key}"] glossa-source`);
    await expect(anchor).toBeAttached();
    await expect.poll(async () => Math.abs((await anchor.boundingBox())!.y - y)).toBeLessThan(25);

    await page.keyboard.press("Control+Shift+g");
    await expect(wrapper).toHaveCount(0);
    // Scroll after markup was inserted but before the next animation frame.
    await owner.evaluate(el => {
      const change = new MutationObserver(() => {
        if (!el.querySelector("glossa-word")) return;
        change.disconnect();
        el.scrollTop = 450;
      });
      change.observe(el, { subtree: true, childList: true });
    });
    await page.keyboard.press("Control+Shift+g");
    await expect(wrapper.first()).toBeAttached();
    expect(await owner.evaluate(async el => {
      await new Promise(requestAnimationFrame);
      await new Promise(requestAnimationFrame);
      return el.scrollTop;
    })).toBe(450);
  });
}
