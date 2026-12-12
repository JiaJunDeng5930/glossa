import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

import { expect, test, type Page } from "@playwright/test";

import { KNOWN_WORD_LISTS } from "../../src/shared/knownWordLists";
import { createContentMessage, createOptionsMessage } from "../../src/shared/messages";
import { DEFAULT_SETTINGS } from "../../src/shared/types";
import { launchExtensionFixture, openExtensionOriginPage, sendExtensionMessage } from "../helpers/extensionFixture";

for (const direct of ["ok", "blocked", "stalled"] as const) {
  test(`reading uses the selected packaged words when the page request is ${direct}`, async () => {
    const fixture = await launchExtensionFixture({ sentence: "Will they abandon the ship when it has a leak near the crane?" });
    const { context, extensionOrigin, http, worker } = fixture;
    let release!: () => void;
    const stalled = new Promise<void>(resolve => { release = resolve; });
    try {
      await worker.evaluate(() => {
        const seen: unknown[] = [];
        Reflect.set(globalThis, "pageRequests", seen);
        chrome.runtime.onMessage.addListener(message => {
          if (message.source === "content-script") seen.push(message);
        });
      });
      const messages = () => worker.evaluate(() => Reflect.get(globalThis, "pageRequests") as { type: string; payload: unknown }[]);
      const page = await context.newPage();
      const files: string[] = [];
      await page.route("**/*", async route => {
        const url = route.request().url();
        if (!url.startsWith(extensionOrigin + "/assets/known-wordlists/")) return route.continue();
        files.push(url);
        if (direct === "ok") return route.continue();
        if (direct === "stalled") await stalled;
        await route.abort();
      });
      await page.goto(http.pageUrl);
      await expect(page.locator("#glossa-overlay")).toBeAttached();
      expect(files).toEqual([]);
      expect(await messages()).toEqual([]);

      await page.keyboard.press("Alt+g");
      const marked = (word: string) => page.locator(`[data-glossa-surface="${word}"]`);
      await expect(marked("crane")).toBeVisible();
      await expect(marked("abandon")).toBeVisible();
      await expect(marked("they")).toHaveCount(0);
      await expect(marked("has")).toHaveCount(0);
      expect(files).toEqual([extensionOrigin + "/" + KNOWN_WORD_LISTS[0].file]);
      const backups = async () => (await messages()).filter(entry => entry.type === "reading.wordList").map(entry => entry.payload);
      expect(await backups()).toEqual(direct === "ok" ? [] : [{ listId: "junior-high" }]);

      const controls = await openExtensionOriginPage(context, extensionOrigin);
      await sendExtensionMessage(controls, createOptionsMessage("settings.patch", { patch: { knownWordList: "senior-high" } }));
      await expect(marked("abandon")).toHaveCount(0);
      await expect(marked("crane")).toBeVisible();
      await expect(marked("they")).toHaveCount(0);
      await expect(marked("has")).toHaveCount(0);
      expect(await backups()).toEqual(direct === "ok" ? [] : [{ listId: "junior-high" }, { listId: "senior-high" }]);
      expect(http.requests.glossRequests).toEqual([]);

      if (direct === "blocked") {
        for (const { id, file } of KNOWN_WORD_LISTS) {
          const response = await sendExtensionMessage(controls, createContentMessage("reading.wordList", { listId: id }));
          expect(response).toMatchObject({ type: "reading.wordList.result", payload: { text: await readFile(resolve("dist", file), "utf8") } });
        }
      }
    } finally {
      release();
      await fixture.close();
    }
  });
}

async function startWithDelayedStorage(page: Page) {
  await page.clock.install();
  await page.setContent("<main></main>");
  await page.evaluate(settings => {
    type Getter = (value: unknown) => void;
    type Controller = (message: unknown, sender: unknown, reply: Getter) => void;
    let control!: Controller;
    let change!: (changes: unknown, areaName: string) => void;
    const local: Getter[] = [];
    const remote: Getter[] = [];
    const requests: string[] = [];
    Reflect.set(window, "chrome", {
      storage: {
        onChanged: { addListener(listener: typeof change) { change = listener; }, removeListener() {} },
        local: { get(_key: string, callback: Getter) { local.push(callback); } }
      },
      runtime: {
        onMessage: { addListener(listener: Controller) { control = listener; }, removeListener() {} },
        sendMessage(message: { type: string; requestId: string; payload: { listId?: string } }, reply: Getter) {
          requests.push(message.type === "reading.wordList" ? message.payload.listId! : message.type);
          if (message.type === "settings.get") remote.push(value => reply({
            type: "settings.response", version: 1, source: "service-worker", target: "content-script",
            requestId: message.requestId, createdAt: Date.now(), payload: { settings: value }
          }));
        }
      }
    });
    Reflect.set(window, "boot", {
      history: () => ({ local: local.length, requests }),
      probe: () => new Promise(resolve => control({ type: "glossa.getTranslationState" }, {}, resolve)),
      change: (senior = 0) => change({ settings: { newValue: senior ? { ...settings, knownWordList: "senior-high" } : settings } }, "local"),
      local: (index = 0) => local[index]!({ settings: { ...settings, autoTranslateEnabled: index === 0 } }),
      remote: (stale = 0) => remote[0]!({ ...settings, autoTranslateEnabled: !!stale })
    });
  }, { ...DEFAULT_SETTINGS, autoTranslateEnabled: false });
  await page.addScriptTag({ type: "module", path: resolve("dist/content.js") });
  return (operation: "history" | "probe" | "change" | "local" | "remote", index = 0) =>
    page.evaluate(({ operation, index }) => Reflect.get(window, "boot")[operation](index), { operation, index });
}

