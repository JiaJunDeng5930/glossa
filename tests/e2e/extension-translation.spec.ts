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
    const simulated = await page.evaluate(() => {
      const shortcut = new KeyboardEvent("keydown", { key: "g", altKey: true, bubbles: true, cancelable: true });
      document.dispatchEvent(shortcut);
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Alt", altKey: true, bubbles: true }));
      return { shortcut: shortcut.defaultPrevented, selecting: document.documentElement.hasAttribute("data-glossa-selecting") };
    });
    expect(simulated).toEqual({ shortcut: false, selecting: false });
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

test("a hold and click can add words from a flex row or a control without turning them into new layout items", async () => {
  const fixture = await launchExtensionFixture();
  try {
    const { context, extensionOrigin, http } = fixture;
    const extensionPage = await openExtensionOriginPage(context, extensionOrigin);
    await sendExtensionMessage(extensionPage, createOptionsMessage("settings.patch", { patch: {
      anki: { endpoint: http.ankiEndpoint }
    } }));
    const page = await context.newPage();
    await page.setViewportSize({ width: 320, height: 520 });
    await page.goto(http.pageUrl);
    await expect(page.locator("#glossa-overlay")).toBeAttached();
    const row = page.locator("main");
    await row.evaluate(main => {
      main.style.cssText = "margin:0;width:100%;display:flex;font:18px/1.5 Georgia;gap:16px";
      const button = document.createElement("button");
      button.textContent = "harbor";
      button.onclick = () => button.toggleAttribute("data-clicked");
      main.replaceChildren("A crane flies.", button);
      const title = document.createElement("p");
      title.style.cssText = "white-space:nowrap;overflow:hidden;text-overflow:ellipsis;width:180px;font:16px Georgia";
      title.textContent = "glossanotarealword in a long title";
      main.after(title);
    });
    const original = await row.evaluate(main => main.innerHTML);
    const button = row.locator("button");
    const initial = await button.boundingBox();
    const holdClick = async (selector: string, from: number, to: number) => {
      const point = await page.locator(selector).evaluate((node, offsets) => {
        const range = document.createRange();
        range.setStart(node.firstChild!, offsets.from);
        range.setEnd(node.firstChild!, offsets.to);
        const rect = range.getBoundingClientRect();
        return [rect.x + rect.width / 2, rect.y + rect.height / 2] as const;
      }, { from, to });
      await page.keyboard.down("Alt");
      try { await page.mouse.click(...point); }
      finally { await page.keyboard.up("Alt"); }
    };
    const status = page.locator("#glossa-overlay").getByRole("status");
    await holdClick("main", 2, 7);
    await expect(status).toContainText(/crane.*已加入 Anki/);
    expect(await row.evaluate(main => main.innerHTML)).toBe(original);
    expect(await button.boundingBox()).toEqual(initial);
    await holdClick("main", 2, 7);
    const duplicate = page.getByRole("dialog", { name: "再次加入 Anki" });
    await expect(duplicate).toBeVisible();
    await duplicate.getByRole("button", { name: "再加一张" }).evaluate(button => (button as HTMLElement).click());
    await expect(duplicate).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(duplicate).toHaveCount(0);
    await expect(status).not.toContainText("crane");
    await holdClick("main button", 0, 6);
    await expect(status).toContainText(/harbor.*已加入 Anki/);
    expect(await row.evaluate(main => main.innerHTML)).toBe(original);
    await button.click();
    await expect(button).toHaveAttribute("data-clicked");
    await holdClick("main + p", 0, 15);
    await expect(status).toContainText("词典中没有这个词的释义");
    await expect(page.locator("glossa-word")).toHaveCount(0);
    const statusBox = (await status.boundingBox())!;
    expect(statusBox.x).toBeGreaterThanOrEqual(0);
    expect(statusBox.x + statusBox.width).toBeLessThanOrEqual(320);
    expect(addNoteRequests(http.requests.ankiRequests)).toHaveLength(2);
    await page.evaluate(() => history.pushState({}, "", "/next"));
    await expect(status).toHaveText("");
  } finally {
    await fixture.close();
  }
});

