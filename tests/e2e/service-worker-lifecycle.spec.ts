import { expect, test, type BrowserContext, type CDPSession, type Page } from "@playwright/test";
import { createOptionsMessage } from "../../src/shared/messages";
import {
  launchExtensionFixture,
  openExtensionOriginPage,
  readExtensionDatabase,
  seedLegacyDatabase,
  sendExtensionMessage
} from "../helpers/extensionFixture";

test("extension service worker handles settings and card-history reset after restart", async () => {
  const fixture = await launchExtensionFixture();
  const { context, extensionId, worker: serviceWorker } = fixture;
  try {
    const seedPage = await context.newPage();
    await seedPage.goto(`chrome-extension://${extensionId}/manifest.json`);
    await seedCardHistory(seedPage);
    const page = await context.newPage();
    await page.goto(`chrome-extension://${extensionId}/options/options.html`);

    const first = await requestSettings(page);
    await stopServiceWorker(context, page, serviceWorker.url());
    const second = await requestSettings(page);

    expect(first).toMatchObject({
      type: "settings.response",
      source: "service-worker",
      target: "content-script",
      payload: {
        settings: {
          shortcutKey: "Alt",
          knownWordList: "junior-high"
        }
      }
    });
    expect(second).toMatchObject({
      type: "settings.response",
      source: "service-worker",
      target: "content-script",
      payload: {
        settings: {
          shortcutKey: "Alt",
          knownWordList: "junior-high"
        }
      }
    });
    expect(second.requestId).not.toBe(first.requestId);

    page.once("dialog", (dialog) => {
      void dialog.accept();
    });
    await page.locator("#reset-card-history").click();
    await expect(page.locator("#anki-status")).toHaveText("制卡记录已重置，Anki 中已有的卡片已保留");
    await expect.poll(() => readCardHistory(page)).toEqual({ cardCache: 0, cardedWords: 0, noteIds: 0 });
  } finally {
    await fixture.close();
  }
});

test("extension worker upgrades legacy IndexedDB state during a real restart", async () => {
  const fixture = await launchExtensionFixture();
  try {
    const page = await openExtensionOriginPage(fixture.context, fixture.extensionOrigin);
    const seed = await seedLegacyDatabase(page);
    await stopServiceWorker(fixture.context, page, fixture.worker.url());

    const response = await sendExtensionMessage(page, createOptionsMessage("known.words.list", {}));
    expect(response).toMatchObject({
      type: "known.words.list.result",
      source: "service-worker",
      target: "options",
      payload: {
        records: expect.arrayContaining([
          expect.objectContaining({ key: seed.historyKey, state: "known" }),
          expect.objectContaining({ key: seed.existingMarkerKey, state: "known" })
        ])
      }
    });

    const snapshot = await readExtensionDatabase(page);
    expect(snapshot.version).toBe(4);
    const count = await sendExtensionMessage(page, createOptionsMessage("known.words.count", {}));
    expect(count).toMatchObject({
      type: "known.words.count.result",
      payload: { count: snapshot.lexicon.filter(record => record.state === "known").length }
    });
    expect(snapshot.cardCache).toHaveLength(0);

    const migrated = snapshot.lexicon.find((record) => record.key === seed.historyKey);
    expect(migrated).toMatchObject({
      key: seed.historyKey,
      state: "known",
      lastShownAt: 400,
      lastClickedAt: 500
    });
    expect(migrated).not.toHaveProperty("shownCount");
    expect(migrated).not.toHaveProperty("clickCount");
    expect(migrated).not.toHaveProperty("ankiNoteIds");

    const migratedMarker = snapshot.cardedWords.find((record) => record.key === seed.historyKey);
    expect(migratedMarker).toMatchObject({ key: seed.historyKey, createdAt: 500 });
    const existingMarker = snapshot.cardedWords.find((record) => record.key === seed.existingMarkerKey);
    expect(existingMarker).toMatchObject({ key: seed.existingMarkerKey, createdAt: 777 });
    expect(snapshot.lexicon.every((record) => !("shownCount" in record) && !("clickCount" in record) && !("ankiNoteIds" in record))).toBe(true);
  } finally {
    await fixture.close();
  }
});

