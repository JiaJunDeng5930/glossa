import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { expect, test } from "@playwright/test";
import { launchExtensionFixture } from "../helpers/extensionFixture";

const landingUrl = pathToFileURL(resolve("website/public/index.html")).href;
const repository = "https://github.com/JiaJunDeng5930/glossa";
const release = repository + "/releases/latest";

for (const width of [320, 390, 740, 768, 1024, 1440]) {
  test(`landing page keeps the reading sample, navigation and install actions usable at ${width}px`, async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.setViewportSize({ width, height: width === 320 ? 568 : width < 500 ? 844 : width < 900 ? 650 : 900 });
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
    await page.getByRole("link", { name: /回到顶部/ }).click();
    await expect(navigation).toBeInViewport({ ratio: 1 });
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
  for (const [index, word, answer] of [[0, "dusk", "黄昏"], [1, "beam", "光束"], [2, "sailboat", "帆船"], [3, "lighthouse", "灯塔"]] as const) {
    const source = words.nth(index);
    await source.press("Enter");
    await expect(modal).toBeVisible();
    await expect(modal.locator("strong")).toHaveText(word);
    await expect(modal.locator("#answer")).toBeHidden();
    await expect(modal).toHaveAccessibleDescription(new RegExp(word + " 在这里是什么意思"));
    await expect(modal.locator("#front")).toHaveText(index < 2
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

test("selecting a word preserves the English text and a separate click still opens the card", async ({ page }) => {
  await page.goto(landingUrl);
  const passage = page.locator(".passage");
  const word = passage.locator("ruby").last();
  const box = (await word.boundingBox())!;
  const y = box.y + box.height * .6;
  await page.mouse.move(box.x + 1, y);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width - 1, y, { steps: 6 });
  await page.mouse.up();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(await page.evaluate(() => getSelection()?.toString())).toBe("lighthouse");
  expect(await passage.evaluate(node => {
    const selection = getSelection()!;
    selection.selectAllChildren(node);
    const text = selection.toString();
    selection.removeAllRanges();
    return text;
  })).toBe("At dusk, a pale beam of light crosses the bay. From the shore, we watch a sailboat pass the lighthouse and slowly fade from view.");
  await word.click();
  await expect(page.locator("#front strong")).toHaveText("lighthouse");
  await page.keyboard.press("Escape");
  await expect(word.getByRole("button")).toBeFocused();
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
  await expect(page.locator("#sense-word rt")).toHaveText("鹤");
});

test("picking a meaning updates only this sentence and the back of its preview", async ({ page }) => {
  const outbound: string[] = [];
  page.on("request", request => { if (request.url().startsWith("http")) outbound.push(request.url()); });
  await page.goto(landingUrl + "#details");
  const sample = page.getByRole("button", { name: "预览卡片" });
  for (const meaning of ["起重机", "鹤"]) {
    const choice = page.getByRole("button", { name: meaning, exact: true });
    await choice.click();
    await expect(choice).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator("#sense-word rt")).toHaveText(meaning);
    await expect(page.locator("#chosen")).toHaveText(meaning);
    await expect(page.locator(".passage rt")).toHaveText(["黄昏", "光束", "帆船", "灯塔"]);
    await sample.click();
    await expect(page.locator("#front")).toHaveText("A crane stood by the water.");
    await expect(page.locator("#front strong")).toHaveText("crane");
    await expect(page.locator("#answer")).toBeHidden();
    await page.getByRole("button", { name: "显示答案" }).click();
    await expect(page.locator("#answer")).toBeVisible();
    await expect(page.locator("#answer")).toHaveText(meaning);
    await page.getByRole("button", { name: "关闭卡片" }).click();
    await expect(sample).toBeFocused();
  }
  expect(outbound).toEqual([]);
});

test("on a short touchscreen the card and reveal control stay in place", async ({ browser }) => {
  const page = await browser.newPage({ viewport: { width: 569, height: 320 }, hasTouch: true, reducedMotion: "reduce" });
  try {
    await page.goto(landingUrl + "#story");
    await page.locator(".word").last().tap();
    const dialog = page.getByRole("dialog");
    const toggle = page.getByRole("button", { name: /显示答案|隐藏答案/ });
    const initial = await toggle.boundingBox();
    for (const visible of [true, false]) {
      await expect(dialog).toBeInViewport({ ratio: 1 });
      await expect(toggle).toBeInViewport({ ratio: 1 });
      await toggle.tap();
      await expect(toggle).toHaveAttribute("aria-expanded", String(visible));
      await expect(page.locator("#answer")).toBeVisible({ visible });
      expect(await toggle.boundingBox()).toEqual(initial);
    }
    await page.touchscreen.tap(2, 2);
    await expect(dialog).toBeHidden();
  } finally {
    await page.close();
  }
});

test("the sample shortcut respects focus, the visible passage, and the Mac Option key", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "userAgentData", { value: { platform: "macOS" } });
  });
  await page.goto(landingUrl);
  await expect(page.locator(".hint-shortcut")).toContainText("Option");
  await expect(page.locator("#install .keys")).toContainText("Option");
  await page.locator(".word").first().focus();
  await page.keyboard.press("Alt+g");
  const plain = page.getByRole("button", { name: "原文", exact: true });
  await expect(plain).toBeFocused();
  await expect(plain).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("Control+Alt+g");
  await expect(plain).toHaveAttribute("aria-pressed", "true");
  await page.evaluate(() => document.dispatchEvent(new KeyboardEvent("keydown", { altKey: true, code: "KeyG", key: "©" })));
  await expect(plain).toHaveAttribute("aria-pressed", "false");
  await page.getByRole("link", { name: "安装", exact: true }).click();
  await page.keyboard.press("Alt+g");
  await expect(plain).toHaveAttribute("aria-pressed", "false");
});

