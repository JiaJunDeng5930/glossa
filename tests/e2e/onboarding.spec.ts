import { expect, test } from "@playwright/test";
import { resolve } from "node:path";

import { installUiRuntime, loadUiPage } from "../helpers/uiPage";
import { DEFAULT_SETTINGS } from "../../src/shared/types";

test("onboarding uses stable step identities and only saves edited setup fields", async ({ page }) => {
  await loadUiPage(page, "onboarding");
  await installUiRuntime(page);
  await page.addScriptTag({ path: resolve("dist/onboarding.js"), type: "module" });

  await expect(page.locator("[data-step]:not([hidden])")).toHaveAttribute("data-step", "smart");
  await page.locator("#continue").click();
  await page.locator("#continue").click();
  await page.locator("#continue").click();
  expect(await page.evaluate(() => {
    const requests = (Reflect.get(window, "__glossaUiFixture") as { requests: Array<{ type: string }> }).requests;
    return requests.some((request) => request.type === "settings.patch");
  })).toBe(false);

  await expect(page.locator("[data-step]:not([hidden])")).toHaveAttribute("data-step", "word-list");
  await page.locator("select[name=knownWordList]").selectOption("senior-high");
  await page.locator("#continue").click();
  await expect.poll(() => page.evaluate(() => (Reflect.get(window, "__glossaUiFixture") as { requests: Array<{ type: string }> }).requests.map((request) => request.type))).toContain("settings.patch");
  await expect(page.locator("[data-step]:not([hidden])")).toHaveAttribute("data-step", "appearance");
});

test("onboarding keeps the named-step progress and focus in sync", async ({ page }) => {
  await loadUiPage(page, "onboarding");
  await installUiRuntime(page, {
    settings: { ...DEFAULT_SETTINGS, ai: { ...DEFAULT_SETTINGS.ai, provider: "glossa-backend", endpoint: "https://ai.test" } }
  });
  await page.evaluate(() => {
    Reflect.set(window, "fetch", async () => new Response(JSON.stringify({ items: [] }), { status: 200, headers: { "content-type": "application/json" } }));
  });
  await page.addScriptTag({ path: resolve("dist/onboarding.js"), type: "module" });

  const steps = ["smart", "translation", "anki-click", "word-list", "appearance", "ai", "anki", "finish"];
  for (let index = 0; index < steps.length; index += 1) {
    await expect(page.locator("[data-step]:not([hidden])")).toHaveAttribute("data-step", steps[index]!);
    await expect(page.locator("[data-step]:not([hidden]) h1")).toBeFocused();
    await expect(page.locator("#progress")).toHaveText(`${index + 1} / 8`);
    const progress = await page.locator("#settings-form").evaluate((form) => getComputedStyle(form).getPropertyValue("--step-progress").trim());
    expect(Number(progress)).toBeCloseTo((index + 1) / steps.length);

    if (index === 5) {
      await page.locator("#test-ai").click();
      await expect(page.locator("#test-ai")).toHaveAttribute("data-state", "success");
    }
    if (index < steps.length - 1) {
      await page.locator(index === 6 ? "#skip-anki" : "#continue").click();
    }
  }
});

test("onboarding keeps the AI step gated by the current controller success", async ({ page }) => {
  await loadUiPage(page, "onboarding");
  await installUiRuntime(page);
  await page.addScriptTag({ path: resolve("dist/onboarding.js"), type: "module" });

  for (let index = 0; index < 5; index += 1) await page.locator("#continue").click();
  await expect(page.locator("[data-step]:not([hidden])")).toHaveAttribute("data-step", "ai");
  await page.locator("#continue").click();
  await expect(page.locator("[data-step]:not([hidden])")).toHaveAttribute("data-step", "ai");
  await expect(page.locator("#ai-status")).toHaveAttribute("data-state", "error");
});

test("onboarding serializes a step save and keeps the active step inert", async ({ page }) => {
  await loadUiPage(page, "onboarding");
  await installUiRuntime(page, { deferredTypes: ["settings.patch"] });
  await page.addScriptTag({ path: resolve("dist/onboarding.js"), type: "module" });

  for (let index = 0; index < 3; index += 1) await page.locator("#continue").click();
  await expect(page.locator("[data-step]:not([hidden])")).toHaveAttribute("data-step", "word-list");
  await page.locator("select[name=knownWordList]").selectOption("senior-high");
  await page.locator("#continue").evaluate((button) => {
    button.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    button.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  });
  await expect(page.locator("#continue")).toBeDisabled();
  await expect(page.locator("[data-step=word-list]")).toHaveJSProperty("inert", true);
  await page.evaluate(() => (Reflect.get(window, "__glossaUiFixture") as { release(type: string): void }).release("settings.patch"));
  await expect(page.locator("[data-step]:not([hidden])")).toHaveAttribute("data-step", "appearance");
});

