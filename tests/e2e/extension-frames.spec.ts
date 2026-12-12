import { expect, test } from "@playwright/test";
import { createOptionsMessage } from "../../src/shared/messages";
import { launchExtensionFixture, openExtensionOriginPage, sendExtensionMessage } from "../helpers/extensionFixture";

test("shortcuts follow one tab across origins, a late srcdoc and chapter changes", async () => {
  const fixture = await launchExtensionFixture({ sentence: "A lighthouse at dusk." });
  const { context, http } = fixture;
  try {
    await context.route("https://book.test/**", route => route.fulfill({
      contentType: "text/html", headers: { "Content-Security-Policy": "default-src 'none'" },
      body: "<!doctype html><html lang=en><main><p>We follow a glacier.</p></main></html>"
    }));
    const page = await context.newPage();
    await page.goto(http.pageUrl);
    await page.bringToFront();
    await page.evaluate(() => {
      const reader = document.createElement("iframe");
      reader.src = "https://book.test/chapter";
      reader.id = "book";
      document.body.append(reader);
    });
    const book = page.frameLocator("#book");
    await expect(page.locator("#glossa-overlay")).toBeAttached();
    await expect(book.locator("#glossa-overlay")).toBeAttached();
    const ready = (word: string) => `[data-glossa-surface="${word}"][data-glossa-status="ready"]`;
    const mainWord = page.locator(ready("lighthouse"));
    const bookWord = book.locator(ready("glacier"));
    // Send the macOS Option+G mapping through the browser. Page-created
    // KeyboardEvents cannot authorize a translation.
    const session = await context.newCDPSession(page);
    const optionG = { key: "©", code: "KeyG", modifiers: 1, windowsVirtualKeyCode: 71 };
    await session.send("Input.dispatchKeyEvent", { type: "rawKeyDown", ...optionG });
    await session.send("Input.dispatchKeyEvent", { type: "keyUp", ...optionG });
    await session.detach();
    await expect(mainWord).toBeVisible();
    await expect(bookWord).toBeVisible();
    await page.evaluate(() => {
      const reader = document.createElement("iframe");
      reader.srcdoc = "<!doctype html><html lang=en><main><p>A sailboat at dawn.</p></main></html>";
      reader.id = "inline";
      document.body.append(reader);
    });
    const embedded = page.frameLocator("#inline").locator(ready("sailboat"));
    await expect(embedded).toBeVisible();
    await book.locator("main").evaluate(element => {
      history.pushState(null, "", "/next");
      element.textContent = "A quiet archive.";
    });
    const chapter = book.locator(ready("archive"));
    await expect(chapter).toBeVisible();
    await book.locator("main").evaluate(element => {
      element.tabIndex = 0;
      element.focus();
    });
    await page.keyboard.press("Alt+g");
    for (const item of [mainWord, chapter, embedded]) await expect(item).toHaveCount(0);
    await page.keyboard.press("Alt+g");
    for (const item of [mainWord, chapter, embedded]) await expect(item).toBeVisible();
    await page.evaluate(() => history.pushState(null, "", "/another-article"));
    for (const item of [mainWord, chapter, embedded]) await expect(item).toHaveCount(0);
    await expect(book.locator("main")).toHaveText("A quiet archive.");
    await expect(page.locator("main")).toHaveText("A lighthouse at dusk.");
  } finally {
    await fixture.close();
  }
});

test("online scans wait for an embedded reader to actually enter the outer viewport", async () => {
  const fixture = await launchExtensionFixture({ sentence: "A lighthouse at dusk." });
  const { context, http, extensionOrigin } = fixture;
  try {
    const extension = await openExtensionOriginPage(context, extensionOrigin);
    expect(await sendExtensionMessage(extension, createOptionsMessage("settings.patch", { patch: {
      autoTranslateEnabled: true,
      translation: { mode: "llm" },
      ai: { provider: "glossa-backend", endpoint: http.aiEndpoint }
    } }))).toMatchObject({ type: "settings.response" });
    const page = await context.newPage();
    await page.goto(http.pageUrl);
    await page.bringToFront();
    await page.evaluate(() => {
      for (const [id, text, css] of [
        ["hidden", "Behind the stalactite.", "display:none"],
        ["below", "An enormous glacier.", "position:absolute;top:3200px;left:0"],
        ["visible", "An ancient archive.", "display:block"]
      ] as const) {
        const frame = document.createElement("iframe");
        frame.id = id;
        frame.srcdoc = "<!doctype html><html lang=en><main>" + text + "</main></html>";
        frame.style.cssText = css;
        document.body.append(frame);
      }
    });
    const words = () => JSON.stringify(http.requests.glossRequests).toLowerCase();
    const label = (id: string, word: string) => page.frameLocator("#" + id).locator(
      `[data-glossa-surface="${word}"][data-glossa-status=ready]`);
    await expect(page.frameLocator("#hidden").locator("#glossa-overlay")).toBeAttached();
    await expect(page.frameLocator("#below").locator("#glossa-overlay")).toBeAttached();
    await expect(label("visible", "archive")).toBeVisible();
    expect(words()).toContain("archive");
    expect(words()).not.toMatch(/stalactite|glacier/);
    await page.locator("#below").scrollIntoViewIfNeeded();
    await expect(label("below", "glacier")).toBeVisible();
    expect(words()).toContain("glacier");
    expect(words()).not.toContain("stalactite");
    await page.evaluate(() => {
      document.getElementById("hidden")!.style.display = "block";
      window.scrollTo(0, 0);
    });
    await expect(label("hidden", "stalactite")).toBeVisible();
    expect(words()).toContain("stalactite");
  } finally {
    await fixture.close();
  }
});