test("an installed extension honors the focused trial and still owns its shortcut elsewhere", async () => {
  const { context, http, worker, close } = await launchExtensionFixture();
  try {
    const page = await context.newPage();
    const url = http.origin + "/index.html";
    await page.route(http.origin + "/**", route => {
      const file = new URL(route.request().url()).pathname;
      return route.fulfill({ path: resolve("website/public", "." + file) });
    });
    await page.goto(url);
    await expect(page.locator("#glossa-overlay")).toBeAttached();
    const extensionEnabled = () => worker.evaluate(async address => {
      const [tab] = await chrome.tabs.query({ url: address });
      const state = await chrome.tabs.sendMessage(tab!.id!, { type: "glossa.getTranslationState" }, { frameId: 0 });
      return state.enabled;
    }, url);
    await expect.poll(extensionEnabled).toBe(false);
    const sample = page.locator("#story");
    await sample.getByRole("button", { name: "原文" }).click();
    await page.keyboard.press("Alt+g");
    await expect(sample.locator("rt:visible")).toHaveCount(4);
    await expect(page.locator("#glossa-overlay")).not.toHaveAttribute("data-glossa-selecting", "true");
    expect(await extensionEnabled()).toBe(false);
    await page.locator(".header-download").focus();
    await page.keyboard.press("Alt+g");
    await expect.poll(extensionEnabled).toBe(true);
    await expect(sample.locator("rt:visible")).toHaveCount(4);
    await expect(page.locator(".hero glossa-word")).toHaveCount(0);
    await page.keyboard.press("Alt+g");
    await expect.poll(extensionEnabled).toBe(false);
  } finally {
    await close();
  }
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
  const releaseCopy = page.getByRole("button", { name: "复制下载链接" });
  await releaseCopy.click();
  expect(await page.evaluate(() => Reflect.get(window, "__copied"))).toBe(release);
  await expect(page.locator("#release-status")).toContainText("下载链接已复制");
  await page.evaluate(() => { Object.defineProperty(navigator, "clipboard", { value: undefined }); });
  await page.getByRole("button", { name: "复制地址" }).click();
  expect(await page.evaluate(() => getSelection()?.toString())).toBe("chrome://extensions/");
  await expect(page.locator("#copy-status")).toContainText("手动复制");
  await page.setViewportSize({ width: 320, height: 568 });
  await releaseCopy.click();
  await expect(page.locator("#release-address")).toBeInViewport({ ratio: 1 });
  await expect(page.locator("#release-status")).toBeInViewport({ ratio: 1 });
  expect(await page.evaluate(() => getSelection()?.toString())).toBe(release);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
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