test("onboarding keeps a failed step save retryable", async ({ page }) => {
  await loadUiPage(page, "onboarding");
  await installUiRuntime(page, { failOnceTypes: ["settings.patch"] });
  await page.addScriptTag({ path: resolve("dist/onboarding.js"), type: "module" });

  for (let index = 0; index < 3; index += 1) await page.locator("#continue").click();
  await page.locator("select[name=knownWordList]").selectOption("senior-high");
  await page.locator("#continue").click();
  await expect(page.locator("[data-step]:not([hidden])")).toHaveAttribute("data-step", "word-list");
  await expect(page.locator("#status")).toHaveText("设置保存失败，请重试");
  await expect(page.locator("#continue")).toBeEnabled();
  await page.locator("#continue").click();
  await expect(page.locator("[data-step]:not([hidden])")).toHaveAttribute("data-step", "appearance");
});

test("onboarding keeps the form inert until settings arrive", async ({ page }) => {
  await loadUiPage(page, "onboarding");
  await installUiRuntime(page, { deferredTypes: ["settings.get"] });
  await page.addScriptTag({ path: resolve("dist/onboarding.js"), type: "module" });

  await expect(page.locator("#settings-form")).toHaveJSProperty("inert", true);
  await expect(page.locator("#status")).toHaveText("正在加载设置…");
  await expect(page.locator("#status")).toHaveAttribute("data-state", "pending");
  await expect(page.locator("#continue")).toBeDisabled();
  await page.evaluate(() => (Reflect.get(window, "__glossaUiFixture") as { release(type: string): void }).release("settings.get"));
  await expect(page.locator("#settings-form")).toHaveJSProperty("inert", false);
  await expect(page.locator("#continue")).toBeEnabled();
});

test("onboarding exposes a retry after settings loading fails", async ({ page }) => {
  await loadUiPage(page, "onboarding");
  await installUiRuntime(page, { failOnceTypes: ["settings.get"] });
  await page.addScriptTag({ path: resolve("dist/onboarding.js"), type: "module" });

  await expect(page.locator("#status")).toHaveText("设置加载失败，请重试");
  await expect(page.locator("#retry-load")).toBeVisible();
  await expect(page.locator("#retry-load")).toBeEnabled();
  await expect(page.locator("#continue")).toBeDisabled();
  await page.locator("#retry-load").click();
  await expect(page.locator("#settings-form")).toHaveJSProperty("inert", false);
  await expect(page.locator("#retry-load")).toBeHidden();
  await expect(page.locator("#continue")).toBeEnabled();
});

test("onboarding keeps navigation reachable in a short viewport", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 420 });
  await loadUiPage(page, "onboarding");
  await installUiRuntime(page);
  await page.addScriptTag({ path: resolve("dist/onboarding.js"), type: "module" });

  for (let index = 0; index < 4; index += 1) await page.locator("#continue").click();
  await expect(page.locator("[data-step]:not([hidden])")).toHaveAttribute("data-step", "appearance");
  const viewport = await page.evaluate(() => {
    const footer = document.querySelector<HTMLElement>(".onboarding-footer")!.getBoundingClientRect();
    const button = document.querySelector<HTMLButtonElement>("#continue")!.getBoundingClientRect();
    const step = document.querySelector<HTMLElement>("[data-step=appearance]")!;
    return {
      footerTop: footer.top,
      footerBottom: footer.bottom,
      buttonBottom: button.bottom,
      viewportHeight: window.innerHeight,
      stepScrolls: step.scrollHeight > step.clientHeight
    };
  });
  expect(viewport.footerTop).toBeGreaterThanOrEqual(0);
  expect(viewport.buttonBottom).toBeLessThanOrEqual(viewport.viewportHeight);
  expect(viewport.footerBottom).toBeLessThanOrEqual(viewport.viewportHeight);
  expect(viewport.stepScrolls).toBe(true);
});

