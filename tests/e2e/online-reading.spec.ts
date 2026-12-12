import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, test, type Page } from "@playwright/test";
import { createOptionsMessage } from "../../src/shared/messages";
import { launchExtensionFixture, openExtensionOriginPage, readExtensionDatabase, sendExtensionMessage } from "../helpers/extensionFixture";
import { deferred } from "../state-model/asyncHarness";

test("a slow first screen does not hold up a second screen or cache a mismatched answer", async () => {
  const first = deferred();
  const batches: string[][] = [];
  let malformed = true;
  const server = await mockService(async input => {
    if (!("items" in input)) return {};
    const words = input.items.map(item => item.token.surface);
    batches.push(words);
    if (words.includes("crane")) await first.promise;
    return { items: input.items.map(({ requestItemId, token }) => ({
      requestItemId,
      value: { targetText: malformed && token.surface === "lighthouse" ? "glacier" : token.surface, display: "释义" }
    })) };
  });
  const fixture = await launchExtensionFixture();
  try {
    const { context, extensionOrigin, http } = fixture;
    const extension = await openExtensionOriginPage(context, extensionOrigin);
    await sendExtensionMessage(extension, createOptionsMessage("settings.patch", { patch: {
      translation: { mode: "llm" }, ai: { provider: "glossa-backend", endpoint: server.origin }
    } }));
    const page = await context.newPage();
    await openArticle(page, http.pageUrl, '<p>The crane is here.</p><p style="margin-top:180vh">The glacier and the lighthouse.</p>');
    await expect.poll(() => batches).toEqual([["crane"]]);
    await page.locator("main p").last().scrollIntoViewIfNeeded();
    await expect(page.locator('[data-glossa-surface="glacier"]')).toHaveAttribute("data-glossa-status", "ready");
    const lighthouse = page.locator('[data-glossa-surface="lighthouse"]');
    await expect(lighthouse).toHaveAttribute("data-glossa-status", "error");
    await expect(page.locator('[data-glossa-surface="crane"]')).toHaveAttribute("data-glossa-status", "pending");
    first.resolve();
    await expect.poll(async () => (await readExtensionDatabase(extension)).glossCache.length).toBe(2);
    const beforeRetry = await readExtensionDatabase(extension);
    expect(beforeRetry.lexicon.some(word => word.lemma === "lighthouse")).toBe(false);

    malformed = false;
    const sent = batches.length;
    await page.keyboard.press("Alt+g");
    await expect(lighthouse).toHaveCount(0);
    await page.keyboard.press("Alt+g");
    await expect(lighthouse).toHaveAttribute("data-glossa-status", "ready");
    expect(batches.slice(sent)).toEqual([["lighthouse"]]);
  } finally {
    first.resolve();
    await fixture.close();
    await server.close();
  }
});

test("turning translation off cancels Jev and AI work while another tab keeps a shared word", async () => {
  const release = deferred();
  const sent: string[] = [];
  const cancelled: string[] = [];
  const server = await mockService(async (input, response) => {
    const word = "state" in input ? input.state.word.surface : "fallback";
    sent.push(word);
    response.on("close", () => { if (!response.writableEnded) cancelled.push(word); });
    await release.promise;
    return { answers: { dictionary_sense: { choice: "sense_1" } } };
  });
  const fixture = await launchExtensionFixture();
  try {
    const { context, extensionOrigin, http } = fixture;
    const extension = await openExtensionOriginPage(context, extensionOrigin);
    await sendExtensionMessage(extension, createOptionsMessage("settings.patch", { patch: {
      translation: { mode: "dictionary-jev", fallbackToLlm: true },
      jev: { endpoint: server.origin + "/jev", apiKey: "local-test" },
      ai: { provider: "glossa-backend", endpoint: server.origin }
    } }));
    const first = await context.newPage();
    const second = await context.newPage();
    const sentence = "<p>The crane is here.</p>";
    await openArticle(first, http.pageUrl, sentence + "<p>The glacier and the falcon near glossaunknownword.</p>");
    await expect(first.locator('[data-glossa-surface="glacier"]')).toHaveAttribute("data-glossa-status", "ready");
    await expect.poll(() => [...sent].sort()).toEqual(["crane", "falcon", "fallback"]);
    await openArticle(second, http.pageUrl, sentence);
    const shared = second.locator('[data-glossa-surface="crane"]');
    await expect(shared).toHaveAttribute("data-glossa-status", "pending");

    await first.keyboard.press("Alt+g");
    await expect(first.locator("glossa-word")).toHaveCount(0);
    await expect.poll(() => [...cancelled].sort()).toEqual(["falcon", "fallback"]);
    release.resolve();
    await expect(shared).toHaveAttribute("data-glossa-status", "ready");
    expect(sent).toHaveLength(3);
    await expect.poll(async () => (await readExtensionDatabase(extension)).glossCache).toMatchObject([{ targetText: "crane" }]);
  } finally {
    release.resolve();
    await fixture.close();
    await server.close();
  }
});

