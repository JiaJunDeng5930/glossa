import { test as base, expect, type Page } from "@playwright/test";
import { launchExtensionFixture } from "../helpers/extensionFixture";

// Serve controlled page layouts to the unpacked extension. All content scripts
// run in Chrome's isolated world with the packaged word lists and dictionary.
type OpenReader = (html: string, options?: { width?: number; height?: number; csp?: string }) => Promise<Page>;
const test = base.extend<{ openReader: OpenReader }>({
  openReader: async ({}, use) => {
    const fixture = await launchExtensionFixture();
    try {
      await use(async (html, { width = 1024, height = 760, csp } = {}) => {
        const page = await fixture.context.newPage();
        await page.setViewportSize({ width, height });
        await page.route(fixture.http.pageUrl, route => route.fulfill({
          contentType: "text/html; charset=utf-8",
          headers: csp ? { "Content-Security-Policy": csp } : {},
          body: '<!doctype html><meta charset="utf-8"><style>body { margin: 18px; font: 19px/1.8 Georgia; }</style>' + html
        }));
        await page.goto(fixture.http.pageUrl);
        await expect(page.locator("#glossa-overlay")).toBeAttached();
        return page;
      });
    } finally {
      await fixture.close();
    }
  }
});

test("restores the original adjacent text nodes after repeated switches without changing copyable text", async ({ openReader }) => {
  const page = await openReader("<article><p></p></article>");
  const text = await page.locator("p").evaluate(p => {
    p.append("A lighthouse shines at dusk. ", "The glacier reaches the harbor.", " An old crane.");
    Reflect.set(window, "sources", [...p.childNodes]);
    return p.textContent;
  });
  const paragraph = page.locator("p");
  for (let pass = 0; pass < 3; pass++) {
    await page.keyboard.press("Alt+g");
    for (const word of ["lighthouse", "glacier", "harbor", "crane"]) {
      await expect(paragraph.locator('[data-glossa-surface="' + word + '"]')).toHaveAttribute("data-glossa-status", "ready");
    }
    expect(await paragraph.evaluate(p => {
      const range = document.createRange();
      range.selectNodeContents(p);
      const selection = getSelection()!;
      selection.removeAllRanges();
      selection.addRange(range);
      const copied = selection.toString();
      selection.removeAllRanges();
      return copied;
    })).toBe(text);
    await page.keyboard.press("Alt+g");
    await expect(paragraph.locator("[data-glossa-token]")).toHaveCount(0);
    expect(await paragraph.evaluate(p => {
      const sources = Reflect.get(window, "sources") as Text[];
      return p.childNodes.length === sources.length && sources.every((node, i) => p.childNodes[i] === node);
    })).toBe(true);
    expect(await paragraph.textContent()).toBe(text);
  }
});

test("follows a retained Text handle through framework writes and removal, including an unrelated sibling", async ({ openReader }) => {
  const page = await openReader("<article><p>The lighthouse is at the harbor.</p></article>");
  const paragraph = page.locator("p");
  await paragraph.evaluate(p => Reflect.set(window, "source", p.firstChild));
  await page.keyboard.press("Alt+g");
  await expect(paragraph.locator('[data-glossa-surface="harbor"]')).toBeVisible();
  await paragraph.evaluate(p => {
    p.append(" Keep this ending.");
    (Reflect.get(window, "source") as Text).data = "The glacier is in the distance.";
  });
  await expect(paragraph.locator('[data-glossa-surface="glacier"]')).toBeVisible();
  await expect(paragraph).toHaveText("The glacier is in the distance. Keep this ending.");
  await paragraph.evaluate(p => p.removeChild(Reflect.get(window, "source") as Text));
  await expect(paragraph).toHaveText("Keep this ending.");
  await expect(paragraph.locator('[data-glossa-surface="glacier"]')).toHaveCount(0);
  await page.keyboard.press("Alt+g");
  await expect(paragraph).toHaveText("Keep this ending.");
});

test("preserves normalized text and markup inserted by the page while glosses are open", async ({ openReader }) => {
  const page = await openReader("<article><p>We sail past the lighthouse.</p><p>The glacier is here.</p></article>");
  await page.keyboard.press("Alt+g");
  await expect(page.locator('[data-glossa-surface="lighthouse"]')).toBeVisible();
  await expect(page.locator('[data-glossa-surface="glacier"]')).toBeVisible();
  await page.locator("article").evaluate(article => {
    article.querySelector("p")!.normalize();
    const edit = document.createElement("em");
    edit.textContent = " yesterday";
    article.querySelector('[data-glossa-surface="glacier"] glossa-source')!.append(edit);
    Reflect.set(window, "edit", edit);
  });
  await expect(page.locator("article em")).toBeVisible();
  await page.keyboard.press("Alt+g");
  await expect(page.locator("article [data-glossa-token]")).toHaveCount(0);
  await expect(page.locator("article p")).toHaveText(["We sail past the lighthouse.", "The glacier yesterday is here."]);
  expect(await page.locator("em").evaluate(node => node === Reflect.get(window, "edit"))).toBe(true);
});

test("preserves a backwards selection across wrapping, new labels and clearing", async ({ openReader }) => {
  const page = await openReader("<p>A lighthouse shines.</p><p>The crane and the harbor.</p>");
  const selection = () => page.evaluate(() => {
    const selection = getSelection()!;
    return { text: selection.toString(), backwards: selection.anchorNode?.parentElement?.closest("p") === document.querySelector("p:last-of-type") };
  });
  await page.evaluate(() => {
    const paragraphs = document.querySelectorAll("p");
    getSelection()!.setBaseAndExtent(paragraphs[1]!.firstChild!, 23, paragraphs[0]!.firstChild!, 3);
  });
  const before = await selection();
  expect(before.backwards).toBe(true);
  expect(before.text).toContain("ighthouse");
  await page.keyboard.press("Alt+g");
  for (const word of ["lighthouse", "crane", "harbor"]) {
    await expect(page.locator('[data-glossa-surface="' + word + '"]')).toHaveAttribute("data-glossa-status", "ready");
  }
  expect(await selection()).toEqual(before);
  await page.keyboard.press("Alt+g");
  await expect(page.locator("[data-glossa-token]")).toHaveCount(0);
  expect(await selection()).toEqual(before);
});