test("onboarding refreshes external Anki choices before saving the active non-Anki step", async ({ page }) => {
  await loadUiPage(page, "onboarding");
  await installUiRuntime(page);
  await page.addScriptTag({ path: resolve("dist/onboarding.js"), type: "module" });

  for (let index = 0; index < 3; index += 1) await page.locator("#continue").click();
  await expect(page.locator("[data-step]:not([hidden])")).toHaveAttribute("data-step", "word-list");
  await page.locator("select[name=knownWordList]").selectOption("senior-high");

  const external = {
    ...DEFAULT_SETTINGS,
    anki: { ...DEFAULT_SETTINGS.anki, deck: "External deck", modelName: "External model" }
  };
  const settingsGetsBefore = await page.evaluate(() => {
    const requests = (Reflect.get(window, "__glossaUiFixture") as { requests: Array<{ type: string }> }).requests;
    return requests.filter((request) => request.type === "settings.get").length;
  });
  await page.evaluate((next) => {
    (Reflect.get(window, "__glossaUiFixture") as { emitSettings(settings: typeof next): void }).emitSettings(next);
  }, external);
  await expect.poll(() => page.evaluate(() => {
    const requests = (Reflect.get(window, "__glossaUiFixture") as { requests: Array<{ type: string }> }).requests;
    return requests.filter((request) => request.type === "settings.get").length;
  })).toBe(settingsGetsBefore + 1);
  await expect(page.locator("select[name=ankiDeck]")).toHaveValue("External deck");
  await expect(page.locator("select[name=ankiModelName]")).toHaveValue("External model");
  await expect(page.locator("select[name=knownWordList]")).toHaveValue("senior-high");

  await page.locator("#continue").click();
  await expect(page.locator("[data-step]:not([hidden])")).toHaveAttribute("data-step", "appearance");
  const patch = await page.evaluate(() => {
    const requests = (Reflect.get(window, "__glossaUiFixture") as { requests: Array<{ type: string; payload: unknown }> }).requests;
    return requests.filter((request) => request.type === "settings.patch").at(-1)?.payload as { patch: Record<string, unknown> };
  });
  expect(patch.patch).toEqual({ knownWordList: "senior-high" });
});

test("onboarding locks verified AI settings while advancing", async ({ page }) => {
  await loadUiPage(page, "onboarding");
  await installUiRuntime(page, {
    deferredTypes: [],
    settings: { ...DEFAULT_SETTINGS, ai: { ...DEFAULT_SETTINGS.ai, provider: "glossa-backend", endpoint: "https://ai.test" } }
  });
  await page.evaluate(() => {
    Reflect.set(window, "fetch", async () => new Response(JSON.stringify({ items: [] }), { status: 200, headers: { "content-type": "application/json" } }));
  });
  await page.addScriptTag({ path: resolve("dist/onboarding.js"), type: "module" });

  for (let index = 0; index < 5; index += 1) await page.locator("#continue").click();
  await page.locator("input[name=modelVersion]").fill("gpt-onboarding-test");
  await page.locator("#test-ai").click();
  await expect(page.locator("#test-ai")).toHaveAttribute("data-state", "success");
  await page.evaluate(() => (Reflect.get(window, "__glossaUiFixture") as { setDeferred(type: string, deferred: boolean): void }).setDeferred("settings.patch", true));
  await page.locator("#continue").click();
  await expect(page.locator("#continue")).toBeDisabled();
  await expect(page.locator("[data-step=ai]")).toHaveJSProperty("inert", true);
  await page.evaluate(() => (Reflect.get(window, "__glossaUiFixture") as { release(type: string): void }).release("settings.patch"));
  await expect(page.locator("[data-step]:not([hidden])")).toHaveAttribute("data-step", "anki");
});

