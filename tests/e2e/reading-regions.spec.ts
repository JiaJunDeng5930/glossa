import { expect, test } from "@playwright/test";
import { createOptionsMessage } from "../../src/shared/messages";
import { launchExtensionFixture, openExtensionOriginPage, sendExtensionMessage } from "../helpers/extensionFixture";

test("automatic glosses stay with linked reading material while manual cards work in menus", async () => {
  const { context, extensionOrigin, http, close } = await launchExtensionFixture();
  try {
    const options = await openExtensionOriginPage(context, extensionOrigin);
    await sendExtensionMessage(options, createOptionsMessage("settings.patch", { patch: {
      anki: { endpoint: http.ankiEndpoint }
    } }));
    const page = await context.newPage();
    await page.goto(http.pageUrl);
    await expect(page.locator("#glossa-overlay")).toBeAttached();
    await page.locator("main").evaluate(main => {
      main.innerHTML = `
        <table><tr><td><span><a href="#harbor">harbor</a> | <a href="#news">news</a> | <a href="#help">help</a></span></td>
          <td><a href="#account">account</a></td></tr></table>
        <ol itemtype="https://schema.org/BreadcrumbList"><li><a href="#article">lighthouse</a></li></ol>
        <article>
          <h1 id="article"><a href="#story">A lighthouse by the sea</a> <small>(coastline.org)</small></h1>
          <span><b>93 points</b> by <a href="#profile">archivist</a> <span title="2025-02-18T18:00">yesterday</span> | <a href="#thread">4 comments</a></span>
          <p>The <a href="#glacier">glacier</a> and the <a href="#crane">crane</a>.</p>
          <table><tr><th>Topic</th><td><a href="#archive">archive</a></td></tr></table>
        </article>`;
    });
    const before = await page.locator("main").textContent();
    await page.keyboard.press("Alt+g");
    for (const word of ["lighthouse", "glacier", "crane", "archive"]) {
      await expect(page.locator("article [data-glossa-surface=" + word + "]")).toHaveAttribute("data-glossa-status", "ready");
    }
    const controls = page.locator("main > table, main > ol, article > span, article > h1 small");
    await expect(controls.locator("glossa-word")).toHaveCount(0);

    await page.keyboard.down("Alt");
    try {
      await page.getByRole("link", { name: "harbor", exact: true }).click();
    } finally {
      await page.keyboard.up("Alt");
    }
    await expect(page.locator("#glossa-overlay").getByRole("status")).toContainText(/harbor.*已加入 Anki/);
    const notes = http.requests.ankiRequests.filter(request =>
      typeof request === "object" && request && "action" in request && request.action === "addNote");
    expect(notes).toMatchObject([{ params: { note: { fields: { Front: expect.stringContaining("harbor") } } } }]);
    expect(new URL(page.url()).hash).toBe("");
    await expect(controls.locator("glossa-word")).toHaveCount(0);
    await page.keyboard.press("Alt+g");
    await expect(page.locator("glossa-word")).toHaveCount(0);
    expect(await page.locator("main").textContent()).toBe(before);
  } finally {
    await close();
  }
});