test("a saved edit unblocks a stalled settings read before any worker wakeup", async ({ page }) => {
  const boot = await startWithDelayedStorage(page);
  expect(await boot("probe")).toEqual({ ok: true, phase: "booting" });
  await boot("change");
  expect(await boot("probe")).toEqual({ ok: true, enabled: false });
  await page.clock.fastForward(8_000);
  await boot("local");
  expect(await boot("history")).toEqual({ local: 1, requests: [] });
  expect(await boot("probe")).toEqual({ ok: true, enabled: false });
});

test("a stuck local read falls back once and a late snapshot cannot enable translation", async ({ page }) => {
  const boot = await startWithDelayedStorage(page);
  await page.clock.fastForward(1_000);
  expect(await boot("history")).toEqual({ local: 1, requests: ["settings.get"] });
  await boot("remote");
  await boot("local");
  expect(await boot("probe")).toEqual({ ok: true, enabled: false });
  expect(await boot("history")).toEqual({ local: 1, requests: ["settings.get"] });
});

test("an edit can also finish boot while the backup is in flight", async ({ page }) => {
  const boot = await startWithDelayedStorage(page);
  await page.clock.fastForward(1_000);
  await boot("change");
  expect(await boot("probe")).toEqual({ ok: true, enabled: false });
  await boot("remote", 1);
  await boot("local");
  expect(await boot("probe")).toEqual({ ok: true, enabled: false });
  expect(await boot("history")).toEqual({ local: 1, requests: ["settings.get"] });
});

test("a settings edit can recover an idle page after both reads time out", async ({ page }) => {
  const boot = await startWithDelayedStorage(page);
  await page.clock.fastForward(1_000);
  await page.clock.fastForward(60_000);
  await boot("change");
  await boot("local");
  await boot("remote", 1);
  expect(await boot("probe")).toEqual({ ok: true, enabled: false });
  expect(await boot("history")).toEqual({ local: 1, requests: ["settings.get"] });
});

test("after both reads time out a page stays idle until a popup check", async ({ page }) => {
  const boot = await startWithDelayedStorage(page);
  await page.clock.fastForward(1_000);
  await page.clock.fastForward(60_000);
  await boot("local");
  await boot("remote", 1);
  expect(await boot("history")).toEqual({ local: 1, requests: ["settings.get"] });
  await expect(page.locator("#glossa-overlay")).toHaveCount(0);
  expect(await boot("probe")).toMatchObject({ ok: false });
  expect(await boot("history")).toEqual({ local: 2, requests: ["settings.get"] });
  await boot("local", 1);
  expect(await boot("probe")).toEqual({ ok: true, enabled: false });
  await expect(page.locator("#glossa-overlay")).toHaveCount(1);
});

test("a stalled list can only request the current preset while enabled and recovers on reactivation", async ({ page }) => {
  const boot = await startWithDelayedStorage(page);
  await boot("change");
  await page.evaluate(() => {
    const reads: string[] = [];
    Reflect.set(window, "listReads", reads);
    chrome.runtime.getURL = file => file;
    window.fetch = input => {
      reads.push(String(input));
      if (reads.length < 4) return new Promise<Response>(() => {});
      const response = new Response();
      response.text = async () => "they\nhas";
      return Promise.resolve(response);
    };
  });
  await page.keyboard.press("Alt+g");
  expect(await boot("probe")).toEqual({ ok: true, enabled: true });
  await page.keyboard.press("Alt+g");
  expect(await boot("probe")).toEqual({ ok: true, enabled: false });
  await page.clock.fastForward(1_000);
  expect(await boot("history")).toMatchObject({ requests: ["reading.prepare"] });

  await page.keyboard.press("Alt+g");
  await boot("change", 1);
  await page.clock.fastForward(1_000);
  const beforeRetry = ["reading.prepare", "reading.prepare", "reading.prepare", "senior-high"];
  expect(await boot("history")).toMatchObject({ requests: beforeRetry });

  await page.clock.fastForward(4_000);
  await page.keyboard.press("Alt+g");
  await page.keyboard.press("Alt+g");
  await page.clock.fastForward(1_000);
  const [junior, senior] = KNOWN_WORD_LISTS;
  expect(await page.evaluate(() => Reflect.get(window, "listReads"))).toEqual([junior.file, junior.file, senior.file, senior.file]);
  expect(await boot("history")).toMatchObject({ requests: [...beforeRetry, "reading.prepare"] });
});