test("onboarding refresh can be started with an ordinary click after its endpoint changes", async ({ page }) => {
  await loadUiPage(page, "onboarding");
  await installUiRuntime(page, {
    deferredTypes: [],
    settings: { ...DEFAULT_SETTINGS, ai: { ...DEFAULT_SETTINGS.ai, provider: "glossa-backend", endpoint: "http://ai.test" } }
  });
  await page.evaluate(() => {
    const pendingA: Array<() => void> = [];
    Reflect.set(window, "__releaseOnboardingEndpointA", () => pendingA.shift()?.());
    Reflect.set(window, "fetch", async (url: string, init?: RequestInit) => {
      const request = JSON.parse(String(init?.body)) as { action: string; params?: { modelName?: string } };
      const action = request.action;
      const endpoint = url.includes("anki-a.test") ? "A" : "B";
      const respond = () => {
        const values: Record<string, unknown> = endpoint === "A"
          ? { version: 6, deckNames: ["Deck A"], modelNames: ["Model A"], modelFieldNames: ["Front", "Back"] }
          : { version: 6, deckNames: ["Deck B"], modelNames: ["Model B", "Broken B"], modelFieldNames: request.params?.modelName === "Broken B" ? ["Front"] : ["Front", "Back"] };
        return new Response(JSON.stringify({ result: values[action], error: null }), { status: 200, headers: { "content-type": "application/json" } });
      };
      if (endpoint === "A" && action === "version") return await new Promise<Response>((resolve) => pendingA.push(() => resolve(respond())));
      if (!url.includes("anki-")) return new Response(JSON.stringify({ items: [] }), { status: 200, headers: { "content-type": "application/json" } });
      return respond();
    });
  });
  await page.addScriptTag({ path: resolve("dist/onboarding.js"), type: "module" });

  for (let index = 0; index < 5; index += 1) await page.locator("#continue").click();
  await page.locator("#test-ai").click();
  await expect(page.locator("#ai-status")).toHaveAttribute("data-state", "success");
  await page.locator("#continue").click();
  await expect(page.locator("[data-step]:not([hidden])")).toHaveAttribute("data-step", "anki");
  await page.locator("input[name=ankiEndpoint]").fill("https://anki-a.test");
  await page.locator("#refresh-anki").click();
  await expect(page.locator("#refresh-anki")).toBeDisabled();
  await page.locator("input[name=ankiEndpoint]").fill("https://anki-b.test");
  await expect(page.locator("#refresh-anki")).toBeEnabled();
  await page.locator("#refresh-anki").click();
  await expect(page.locator("select[name=ankiDeck]")).toHaveValue("Deck B");
  await expect(page.locator("select[name=ankiModelName]")).toHaveValue("Model B");
  await expect(page.locator("select[name=ankiModelName] option")).toHaveCount(1);
  await page.evaluate(() => (Reflect.get(window, "__releaseOnboardingEndpointA") as () => void)());
  await expect(page.locator("select[name=ankiDeck]")).toHaveValue("Deck B");
  await expect(page.locator("#refresh-anki")).toBeEnabled();
});

test("the reading lesson respects the saved shortcut and quick start writes nothing", async ({ page }) => {
  await loadUiPage(page, "onboarding");
  await installUiRuntime(page, { settings: {
    ...DEFAULT_SETTINGS,
    translateShortcutKey: "Ctrl+Shift+K",
    translation: { mode: "dictionary", fallbackToLlm: false }
  } });
  await page.addScriptTag({ path: resolve("dist/onboarding.js"), type: "module" });
  const labels = page.locator("#opening [data-glossa-token-label]");
  await expect(labels).toHaveCount(4);
  await page.keyboard.press("Control+Shift+k");
  await expect(labels).toHaveCount(0);
  await page.getByRole("button", { name: "显示标注" }).click();
  await expect(labels.first()).toHaveAttribute("data-glossa-visual", "黄昏");
  await page.locator("#quick-start").click();
  await expect(page.locator("#finish-heading")).toBeFocused();
  await expect(page.locator("#summary-mode")).toHaveText("本地词典");
  await expect(page.locator(".summary kbd")).toHaveText("Ctrl + Shift + K");
  await page.locator("#back").click();
  await expect(page.locator("#smart-heading")).toBeFocused();
  await page.locator("#continue").click();
  await page.locator("#continue").click();
  await page.getByRole("button", { name: "steady" }).click();
  await expect(page.locator("#card-meaning")).toHaveText("稳定的");
  await page.getByRole("button", { name: "beam" }).click();
  await expect(page.locator("#card-meaning")).toHaveText("光束");
  const requests = await page.evaluate(() => (Reflect.get(window, "__glossaUiFixture") as { requests: { type: string }[] }).requests);
  expect(requests.map(request => request.type)).toEqual(["settings.get"]);
});