test("an offline choice changes only this occurrence and its next explicit card, including duplicate confirmation", async ({}, testInfo) => {
  const fixture = await launchExtensionFixture();
  try {
    const { context, extensionOrigin, http } = fixture;
    const extensionPage = await openExtensionOriginPage(context, extensionOrigin);
    await sendExtensionMessage(extensionPage, createOptionsMessage("settings.patch", { patch: {
      anki: { endpoint: http.ankiEndpoint }
    } }));
    const page = await context.newPage();
    await page.setViewportSize({ width: 320, height: 500 });
    await page.route(http.pageUrl, route => route.fulfill({
      contentType: "text/html; charset=utf-8",
      body: `<!doctype html><style>
        body { margin: 0; font: 21px/1.8 Georgia; background: #faf8f1; color: #171814 }
        article { padding: 26px 16px; height: 120vh }
        article:last-of-type { background: #22211f; color: #faf8f1 }
      </style>
      <article><p>The crane is behind a box.</p></article>
      <article><p>The crane is in the distance.</p></article>`
    }));
    await page.goto(http.pageUrl);
    await expect(page.locator("#glossa-overlay")).toBeAttached();
    await page.keyboard.press("Alt+g");
    const first = page.locator("article").first().locator('[data-glossa-surface="crane"]');
    const second = page.locator("article").last().locator('[data-glossa-surface="crane"]');
    const label = first.getByRole("button");
    const popup = page.getByRole("dialog", { name: /crane/ });
    const machine = popup.getByRole("button", { name: "起重机", exact: true });
    const bird = popup.getByRole("button", { name: "鹤", exact: true });
    const notes = () => addNoteRequests(http.requests.ankiRequests);
    const addCard = async (word: typeof first) => {
      await page.keyboard.down("Alt");
      try { await word.locator("glossa-source").click(); }
      finally { await page.keyboard.up("Alt"); }
    };

    await label.focus();
    await page.keyboard.press("Enter");
    await expect(bird).toBeFocused();
    await expect(popup).toHaveCSS("color-scheme", "light");
    await page.keyboard.press("ArrowDown");
    await expect(machine).toBeFocused();
    await page.screenshot({ path: testInfo.outputPath("choose.png") });
    await page.keyboard.press("Enter");
    await expect(label).toBeFocused();
    await expect(label).toHaveAttribute("data-glossa-visual", "起重机");
    await expect(first).toHaveAttribute("data-glossa-display", "起重机");
    await expect(page.locator("p").first()).toHaveText("The crane is behind a box.");
    await label.click();
    await expect(machine).toHaveAttribute("aria-pressed", "true");
    await expect(bird).toHaveAttribute("aria-pressed", "false");
    await popup.getByRole("button", { name: "恢复自动" }).click();
    await expect(first).toHaveAttribute("data-glossa-display", "鹤、起重机");
    await label.click();
    await machine.click();
    await expect(popup).toHaveCount(0);
    await page.keyboard.press("Alt+g");
    await expect(first).toHaveCount(0);
    await page.keyboard.press("Alt+g");
    await expect(first).toHaveAttribute("data-glossa-display", "起重机");
    expect(notes()).toHaveLength(0);

    await addCard(first);
    await expect(first).toHaveAttribute("data-glossa-feedback", "card-success");
    expect(notes()).toHaveLength(1);
    expect(notes()[0]).toMatchObject({ params: { note: { fields: {
      Front: "The <b>crane</b> is behind a box.", Back: "起重机"
    } } } });
    await label.click();
    await expect(first).toHaveAttribute("data-glossa-display", "起重机");
    await expect(machine).toHaveAttribute("aria-pressed", "true");
    await page.keyboard.press("Escape");
    await page.locator("p").last().evaluate(node => node.scrollIntoView({ block: "start" }));
    await expect(second).toHaveAttribute("data-glossa-display", "鹤、起重机");
    await second.getByRole("button").click();
    await expect(popup).toHaveCSS("color-scheme", "dark");
    await expect(machine).toHaveAttribute("aria-pressed", "false");
    await bird.click();
    await expect(second).toHaveAttribute("data-glossa-display", "鹤");
    await second.getByRole("button").click();
    await expect(bird).toHaveAttribute("aria-pressed", "true");
    await page.screenshot({ path: testInfo.outputPath("chosen.png") });
    await page.keyboard.press("Escape");
    await addCard(second);
    await page.getByRole("button", { name: "取消加入 Anki" }).click();
    await expect(second).toHaveAttribute("data-glossa-display", "鹤");
    expect(notes()).toHaveLength(1);
    await addCard(second);
    await page.getByRole("button", { name: "再加一张" }).click();
    await expect(second).toHaveAttribute("data-glossa-feedback", "card-success");
    expect(notes()).toHaveLength(2);
    expect(notes()[1]).toMatchObject({ params: { note: { fields: {
      Front: "The <b>crane</b> is in the distance.", Back: "鹤"
    } } } });
    await expect(first).toHaveAttribute("data-glossa-display", "起重机");
    await page.evaluate(() => history.pushState({}, "", "/chapter-two"));
    await expect(second).toHaveCount(0);
    await page.keyboard.press("Alt+g");
    await expect(second).toHaveAttribute("data-glossa-display", "鹤、起重机");
    expect(http.requests.glossRequests).toHaveLength(0);
    expect(http.requests.ankiCardRequests).toHaveLength(0);
    const database = await readExtensionDatabase(extensionPage);
    expect(database.cardedWords).toHaveLength(1);
    expect(database.cardCache).toHaveLength(0);
  } finally {
    await fixture.close();
  }
});

