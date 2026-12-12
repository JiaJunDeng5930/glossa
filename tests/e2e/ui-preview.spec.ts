import { expect, test } from "@playwright/test";
import type { Server } from "node:http";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { resolve } from "node:path";

test("the developer preview exercises the built reader, popup, settings and guide without external requests", async ({ page }) => {
  const { createPreviewServer } = await import(resolve("scripts/serve-ui-preview.mjs"));
  const server: Server = createPreviewServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = "http://127.0.0.1:" + (server.address() as AddressInfo).port;
  const unexpected: string[] = [];
  page.on("pageerror", error => unexpected.push(error.message));
  page.on("request", request => {
    if (!request.url().startsWith(base + "/") || request.method() === "POST") unexpected.push(request.url());
  });
  try {
    await page.goto(base);
    const word = page.locator('article [data-glossa-surface="lighthouse"]').first();
    await expect(word).toHaveAttribute("data-glossa-status", "ready");
    await page.locator("article p").nth(1).scrollIntoViewIfNeeded();
    const wipes = page.locator('article [data-glossa-surface="wipes"]');
    await expect(wipes).toHaveAttribute("data-glossa-display", "擦");
    await wipes.getByRole("button").click();
    await expect(page.getByRole("dialog", { name: /wipes/ })).toContainText("抹布");
    await page.keyboard.press("Escape");
    for (const surface of ["sees", "seconds", "catches", "carries"]) {
      await expect(page.locator('article [data-glossa-surface="' + surface + '"]')).toHaveCount(0);
    }
    await page.locator("#switch").click();
    await expect(word).toHaveCount(0);
    await page.keyboard.press("Alt+g");
    await expect(word).toBeVisible();
    await page.keyboard.down("Alt");
    await word.click();
    await page.keyboard.up("Alt");
    await expect(word).toHaveAttribute("data-glossa-feedback", "card-success");
    await page.locator("#theme").click();
    await expect(page.locator("body")).toHaveClass("dark");
    await page.getByRole("link", { name: "弹窗" }).click();
    await expect(page.locator("#translate-page")).toBeEnabled();
    await page.locator("#translate-page").click();
    await expect(page).toHaveURL(base + "/reading");
    await expect(page.locator("#switch")).toBeEnabled();
    await expect(word).toHaveCount(0);
    await page.getByRole("link", { name: "设置" }).click();
    await expect(page.locator("#known-words-summary")).toContainText("已掌握");
    const select = page.locator("select[name=knownWordList]");
    await select.selectOption("cet4");
    await page.locator("#save-settings").click();
    await expect(page.locator("#save-settings")).toHaveAttribute("data-state", /saved|clean/);
    await page.reload();
    await expect(select).toHaveValue("cet4");
    await page.locator("#test-anki").click();
    await expect(page.locator("#test-anki")).toHaveAttribute("data-state", "success");
    await page.goto(base + "/onboarding/onboarding.html");
    await expect(page.locator("#quick-start")).toBeEnabled();
    await page.locator("#quick-start").click();
    await expect(page.locator("#smart-heading")).not.toBeVisible();
    expect(unexpected).toEqual([]);
  } finally {
    server.closeAllConnections();
    server.close();
  }
});