test("switching to local and skipping Anki discard unfinished service edits", async ({ page }) => {
  await loadUiPage(page, "onboarding");
  await installUiRuntime(page);
  await page.addScriptTag({ path: resolve("dist/onboarding.js"), type: "module" });
  for (let i = 0; i < 5; i++) await page.locator("#continue").click();
  await page.locator("input[name=aiEndpoint]").fill("invalid");
  await expect(page.locator("input[name=aiEndpoint]")).toHaveAttribute("aria-invalid", "true");
  await page.locator("select[name=translationMode]").selectOption("dictionary");
  await page.locator("#continue").click();
  await expect(page.locator("#anki-heading")).toBeFocused();
  await page.locator("input[name=ankiEndpoint]").fill("https://new.test");
  await page.locator("input[name=ankiRequestTimeoutSeconds]").fill("0");
  await page.locator("#skip-anki").click();
  await expect(page.locator("#finish-heading")).toBeFocused();
  await page.locator("#back").click();
  await expect(page.locator("[name=ankiEndpoint]")).toHaveValue(DEFAULT_SETTINGS.anki.endpoint);
  await expect(page.locator("[name=ankiRequestTimeoutSeconds]")).toHaveValue(String(DEFAULT_SETTINGS.anki.requestTimeoutMs / 1000));
  const requests = await page.evaluate(() => (Reflect.get(window, "__glossaUiFixture") as { requests: { type: string; payload: unknown }[] }).requests);
  expect(requests.filter(request => request.type === "settings.patch").map(request => request.payload)).toEqual([
    { patch: { translation: { mode: "dictionary" } } }
  ]);
});

test("all reading lessons fit at 320 pixels and show the real inline style", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 490 });
  await loadUiPage(page, "onboarding");
  await installUiRuntime(page, { settings: { ...DEFAULT_SETTINGS, translation: { mode: "dictionary", fallbackToLlm: false } } });
  await page.addScriptTag({ path: resolve("dist/onboarding.js"), type: "module" });
  for (let i = 1; i <= 8; i++) {
    const step = page.locator("[data-step]:not([hidden])");
    await expect(step.locator("h1")).toBeFocused();
    if (i === 5) {
      const size = page.locator("input[name=glossFontSize]");
      await size.fill("20");
      const gloss = page.locator("#gloss-preview [data-glossa-token-label]").first();
      await expect(gloss).toHaveCSS("font-size", "20px");
      await page.locator("#reset-appearance").click();
      await expect(gloss).toHaveCSS("font-size", DEFAULT_SETTINGS.appearance.fontSize + "px");
    }
    expect(await step.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await expect(page.locator("#continue")).toBeInViewport({ ratio: 1 });
    if (i < 8) await page.locator(i === 7 ? "#skip-anki" : "#continue").click();
  }
});

test("the opening sample is visible and its switch stays put in narrow and short windows", async ({ page }) => {
  await loadUiPage(page, "onboarding");
  await installUiRuntime(page, { settings: { ...DEFAULT_SETTINGS, translation: { mode: "dictionary", fallbackToLlm: false } } });
  await page.addScriptTag({ path: resolve("dist/onboarding.js"), type: "module" });
  const demo = page.locator("#opening");
  const toggle = page.locator("[data-sample=opening]");
  await expect(page.locator("#quick-start")).toBeEnabled();
  for (const [width, height] of [[320, 490], [320, 568], [390, 720], [680, 380], [960, 540], [1440, 900]] as const) {
    await page.setViewportSize({ width, height });
    await expect(demo).toBeInViewport({ ratio: 1 });
    await expect(toggle).toBeInViewport({ ratio: 1 });
    const before = (await toggle.boundingBox())!;
    await toggle.click();
    await expect(demo.locator("glossa-word")).toHaveCount(0);
    const after = (await toggle.boundingBox())!;
    expect(Math.abs(before.y - after.y)).toBeLessThanOrEqual(1);
    await toggle.click();
    await expect(demo.locator("glossa-label")).toHaveCount(4);
  }
});

test("an invalid appearance edit cannot overwrite another tab's unedited colors", async ({ page }) => {
  await loadUiPage(page, "onboarding");
  await installUiRuntime(page);
  await page.addScriptTag({ path: resolve("dist/onboarding.js"), type: "module" });
  for (let step = 0; step < 4; step++) await page.locator("#continue").click();
  await page.locator("[name=glossFontSize]").fill("0");
  await page.locator("[name=glossTextColor]").fill("#221133");
  await page.evaluate(settings => {
    const fixture = Reflect.get(window, "__glossaUiFixture") as { emitSettings(next: typeof settings): void };
    fixture.emitSettings({ ...settings, appearance: { ...settings.appearance, backgroundColor: "#ffaadd" } });
  }, DEFAULT_SETTINGS);
  await expect(page.locator("[name=glossBackgroundColor]")).toHaveValue("#ffaadd");
  await expect(page.locator("[name=glossFontSize]")).toHaveValue("0");
  await expect(page.locator("[name=glossTextColor]")).toHaveValue("#221133");
  await page.locator("[name=glossFontSize]").fill("16");
  await page.locator("#continue").click();
  await expect(page.locator("#ai-heading")).toBeFocused();
  const requests = await page.evaluate(() => (Reflect.get(window, "__glossaUiFixture") as { requests: { type: string; payload: unknown }[] }).requests);
  expect(requests.filter(request => request.type === "settings.patch").map(request => request.payload)).toEqual([
    { patch: { appearance: { fontSize: 16, textColor: "#221133" } } }
  ]);
});