test("confirmed cards use the clicked occurrence even when the same spelling appears twice", async () => {
  const sentence = "She saw the saw.";
  const server = await mockService(async input => {
    if (!("token" in input)) return {};
    const { startOffset, endOffset } = input.token;
    const front = sentence.slice(0, startOffset) + "<b>saw</b>" + sentence.slice(endOffset);
    return { cards: [{ front, back: startOffset === 4 ? "看见" : "锯子" }] };
  });
  const fixture = await launchExtensionFixture({ sentence });
  try {
    const { context, extensionOrigin, http } = fixture;
    const extension = await openExtensionOriginPage(context, extensionOrigin);
    await sendExtensionMessage(extension, createOptionsMessage("settings.patch", { patch: {
      translation: { mode: "llm" }, ai: { provider: "glossa-backend", endpoint: server.origin },
      anki: { endpoint: http.ankiEndpoint }
    } }));
    const page = await context.newPage();
    await page.goto(http.pageUrl);
    await expect(page.locator("#glossa-overlay")).toBeAttached();
    const points = await page.locator("main").evaluate(main => [4, 12].map(start => {
      const range = document.createRange();
      range.setStart(main.firstChild!, start);
      range.setEnd(main.firstChild!, start + 3);
      const box = range.getBoundingClientRect();
      return [box.x + box.width / 2, box.y + box.height / 2] as const;
    }));
    for (const point of points) {
      await page.keyboard.down("Alt");
      try { await page.mouse.click(...point); }
      finally { await page.keyboard.up("Alt"); }
      await expect(page.locator('[data-glossa-feedback="card-success"], [role="dialog"]')).not.toHaveCount(0);
    }
    const confirm = page.getByRole("button", { name: "再加一张" });
    await expect(confirm).toBeVisible();
    expect(http.requests.ankiRequests).toHaveLength(1);
    await confirm.click();
    const note = (Front: string, Back: string) => ({ action: "addNote", params: { note: { fields: { Front, Back } } } });
    await expect.poll(() => http.requests.ankiRequests).toMatchObject([
      note("She <b>saw</b> the saw.", "看见"), note("She saw the <b>saw</b>.", "锯子")
    ]);
  } finally {
    await fixture.close();
    await server.close();
  }
});

async function openArticle(page: Page, url: string, article: string): Promise<void> {
  await page.route(url, route => route.fulfill({
    contentType: "text/html; charset=utf-8",
    body: `<!doctype html><main style="font:24px/2 Georgia">${article}</main>`
  }));
  await page.goto(url);
  await expect(page.locator("#glossa-overlay")).toBeAttached();
  await page.keyboard.press("Alt+g");
}

type ModelInput =
  | { items: Array<{ requestItemId: string; token: { surface: string } }> }
  | { state: { word: { surface: string } } }
  | { token: { startOffset: number; endOffset: number } };

async function mockService(reply: (input: ModelInput, response: ServerResponse) => Promise<unknown>) {
  const server = createServer(async (req, res) => {
    res.setHeader("access-control-allow-origin", "*");
    res.setHeader("access-control-allow-headers", "content-type, authorization");
    if (req.method !== "POST") return res.writeHead(204).end();
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    const output = await reply(JSON.parse(Buffer.concat(chunks).toString("utf8")), res);
    if (!res.destroyed) res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(output));
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  return {
    origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    async close() {
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  };
}