test("a long dictionary list scrolls to the chosen meaning and discards the choice when the sentence changes", async ({}, testInfo) => {
  const fixture = await launchExtensionFixture({ targetWord: "saw", sentence: "She saw cuts." });
  try {
    const extensionPage = await openExtensionOriginPage(fixture.context, fixture.extensionOrigin);
    const page = await fixture.context.newPage();
    await page.setViewportSize({ width: 320, height: 340 });
    await page.goto(fixture.http.pageUrl);
    await expect(page.locator("#glossa-overlay")).toBeAttached();
    await page.locator("main").evaluate(main => { main.style.padding = "12px"; });
    await page.keyboard.press("Alt+g");
    const word = page.locator('[data-glossa-surface="saw"]');
    const label = word.getByRole("button");
    const popup = page.getByRole("dialog", { name: /saw/ });
    await label.click();
    const list = popup.getByRole("list");
    const last = popup.getByRole("listitem").last().getByRole("button");
    expect(await list.evaluate(node => node.scrollHeight > node.clientHeight)).toBe(true);
    const meaning = await last.innerText();
    await page.keyboard.press("End");
    await expect(last).toBeFocused();
    await expect(last).toBeInViewport();
    await page.keyboard.press("Space");
    await expect(word).toHaveAttribute("data-glossa-display", meaning);
    await label.click();
    await expect(last).toHaveAttribute("aria-pressed", "true");
    await expect(last).toBeInViewport();
    await expect(popup.getByRole("button", { name: "关闭释义" })).toBeInViewport();
    await page.screenshot({ path: testInfo.outputPath("long.png") });
    expect(await popup.evaluate(panel => panel.clientWidth === panel.scrollWidth)).toBe(true);
    for (const [width, height] of [[320, 180], [320, 290], [620, 220]] as const) {
      await page.setViewportSize({ width, height });
      await expect(last).toBeInViewport({ ratio: 1 });
      await expect(popup.locator("strong")).toBeInViewport({ ratio: 1 });
      await expect.poll(async () => {
        const word = (await popup.locator("strong").boundingBox())!;
        return word.y + word.height <= (await list.boundingBox())!.y;
      }).toBe(true);
      await expect(popup.getByRole("button", { name: "关闭释义" })).toBeInViewport({ ratio: 1 });
      await expect(popup.getByRole("button", { name: "恢复自动" })).toBeInViewport({ ratio: 1 });
      await expect(popup.getByRole("button", { name: "加入 Anki" })).toBeInViewport({ ratio: 1 });
    }
    // A newly encountered sentence is normally hidden after the first showing.
    // Ask for this word again, then let the host update the existing paragraph.
    await sendExtensionMessage(extensionPage, createOptionsMessage("known.words.remove", { lemma: "saw" }));
    await page.locator("main").evaluate(main => { main.firstChild!.textContent = "The "; });
    await expect(popup).toHaveCount(0);
    await expect(word).toHaveAttribute("data-glossa-display", /^锯子/);
    await label.click();
    await expect(popup.getByRole("button", { pressed: true })).toHaveCount(0);
    expect(addNoteRequests(fixture.http.requests.ankiRequests)).toHaveLength(0);
  } finally {
    await fixture.close();
  }
});

