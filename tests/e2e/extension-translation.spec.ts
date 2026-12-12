import { expect, test } from "@playwright/test";
import { createOptionsMessage } from "../../src/shared/messages";
import {
  launchExtensionFixture,
  openExtensionOriginPage,
  readExtensionDatabase,
  sendExtensionMessage
} from "../helpers/extensionFixture";

test("real unpacked extension translates a page and creates one Anki card", async () => {
  const fixture = await launchExtensionFixture();
  try {
    const extensionPage = await openExtensionOriginPage(fixture.context, fixture.extensionOrigin);
    const settings = await sendExtensionMessage(extensionPage, createOptionsMessage("settings.patch", {
      patch: {
        autoTranslateEnabled: true,
        translation: { mode: "llm" },
        ai: {
          provider: "glossa-backend",
          endpoint: fixture.http.aiEndpoint,
          requestTimeoutMs: 5_000
        },
        anki: {
          endpoint: fixture.http.ankiEndpoint,
          requestTimeoutMs: 5_000
        }
      }
    }));
    expect(settings).toMatchObject({ type: "settings.response", source: "service-worker", target: "options" });

    const page = await fixture.context.newPage();
    await page.goto(fixture.http.pageUrl);
    const token = page.locator(`[data-glossa-token][data-glossa-surface="${fixture.http.targetWord}"]`).first();
    await expect(token).toBeVisible();
    await expect(token).toHaveAttribute("data-glossa-status", "ready");
    await expect(token).toHaveAttribute("data-glossa-display", fixture.http.glossDisplay);

    await page.keyboard.down("Alt");
    try {
      await token.click();
    } finally {
      await page.keyboard.up("Alt");
    }
    await expect(token).toHaveAttribute("data-glossa-feedback", "card-success");
    await expect.poll(() => addNoteRequests(fixture.http.requests.ankiRequests).length).toBe(1);
    await expect.poll(async () => {
      const snapshot = await readExtensionDatabase(extensionPage);
      return {
        cardCache: snapshot.cardCache.length,
        cardedWords: snapshot.cardedWords,
        lexicon: snapshot.lexicon
      };
    }).toMatchObject({
      cardCache: 1,
      cardedWords: [{ key: `en:${fixture.http.targetWord}`, lemma: fixture.http.targetWord }],
      lexicon: expect.arrayContaining([
        expect.objectContaining({ key: `en:${fixture.http.targetWord}`, state: "learning_active" })
      ])
    });

    const addNote = addNoteRequests(fixture.http.requests.ankiRequests)[0]!;
    expect(addNote).toMatchObject({
      action: "addNote",
      params: {
        note: {
          deckName: "Glossa",
          modelName: "Basic",
          fields: {
            Front: expect.stringContaining(fixture.http.targetWord),
            Back: fixture.http.cardBack
          },
          tags: ["glossa"]
        }
      }
    });
    expect(fixture.http.requests.glossRequests.length).toBeGreaterThan(0);
    expect(fixture.http.requests.ankiCardRequests).toHaveLength(1);

    const removeBeforeReset = await sendExtensionMessage(extensionPage, createOptionsMessage("known.words.remove", {
      lemma: fixture.http.targetWord
    }));
    expect(removeBeforeReset).toMatchObject({ type: "known.words.changed" });
    const afterRemove = await readExtensionDatabase(extensionPage);
    expect(afterRemove.lexicon.find((record) => record.key === `en:${fixture.http.targetWord}`)).toMatchObject({ state: "learning_active" });
    expect(afterRemove.cardedWords).toHaveLength(1);

    const reset = await sendExtensionMessage(extensionPage, createOptionsMessage("card.history.reset", {}));
    expect(reset).toMatchObject({ type: "card.history.reset.ok" });
    await expect.poll(async () => {
      const snapshot = await readExtensionDatabase(extensionPage);
      return { cardCache: snapshot.cardCache.length, cardedWords: snapshot.cardedWords.length };
    }).toEqual({ cardCache: 0, cardedWords: 0 });

    // A stale UI removal intent contains only a lemma; it cannot recreate the history marker after reset.
    const staleRemove = await sendExtensionMessage(extensionPage, createOptionsMessage("known.words.remove", {
      lemma: fixture.http.targetWord
    }));
    expect(staleRemove).toMatchObject({ type: "known.words.changed" });
    const afterStaleRemove = await readExtensionDatabase(extensionPage);
    expect(afterStaleRemove.cardedWords).toHaveLength(0);
    expect(afterStaleRemove.lexicon.find((record) => record.key === `en:${fixture.http.targetWord}`)).toMatchObject({ state: "learning_active" });
    expect(addNoteRequests(fixture.http.requests.ankiRequests)).toHaveLength(1);
  } finally {
    await fixture.close();
  }
});

