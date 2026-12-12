import { expect, test } from "@playwright/test";
import { createOptionsMessage } from "../../src/shared/messages";
import { launchExtensionFixture, openExtensionOriginPage, sendExtensionMessage } from "../helpers/extensionFixture";

test("clocks, live prices and non-English widgets leave the article alone until they contain English", async () => {
  const { context, http, close } = await launchExtensionFixture();
  try {
    const page = await context.newPage();
    const scans: string[] = [];
    let initialGlossesDone = false;
    page.on("console", async message => {
      if (!message.text().startsWith("[glossa-trace]")) return;
      const event = await message.args()[1]?.jsonValue().catch(() => undefined);
      if (event?.operation === "content.scan") scans.push(event.details.reason);
      if (event?.operation === "content.scan.done" && event.details.reason === "shortcut") initialGlossesDone = true;
    });
    await page.goto(http.pageUrl);
    await expect(page.locator("#glossa-overlay")).toBeAttached();
    await page.locator("main").evaluate(main => {
      main.innerHTML = `
        <p>A lighthouse by the sea.</p>
        <aside><time>00:00</time></aside>
        <table><tr><th>Stock prices</th><td>123</td><td>456</td></tr></table>
        <span>上海气温 10°</span><news-feed></news-feed>
        <p style="margin-top:150vh">A distant volcano.</p>`;
      main.querySelector("news-feed")!.attachShadow({ mode: "open" }).innerHTML = "<i>12</i>";
    });
    await page.keyboard.press("Alt+g");
    await expect(page.locator("[data-glossa-surface=lighthouse]")).toHaveAttribute("data-glossa-status", "ready");
    await expect.poll(() => initialGlossesDone && scans.includes("shortcut")).toBe(true);
    // A ready label can still be waiting for its first paint. Let the browser
    // apply the new line height before measuring unrelated clock updates.
    await page.evaluate(async () => {
      await new Promise(requestAnimationFrame);
      await new Promise(requestAnimationFrame);
    });
    const initial = scans.length;
    await page.evaluate(async () => {
      const clock = document.querySelector("time")!.firstChild as Text;
      const cells = document.querySelectorAll("td");
      const weather = document.querySelector("main > span")!;
      const shadow = document.querySelector("news-feed")!.shadowRoot!.querySelector("i")!;
      for (let i = 10; i < 30; i++) {
        clock.data = "00:" + i;
        for (const cell of cells) cell.textContent = String(100 + i);
        weather.textContent = "上海气温 " + i + "°";
        shadow.textContent = String(i);
        await new Promise(requestAnimationFrame);
      }
    });
    expect(scans.slice(initial)).toEqual([]);

    const clock = await page.locator("time").evaluateHandle(element => element.firstChild as Text);
    await clock.evaluate(node => { node.data = "A glacier in the distance."; });
    await expect(page.locator("[data-glossa-surface=glacier]")).toHaveAttribute("data-glossa-status", "ready");
    await clock.evaluate(node => { node.data = "00:30"; });
    await expect(page.locator("time")).toHaveText("00:30");
    await expect(page.locator("[data-glossa-surface=glacier]")).toHaveCount(0);

    await page.evaluate(() => {
      document.querySelector("td")!.textContent = "The crane is here.";
      document.querySelector("news-feed")!.shadowRoot!.querySelector("i")!.textContent = "A quiet harbor.";
    });
    for (const word of ["crane", "harbor"]) {
      await expect(page.locator("[data-glossa-surface=" + word + "]")).toHaveAttribute("data-glossa-status", "ready");
    }
    const feed = await page.locator("news-feed").evaluateHandle(host => host);
    await feed.evaluate(host => host.remove());
    await expect(page.locator("[data-glossa-surface=harbor]")).toHaveCount(0);
    await feed.evaluate(host => {
      host.shadowRoot!.querySelector("i")!.textContent = "A falcon in the sky.";
      document.querySelector("main > span")!.after(host);
    });
    await expect(page.locator("[data-glossa-surface=falcon]")).toBeVisible();
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    await expect(page.locator("[data-glossa-surface=volcano]")).toBeVisible();
    await page.keyboard.press("Alt+g");
    await expect(page.locator("glossa-word")).toHaveCount(0);
    await expect(page.locator("time")).toHaveText("00:30");
    await expect(page.locator("news-feed i")).toHaveText("A falcon in the sky.");
  } finally {
    await close();
  }
});

