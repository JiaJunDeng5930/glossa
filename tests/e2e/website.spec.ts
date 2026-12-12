import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { expect, test } from "@playwright/test";

const landingUrl = pathToFileURL(resolve("website/public/index.html")).href;
const repository = "https://github.com/JiaJunDeng5930/glossa";
const release = repository + "/releases/latest";

for (const width of [320, 390, 768, 1024, 1440]) {
  test(`landing page keeps the reading sample, navigation and install actions usable at ${width}px`, async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.setViewportSize({ width, height: width < 500 ? 844 : 900 });
    await page.goto(landingUrl);
    const navigation = page.getByRole("navigation", { name: "主导航" });
    await expect(navigation).toHaveCount(1);
    const links = navigation.getByRole("link");
    expect(await links.evaluateAll(nodes => nodes.map(node => node.getAttribute("href")))).toEqual([
      "#story", "#details", "#install", repository
    ]);
    const geometries = await page.evaluate(() => {
      const rect = (selector: string) => document.querySelector(selector)!.getBoundingClientRect();
      return {
        width: document.documentElement.scrollWidth,
        fits: document.querySelector("h1")!.scrollWidth <= document.querySelector("h1")!.clientWidth,
        firstDemoVisible: rect(".word").top < innerHeight,
        headerClear: rect(".button-primary").top > rect(".site-header").bottom,
        images: [...document.images].every(image => image.naturalWidth > 0)
      };
    });
    expect(geometries).toMatchObject({ width, fits: true, headerClear: true, images: true });
    expect(geometries.firstDemoVisible).toBe(true);
    await expect(page.locator(".intro .button-primary")).toHaveAttribute("href", release);
    await expect(page.locator("#install .button-primary")).toHaveAttribute("href", release);
    await expect(page.locator(".header-download")).toHaveAttribute("href", release);
    await expect(page.locator(".site-footer a").first()).toHaveAttribute("href", repository);

    await page.keyboard.press("Tab");
    await expect(page.getByRole("link", { name: "跳到正文" })).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(page.getByRole("link", { name: "Glossa 首页" })).toBeFocused();
    for (const link of await links.all()) {
      await page.keyboard.press("Tab");
      await expect(link).toBeFocused();
      await expect(link).toBeInViewport({ ratio: 1 });
      expect(await link.evaluate(node => node.matches(":focus-visible"))).toBe(true);
    }
    for (const id of ["#story", "#details", "#install"]) {
      await navigation.locator(`a[href="${id}"]`).press("Enter");
      await expect(page).toHaveURL(landingUrl + id);
      await expect(page.locator(id).getByRole("heading").first()).toBeInViewport();
    }
    expect(errors).toEqual([]);
  });
}

test("readers switch the sample, open a word and reveal only the corresponding answer", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(landingUrl);
  const sample = page.locator("#story");
  const words = sample.locator(".word");
  const labels = sample.locator("rt");
  await expect(labels).toHaveText(["黄昏", "光束", "帆船", "灯塔"]);
  const bottom = await sample.evaluate(node => node.getBoundingClientRect().bottom);
  await sample.getByRole("button", { name: "原文" }).click();
  await expect(labels.first()).toBeHidden();
  await expect(words.first()).toBeDisabled();
  expect(await sample.evaluate(node => node.getBoundingClientRect().bottom)).toBeCloseTo(bottom, 0);
  await page.keyboard.press("Alt+g");
  await expect(labels.first()).toBeVisible();
  await expect(sample.getByRole("button", { name: "标注" })).toHaveAttribute("aria-pressed", "true");

  const modal = page.getByRole("dialog", { name: "Anki 卡片预览" });
  for (const [index, word, answer] of [[0, "dusk", "黄昏"], [3, "lighthouse", "灯塔"]] as const) {
    const source = words.nth(index);
    await source.press("Enter");
    await expect(modal).toBeVisible();
    await expect(modal.locator("strong")).toHaveText(word);
    await expect(modal.locator("#answer")).toBeHidden();
    await expect(modal.locator("#front")).toHaveText(index === 0
      ? "At dusk, a pale beam of light crosses the bay."
      : "From the shore, we watch a sailboat pass the lighthouse and slowly fade from view.");
    await expect(modal.getByRole("button", { name: "显示答案" })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(modal.locator("#answer")).toHaveText(answer);
    await expect(modal.locator("#answer")).toBeVisible();
    expect(await modal.evaluate(node => node.getAnimations().length)).toBe(0);
    await page.keyboard.press("Escape");
    await expect(source).toBeFocused();
  }
});

test("switching lists hides familiar meanings and leaves the source and other examples intact", async ({ page }) => {
  await page.goto(landingUrl + "#details");
  const exercise = page.locator(".level-text");
  const text = await exercise.textContent();
  for (const [name, count] of [["四级", 1], ["高中", 2], ["初中", 3]] as const) {
    await page.getByRole("button", { name, exact: true }).click();
    await expect(exercise.locator("rt:visible")).toHaveCount(count);
    expect(await exercise.textContent()).toBe(text);
    await expect(page.locator(".passage rt:visible")).toHaveCount(4);
  }
  await page.getByRole("button", { name: "预览卡片" }).click();
  await expect(page.locator("#front strong")).toHaveText("dusk");
  await page.getByRole("button", { name: "关闭卡片" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("the installation address can be copied or selected if clipboard access is unavailable", async ({ page }) => {
  await page.goto(landingUrl + "#install");
  await page.evaluate(() => {
    Object.defineProperty(navigator, "clipboard", {
      configurable: true, value: { async writeText(text: string) { Reflect.set(window, "__copied", text); } }
    });
  });
  await page.getByRole("button", { name: "复制地址" }).click();
  expect(await page.evaluate(() => Reflect.get(window, "__copied"))).toBe("chrome://extensions/");
  await expect(page.locator("#copy-status")).toContainText("地址已复制");
  await page.evaluate(() => { Object.defineProperty(navigator, "clipboard", { value: undefined }); });
  await page.getByRole("button", { name: "复制地址" }).click();
  expect(await page.evaluate(() => getSelection()?.toString())).toBe("chrome://extensions/");
  await expect(page.locator("#copy-status")).toContainText("手动复制");
});

test("the article and installation guide work without JavaScript", async ({ browser }) => {
  const page = await browser.newPage({ javaScriptEnabled: false, viewport: { width: 320, height: 740 } });
  try {
    await page.goto(landingUrl);
    await expect(page.locator(".passage rt").last()).toBeVisible();
    await expect(page.getByRole("link", { name: "下载最新版本" })).toHaveAttribute("href", release);
    await expect(page.locator("#address")).toHaveText("chrome://extensions/");
    await page.locator("summary").first().click();
    await expect(page.locator("details[open] p")).toBeVisible();
  } finally {
    await page.close();
  }
});