test("short landscape windows keep the online disclosure visible throughout connection setup", async ({ page }) => {
  await page.setViewportSize({ width: 680, height: 380 });
  await loadUiPage(page, "onboarding");
  await installUiRuntime(page, { settings: { ...DEFAULT_SETTINGS, translation: { ...DEFAULT_SETTINGS.translation, mode: "dictionary" } } });
  await page.addScriptTag({ path: resolve("dist/onboarding.js"), type: "module" });
  for (let index = 0; index < 5; index++) await page.locator("#continue").click();
  const section = page.locator('[data-step="ai"]');
  const disclosure = section.getByText("在线翻译会把待查的单词和所在句子发给你选择的服务。");
  for (const [width, height] of [[680, 380], [960, 540], [1024, 600], [1366, 768]] as const) {
    await page.setViewportSize({ width, height });
    for (const mode of ["llm", "dictionary-jev"]) {
      const select = section.locator("select[name=translationMode]");
      await select.scrollIntoViewIfNeeded();
      await select.selectOption(mode);
      await expect(section.locator("#ai-heading")).toBeInViewport({ ratio: 1 });
      await expect(disclosure).toBeInViewport({ ratio: 1 });
      await section.locator(mode === "llm" ? "#test-ai" : "#test-jev").scrollIntoViewIfNeeded();
      await expect(disclosure).toBeInViewport({ ratio: 1 });
    }
  }
});

test("appearance editing keeps the live example and keyboard focus visible with the largest labels", async ({ page }) => {
  await loadUiPage(page, "onboarding");
  await installUiRuntime(page);
  await page.addScriptTag({ path: resolve("dist/onboarding.js"), type: "module" });
  for (let index = 0; index < 4; index++) await page.locator("#continue").click();
  const size = page.locator("input[name=glossFontSize]");
  await size.fill("24");
  for (const [width, height] of [[320, 568], [680, 380], [960, 540]] as const) {
    await page.setViewportSize({ width, height });
    await size.focus();
    await size.evaluate(input => input.scrollIntoView({ block: "center" }));
    for (let i = 0; i < 5; i++) await page.keyboard.press("Tab");
    await expect(page.locator("#gloss-background-opacity")).toBeFocused();
    await expect(page.locator("#gloss-preview")).toBeInViewport({ ratio: 1 });
    const labels = page.locator(".feedback-sample [data-glossa-token-label]");
    await expect(labels).toHaveCount(2);
    expect(await labels.evaluateAll(elements => elements.every(element => element.scrollWidth <= element.clientWidth))).toBe(true);
    for (let i = 0; i < 5; i++) {
      await page.keyboard.press("Shift+Tab");
      expect(await page.evaluate(() => {
        const field = document.activeElement!;
        const box = field.getBoundingClientRect();
        return field.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
      })).toBe(true);
    }
  }
});

test("Jev fallback fields track the checkbox even while the Jev address is incomplete", async ({ page }) => {
  await loadUiPage(page, "onboarding");
  await installUiRuntime(page, { settings: { ...DEFAULT_SETTINGS, translation: { mode: "dictionary-jev", fallbackToLlm: false } } });
  await page.addScriptTag({ path: resolve("dist/onboarding.js"), type: "module" });
  for (let index = 0; index < 5; index++) await page.locator("#continue").click();
  const endpoint = page.locator("[name=jevEndpoint]");
  const fallback = page.locator("[name=fallbackToLlm]");
  const ai = page.locator("[data-onboarding-llm-settings]");
  await endpoint.fill("incomplete");
  await fallback.check();
  await expect(ai).toBeVisible();
  await expect(endpoint).toHaveValue("incomplete");
  await fallback.uncheck();
  await expect(ai).toBeHidden();
  await page.locator("#continue").click();
  await expect(endpoint).toBeFocused();
});
