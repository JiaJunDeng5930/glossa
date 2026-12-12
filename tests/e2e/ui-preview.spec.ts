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
    await page.setViewportSize({ width: 320, height: 1600 });
    const harbor = page.locator('article [data-glossa-surface="harbor"]');
    await expect(harbor.getByRole("button")).toHaveAttribute("data-glossa-visual", "港");
    const gap = await harbor.evaluate(word => {
      const comma = document.createRange();
      comma.setStart(word.nextSibling!, 0);
      comma.setEnd(word.nextSibling!, 1);
      return comma.getBoundingClientRect().left - word.querySelector("glossa-source")!.getBoundingClientRect().right;
    });
    expect(Math.abs(gap)).toBeLessThan(1);
    const paragraph = harbor.locator("xpath=ancestor::p[1]");
    await paragraph.evaluate(node => { (node as HTMLElement).style.fontSize = "42px"; });
    await expect(harbor.getByRole("button")).toHaveAttribute("data-glossa-visual", "港、避难所");
    await paragraph.evaluate(node => { (node as HTMLElement).style.fontSize = ""; });
    await expect(harbor.getByRole("button")).toHaveAttribute("data-glossa-visual", "港");
    await page.setViewportSize({ width: 1280, height: 800 });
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
    await expect(page.locator("#translate-page")).toHaveAccessibleName("停止翻译");
    await page.locator("#translate-page").click();
    await expect(page).toHaveURL(base + "/reading");
    await expect(page.locator("#switch")).toBeEnabled();
    await expect(word).toHaveCount(0);
    await page.keyboard.press("Alt+g");
    await expect(word).toBeVisible();
    await page.keyboard.press("Alt+g");
    await expect(word).toHaveCount(0);
    await page.getByRole("link", { name: "弹窗" }).click();
    await expect(page.locator("#translate-page")).toHaveAccessibleName("翻译本页");
    await page.locator("#translate-page").click();
    await expect(word).toHaveAttribute("data-glossa-status", "ready");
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