test("one Tab stop follows the article and explicit keyboard and touch actions each create the requested card", async () => {
  const fixture = await launchExtensionFixture({ hasTouch: true });
  try {
    const { context, extensionOrigin, http } = fixture;
    const settings = await openExtensionOriginPage(context, extensionOrigin);
    await sendExtensionMessage(settings, createOptionsMessage("settings.patch", { patch: {
      anki: { endpoint: http.ankiEndpoint }
    } }));
    const page = await context.newPage();
    await page.setViewportSize({ width: 360, height: 580 });
    await page.route(http.pageUrl, route => route.fulfill({
      contentType: "text/html; charset=utf-8",
      body: `<!doctype html><style>body { margin: 24px; font: 19px/2 Georgia }</style>
        <button id="before">前页</button>
        <main>The lighthouse and the crane.</main>
        <button id="after">后页</button>`
    }));
    await page.goto(http.pageUrl);
    await expect(page.locator("#glossa-overlay")).toBeAttached();
    await page.keyboard.press("Alt+g");
    const notes = () => addNoteRequests(http.requests.ankiRequests);
    const light = page.locator('[data-glossa-surface="lighthouse"]');
    const crane = page.locator('[data-glossa-surface="crane"]');
    const first = light.getByRole("button");
    const second = crane.getByRole("button");
    const add = page.getByRole("button", { name: "加入 Anki", exact: true });
    await expect(first).toBeVisible();
    await expect(second).toBeVisible();
    await expect(page.locator('[data-glossa-token-label][tabindex="0"]')).toHaveCount(1);
    await page.locator("#before").focus();
    await page.keyboard.press("Tab");
    await expect(first).toBeFocused();
    await page.keyboard.press("ArrowRight");
    await expect(second).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(page.locator("#after")).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await expect(second).toBeFocused();
    await page.keyboard.press("Enter");
    await page.keyboard.press("ArrowDown");
    await expect(page.getByRole("button", { name: "起重机", exact: true })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(second).toBeFocused();
    await page.keyboard.press("Enter");
    await add.evaluate(button => (button as HTMLButtonElement).click());
    await expect(add).toBeVisible();
    expect(notes()).toHaveLength(0);
    await page.keyboard.press("Tab");
    await expect(add).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(crane).toHaveAttribute("data-glossa-feedback", "card-success");
    await expect(second).toBeFocused();
    expect(notes()).toHaveLength(1);
    expect(notes()[0]).toMatchObject({ params: { note: { fields: {
      Front: "The lighthouse and the <b>crane</b>.", Back: "起重机"
    } } } });

    await first.tap();
    await page.keyboard.press("Tab");
    await expect(add).toBeFocused();
    await add.tap();
    await expect(light).toHaveAttribute("data-glossa-feedback", "card-success");
    expect(notes()).toHaveLength(2);
    expect(notes()[1]).toMatchObject({ params: { note: { fields: {
      Front: "The <b>lighthouse</b> and the crane.", Back: expect.stringContaining("灯塔")
    } } } });
    await second.tap();
    await add.tap();
    const repeat = page.getByRole("dialog", { name: "再次加入 Anki" });
    await expect(repeat).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(repeat).toHaveCount(0);
    await expect(second).toBeFocused();
    expect(notes()).toHaveLength(2);
    expect(http.requests.ankiCardRequests).toHaveLength(0);

    await page.locator("main").evaluate(main => main.textContent = "The glacier is here.");
    const glacier = page.locator('[data-glossa-surface="glacier"] [tabindex="0"]');
    await expect(glacier).toBeVisible();
    await expect(page.locator('[data-glossa-token-label][tabindex="0"]')).toHaveCount(1);
  } finally {
    await fixture.close();
  }
});