async function seedCardHistory(page: Page): Promise<void> {
  await page.evaluate(async () => {
    await new Promise<void>((resolve, reject) => {
      const request = indexedDB.open("glossa", 2);
      request.onupgradeneeded = () => {
        for (const store of ["lexicon", "glossCache", "cardCache", "cardedWords"]) {
          if (!request.result.objectStoreNames.contains(store)) {
            request.result.createObjectStore(store);
          }
        }
      };
      request.onsuccess = () => {
        const db = request.result;
        const tx = db.transaction(["cardCache", "cardedWords", "lexicon"], "readwrite");
        tx.objectStore("cardCache").put({ cards: [{ front: "old", back: "旧" }] }, "old-card");
        tx.objectStore("cardedWords").put({ key: "en:old", lang: "en", lemma: "old", createdAt: 1 }, "en:old");
        tx.objectStore("lexicon").put({
          key: "en:old",
          lang: "en",
          lemma: "old",
          surface: "old",
          state: "learning_active",
          shownCount: 1,
          clickCount: 1,
          ankiNoteIds: [42]
        }, "en:old");
        tx.oncomplete = () => {
          db.close();
          resolve();
        };
        tx.onerror = () => reject(tx.error);
      };
      request.onerror = () => reject(request.error);
    });
  });
}

async function readCardHistory(page: Page): Promise<{ cardCache: number; cardedWords: number; noteIds: number }> {
  return await page.evaluate(async () => {
    return await new Promise<{ cardCache: number; cardedWords: number; noteIds: number }>((resolve, reject) => {
      const request = indexedDB.open("glossa");
      request.onsuccess = () => {
        const db = request.result;
        const tx = db.transaction(["cardCache", "cardedWords", "lexicon"], "readonly");
        const cardCache = tx.objectStore("cardCache").count();
        const cardedWords = tx.objectStore("cardedWords").count();
        const lexicon = tx.objectStore("lexicon").getAll();
        tx.oncomplete = () => {
          db.close();
          resolve({
            cardCache: cardCache.result,
            cardedWords: cardedWords.result,
            noteIds: (lexicon.result as Array<{ ankiNoteIds?: unknown }>).reduce((total, record) => {
              return total + (Array.isArray(record.ankiNoteIds) ? record.ankiNoteIds.length : 0);
            }, 0)
          });
        };
        tx.onerror = () => reject(tx.error);
      };
      request.onerror = () => reject(request.error);
    });
  });
}

async function requestSettings(page: Page): Promise<{ type: string; requestId: string; source: string; target: string; payload: unknown }> {
  return await page.evaluate<{ type: string; requestId: string; source: string; target: string; payload: unknown }>(() => {
    const request = {
      type: "settings.get",
      version: 1,
      requestId: crypto.randomUUID(),
      source: "content-script",
      target: "service-worker",
      createdAt: Date.now(),
      payload: {}
    };
    return new Promise((resolve, reject) => {
      chrome.runtime.sendMessage(request, (response) => {
        const error = chrome.runtime.lastError;
        if (error) {
          reject(new Error(error.message));
          return;
        }
        resolve(response);
      });
    });
  });
}

async function stopServiceWorker(context: BrowserContext, page: Page, scriptUrl: string): Promise<void> {
  const session = await context.newCDPSession(page);
  try {
    const version = await waitForRunningServiceWorkerVersion(session, scriptUrl);
    await session.send("ServiceWorker.stopWorker", { versionId: version.versionId });
  } finally {
    await session.detach();
  }
}

async function waitForRunningServiceWorkerVersion(session: CDPSession, scriptUrl: string): Promise<{ versionId: string }> {
  const versions: Array<{ versionId: string; scriptURL: string; runningStatus: string }> = [];
  session.on("ServiceWorker.workerVersionUpdated", (event) => {
    versions.splice(0, versions.length, ...event.versions);
  });
  await session.send("ServiceWorker.enable");
  const existing = versions.find((version) => version.scriptURL === scriptUrl && version.runningStatus === "running");
  if (existing) {
    return existing;
  }
  return await new Promise((resolve) => {
    session.on("ServiceWorker.workerVersionUpdated", (event) => {
      const version = event.versions.find((item: { scriptURL: string; runningStatus: string }) => {
        return item.scriptURL === scriptUrl && item.runningStatus === "running";
      });
      if (version) {
        resolve(version);
      }
    });
  });
}