test("a card for a short preset word restores the gloss on this page and on later visits", async () => {
  const sentence = "We go to school in the morning.";
  const fixture = await launchExtensionFixture({ targetWord: "go", sentence });
  try {
    const { context, extensionOrigin, http } = fixture;
    const extensionPage = await openExtensionOriginPage(context, extensionOrigin);
    await sendExtensionMessage(extensionPage, createOptionsMessage("settings.patch", { patch: {
      autoTranslateEnabled: true, anki: { endpoint: http.ankiEndpoint }
    } }));
    const page = await context.newPage();
    await page.goto(http.pageUrl);
    await expect(page.locator("#glossa-overlay")).toBeAttached();
    const word = page.locator('[data-glossa-surface="go"]');
    await expect(word).toHaveCount(0);
    const point = await page.locator("main").evaluate(main => {
      const range = document.createRange();
      range.setStart(main.firstChild!, 3);
      range.setEnd(main.firstChild!, 5);
      const box = range.getBoundingClientRect();
      return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
    });
    await page.keyboard.down("Alt");
    try { await page.mouse.click(point.x, point.y); }
    finally { await page.keyboard.up("Alt"); }
    await expect(word).toHaveAttribute("data-glossa-feedback", "card-success");
    await expect(word).toHaveAttribute("data-glossa-status", "ready");
    await expect(word).toHaveAttribute("data-glossa-display", /去/);
    await page.reload();
    await expect(word).toHaveAttribute("data-glossa-status", "ready");
    await expect(page.locator("main")).toHaveText(sentence);
    await page.keyboard.press("Alt+g");
    await expect(word).toHaveCount(0);
    await page.keyboard.press("Alt+g");
    await expect(word).toHaveAttribute("data-glossa-status", "ready");
    expect(addNoteRequests(http.requests.ankiRequests)).toHaveLength(1);
    expect(http.requests.glossRequests).toHaveLength(0);
    const snapshot = await readExtensionDatabase(extensionPage);
    expect(snapshot.lexicon.find(record => record.lemma === "go")).toMatchObject({ state: "learning_active" });
  } finally {
    await fixture.close();
  }
});

function addNoteRequests(values: unknown[]): Array<Record<string, unknown>> {
  return values.filter((value): value is Record<string, unknown> => isRecord(value) && value.action === "addNote");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

test("a fresh install reads offline, opens alternate senses and creates one original-sentence card", async () => {
  const sentence = "The crane is next to glossaunknownword.";
  const fixture = await launchExtensionFixture({ targetWord: "crane", sentence });
  try {
    const { context, extensionOrigin, http, worker } = fixture;
    const extensionPage = await openExtensionOriginPage(context, extensionOrigin);
    const fresh = await sendExtensionMessage(extensionPage, createOptionsMessage("settings.get", {}));
    expect(fresh).toMatchObject({ payload: { settings: {
      autoTranslateEnabled: false, translation: { mode: "dictionary" }
    } } });
    // Inspect the worker's resource entries, including clients that captured
    // their fetch function at service-worker startup.
    await worker.evaluate(() => performance.clearResourceTimings());
    const requests: string[] = [];
    context.on("request", request => {
      if (request.serviceWorker() || request.method() === "POST") requests.push(request.url());
    });
    const destinations = async () => {
      const entries = await worker.evaluate(() => performance.getEntriesByType("resource").map(entry => entry.name));
      return [...new Set([...entries, ...requests].filter(url => /^https?:/i.test(url)))];
    };
    const page = await context.newPage();
    await page.goto(http.pageUrl);
    await expect(page.locator("#glossa-overlay")).toBeAttached();
    await context.setOffline(true);
    await page.keyboard.press("Alt+g");
    const word = page.locator('[data-glossa-surface="crane"]');
    await expect(word).toHaveAttribute("data-glossa-display", "鹤、起重机");
    await expect(page.locator("main")).toHaveText(sentence);
    await expect(page.locator('[data-glossa-surface="glossaunknownword"]')).toHaveCount(0);
    const button = word.getByRole("button");
    await button.click();
    const popup = page.getByRole("dialog", { name: /crane/ });
    await expect(popup).toBeVisible();
    await expect(popup.getByRole("listitem").first()).toHaveText("鹤");
    await expect(popup.getByRole("listitem").nth(1)).toHaveText("起重机");
    await page.keyboard.press("Escape");
    await expect(button).toBeFocused();
    expect(await page.evaluate(() => navigator.onLine)).toBe(false);
    expect(await destinations()).toEqual([]);

    await context.setOffline(false);
    await sendExtensionMessage(extensionPage, createOptionsMessage("settings.patch", { patch: {
      translation: { fallbackToLlm: true },
      anki: { endpoint: http.ankiEndpoint }
    } }));
    await page.keyboard.down("Alt");
    try {
      await word.locator("[data-glossa-token-surface]").click();
    } finally {
      await page.keyboard.up("Alt");
    }
    await expect(word).toHaveAttribute("data-glossa-feedback", "card-success");
    const created = addNoteRequests(http.requests.ankiRequests);
    expect(created).toHaveLength(1);
    expect(created[0]).toMatchObject({ params: { note: { fields: {
      Front: "The <b>crane</b> is next to glossaunknownword.", Back: expect.stringContaining("起重机")
    } } } });
    expect(await destinations()).toEqual([http.ankiEndpoint]);
    const data = await readExtensionDatabase(extensionPage);
    expect(data.lexicon.some(row => row.lemma === "glossaunknownword")).toBe(false);
  } finally {
    await fixture.close();
  }
});