test("numeric edits across inline tags still update the sentence in the request", async () => {
  const { context, extensionOrigin, http, close } = await launchExtensionFixture();
  try {
    const origin = await openExtensionOriginPage(context, extensionOrigin);
    await sendExtensionMessage(origin, createOptionsMessage("settings.patch", { patch: {
      translation: { mode: "llm" },
      ai: { provider: "glossa-backend", endpoint: http.aiEndpoint }
    } }));
    const page = await context.newPage();
    await page.goto(http.pageUrl);
    await expect(page.locator("#glossa-overlay")).toBeAttached();
    await page.locator("main").evaluate(main => {
      main.innerHTML = "<p>A <b>crane</b> can lift <em>100</em> tons.</p><news-feed></news-feed>";
      main.querySelector("news-feed")!.attachShadow({ mode: "open" }).innerHTML =
        "The <strong>lighthouse</strong> is <em>350</em> meters away.";
    });
    const expectSentence = (word: string, sentence: string) => expect.poll(() => http.requests.glossRequests).toContainEqual(
      expect.objectContaining({ items: expect.arrayContaining([
        expect.objectContaining({ token: expect.objectContaining({ surface: word }), sentence })
      ]) })
    );
    await page.keyboard.press("Alt+g");
    await expectSentence("crane", "A crane can lift 100 tons.");
    await expectSentence("lighthouse", "The lighthouse is 350 meters away.");
    // Seeing a gloss normally marks its lemma as known. Let both words
    // participate in another request so we can check the new context.
    for (const lemma of ["crane", "lighthouse"]) {
      await expect(page.locator("[data-glossa-surface=" + lemma + "]")).toHaveAttribute("data-glossa-status", "ready");
      await sendExtensionMessage(origin, createOptionsMessage("known.words.remove", { lemma }));
    }
    await page.evaluate(() => {
      (document.querySelector("em")!.firstChild as Text).data = "200";
    });
    await expectSentence("crane", "A crane can lift 200 tons.");
    await page.evaluate(() => {
      document.querySelector("news-feed")!.shadowRoot!.querySelector("em")!.textContent = "400";
    });
    await expectSentence("lighthouse", "The lighthouse is 400 meters away.");
  } finally {
    await close();
  }
});

test("shrinking a numeric panel reveals more lines of a paragraph already in view", async () => {
  const { context, http, close } = await launchExtensionFixture();
  try {
    const page = await context.newPage();
    await page.setViewportSize({ width: 800, height: 360 });
    await page.goto(http.pageUrl);
    await expect(page.locator("#glossa-overlay")).toBeAttached();
    await page.locator("main").evaluate(main => {
      main.style.cssText = "font: 19px/30px Georgia";
      main.innerHTML = '<header style="white-space:pre"></header>' +
        '<p style="margin:0">A lighthouse by the sea.<br><br><br><br><br>An enormous glacier in the distance.</p>';
      main.querySelector("header")!.textContent = "00:01\n".repeat(8) + "00:01";
    });
    await page.keyboard.press("Alt+g");
    await expect(page.locator("[data-glossa-surface=lighthouse]")).toHaveAttribute("data-glossa-status", "ready");
    const glacier = page.locator("[data-glossa-surface=glacier]");
    await expect(glacier).toHaveCount(0);
    await page.locator("header").evaluate(header => { (header.firstChild as Text).data = "00:02"; });
    await expect(glacier).toBeVisible();
  } finally {
    await close();
  }
});

test("CSS-masked words stay out of page glosses, selection, source sentences and cards", async () => {
  const { context, extensionOrigin, http, close } = await launchExtensionFixture({ targetWord: "crane" });
  try {
    const origin = await openExtensionOriginPage(context, extensionOrigin);
    const settings = await sendExtensionMessage(origin, createOptionsMessage("settings.patch", { patch: {
      translation: { mode: "llm" },
      ai: { provider: "glossa-backend", endpoint: http.aiEndpoint },
      anki: { endpoint: http.ankiEndpoint }
    } }));
    expect(settings).toMatchObject({ type: "settings.response" });

    const page = await context.newPage();
    await page.goto(http.pageUrl);
    await expect(page.locator("#glossa-overlay")).toBeAttached();
    await page.locator("main").evaluate(main => {
      main.innerHTML = `
        <style>.masked { -webkit-text-security: disc }</style>
        <p>A <span class="masked"><i>lantern</i></span> crane can lift <span style="-webkit-text-security: square">ember</span> today.</p>
        <p>A <masked-value>beacon</masked-value> glacier is by the sea.</p>
        <p style="-webkit-text-security: circle">The lighthouse is here.</p>`;
      main.querySelector("masked-value")!.attachShadow({ mode: "open" }).innerHTML =
        '<slot style="-webkit-text-security: circle"></slot>';
    });

    await page.keyboard.press("Alt+g");
    const word = page.locator('[data-glossa-surface="crane"]');
    for (const name of ["crane", "glacier"]) {
      await expect(page.locator('[data-glossa-surface="' + name + '"]')).toHaveAttribute("data-glossa-status", "ready");
    }
    const privateText = /lantern|ember|beacon|lighthouse/i;
    expect(JSON.stringify(http.requests.glossRequests)).not.toMatch(privateText);
    await expect(page.locator("glossa-word")).toHaveCount(2);

    await page.keyboard.down("Alt");
    try {
      await page.locator(".masked i").click();
      await page.locator("masked-value").click();
      await word.locator("glossa-source").click();
    } finally {
      await page.keyboard.up("Alt");
    }
    await expect(word).toHaveAttribute("data-glossa-feedback", "card-success");
    expect(http.requests.ankiCardRequests).toHaveLength(1);
    expect(JSON.stringify(http.requests.ankiCardRequests)).toContain("crane");
    expect(JSON.stringify(http.requests)).not.toMatch(privateText);

    const mask = page.locator("main p span").first();
    await mask.evaluate(element => element.classList.remove("masked"));
    await expect(mask.locator("glossa-word")).toHaveAttribute("data-glossa-status", "ready");
    await mask.evaluate(element => element.classList.add("masked"));
    await expect(mask.locator("glossa-word")).toHaveCount(0);
    await expect(mask).toHaveText("lantern");
  } finally {
    await close();
  }
});