test("the vocabulary index upgrades v3 without changing card history, the cache or active learning", async () => {
  const fixture = await launchExtensionFixture();
  try {
    const page = await openExtensionOriginPage(fixture.context, fixture.extensionOrigin);
    await page.evaluate(() => new Promise<void>((resolve, reject) => {
      const open = indexedDB.open("glossa", 3);
      open.onupgradeneeded = () => {
        for (const name of ["lexicon", "glossCache", "cardCache", "cardedWords"]) open.result.createObjectStore(name);
      };
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const db = open.result;
        const tx = db.transaction(Array.from(db.objectStoreNames), "readwrite");
        for (const [lemma, state] of [["harbor", "known"], ["gale", "known"], ["fog", "learning_active"], ["shore", "ignored"]]) {
          const key = "en:" + lemma;
          tx.objectStore("lexicon").put({ key, lang: "en", lemma, surface: lemma, state }, key);
        }
        tx.objectStore("cardedWords").put({ key: "en:fog", lang: "en", lemma: "fog", createdAt: 100 }, "en:fog");
        tx.objectStore("cardCache").put({ front: "fog", back: "雾" }, "fog");
        tx.objectStore("glossCache").put({ targetText: "fog", display: "雾", createdAt: 123 }, "fog");
        tx.oncomplete = () => { db.close(); resolve(); };
        tx.onabort = () => reject(tx.error);
      };
    }));
    const count = async () => sendExtensionMessage(page, createOptionsMessage("known.words.count", {}));
    expect(await count()).toMatchObject({ type: "known.words.count.result", payload: { count: 2 } });
    expect(await sendExtensionMessage(page, createOptionsMessage("known.words.clear", {}))).toMatchObject({ type: "known.words.changed" });
    expect(await count()).toMatchObject({ payload: { count: 0 } });
    const snapshot = await readExtensionDatabase(page);
    expect(snapshot.lexicon.map(record => record.lemma)).toEqual(["fog", "shore"]);
    expect(snapshot.cardedWords).toMatchObject([{ key: "en:fog", createdAt: 100 }]);
    expect(snapshot.cardCache).toMatchObject([{ front: "fog", back: "雾" }]);
    expect(snapshot.glossCache).toMatchObject([{ targetText: "fog", display: "雾", createdAt: 123 }]);
  } finally {
    await fixture.close();
  }
});

test("ordinary reading leaves the worker asleep until the user activates this page", async () => {
  const fixture = await launchExtensionFixture({ targetWord: "lighthouse", sentence: "A lighthouse in the distance." });
  const { context, extensionOrigin, http, worker } = fixture;
  try {
    // Finish first-run setup requests before simulating an idle browser.
    const guideUrl = extensionOrigin + "/onboarding/onboarding.html";
    await expect.poll(() => context.pages().some(tab => tab.url() === guideUrl)).toBe(true);
    const guide = context.pages().find(tab => tab.url() === guideUrl)!;
    await expect(guide.locator("#reading-mode")).not.toHaveText("");
    await guide.close();
    const control = await openExtensionOriginPage(context, extensionOrigin);
    const session = await context.newCDPSession(control);
    try {
      const script = worker.url();
      const statuses: string[] = [];
      session.on("ServiceWorker.workerVersionUpdated", event => {
        for (const version of event.versions) {
          if (version.scriptURL === script) statuses.push(version.runningStatus);
        }
      });
      const running = await waitForRunningServiceWorkerVersion(session, script);
      await session.send("ServiceWorker.stopWorker", { versionId: running.versionId });
      await expect.poll(() => statuses.at(-1)).toBe("stopped");
      const watermark = statuses.length;
      const page = await context.newPage();
      await page.goto(http.pageUrl);
      await expect(page.locator("#glossa-overlay")).toBeAttached();
      await expect(page.locator("glossa-word")).toHaveCount(0);
      await page.evaluate(() => {
        const frame = document.createElement("iframe");
        frame.id = "quiet";
        frame.hidden = true;
        frame.srcdoc = "<p>Another glacier is here.</p>";
        document.body.append(frame);
      });
      await expect(page.frameLocator("#quiet").locator("#glossa-overlay")).toBeAttached();
      expect(statuses.slice(watermark)).not.toContain("starting");
      expect(statuses.at(-1)).toBe("stopped");
      await page.keyboard.press("Alt+g");
      await expect(page.locator("[data-glossa-surface=lighthouse]")).toHaveAttribute("data-glossa-display", "灯塔");
      await expect.poll(() => statuses.at(-1)).toBe("running");
      await page.locator("#quiet").evaluate(node => node.removeAttribute("hidden"));
      await expect(page.frameLocator("#quiet").locator("[data-glossa-surface=glacier]")).toBeVisible();
      expect(http.requests.glossRequests).toHaveLength(0);
    } finally {
      await session.detach();
    }
  } finally {
    await fixture.close();
  }
});
