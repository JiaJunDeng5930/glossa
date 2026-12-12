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

test("offline phrases follow their own occurrence across inline markup, including on a cached reread", async ({ openReader }) => {
  const page = await openReader(`<article>
    <p>A <em>beam</em> of <strong>light</strong> crossed the wooden beam.</p>
    <p>The crane lifts a box. The crane flies past.</p>
    <p>At dusk a lighthouse <em>keeper</em> saw a child on deck, waving.</p>
  </article>`);
  const text = await page.locator("article").textContent();
  const labels = [["beam", "光线", "横梁"], ["crane", "起重机", "鹤"], ["keeper", "看守人"], ["waving", "挥手示意"]] as const;
  for (let pass = 0; pass < 2; pass++) {
    await page.keyboard.press("Alt+g");
    for (const [word, ...expected] of labels) {
      const items = page.locator('[data-glossa-surface="' + word + '"]');
      for (const [index, meaning] of expected.entries()) {
        await expect(items.nth(index)).toHaveAttribute("data-glossa-display", meaning);
      }
    }
    await expect(page.locator("article")).toHaveText(text!);
    const first = page.locator('[data-glossa-surface="beam"]').first().getByRole("button");
    await first.click();
    await expect(page.getByRole("dialog").getByRole("button", { name: "横梁", exact: true })).toBeVisible();
    await page.keyboard.press("Escape");
    await page.keyboard.press("Alt+g");
    await expect(page.locator("[data-glossa-token]")).toHaveCount(0);
  }
});

test("keeps short Chinese labels in the line and complete dictionary details on demand", async ({ openReader }) => {
  const page = await openReader(`<article><p>The browser opens Wikipedia in a second tab. Check the server port for the app.</p></article>`, { width: 390 });
  await page.keyboard.press("Alt+g");
  const entry = (word: string) => page.locator('[data-glossa-surface="' + word + '"]');
  const dialog = page.getByRole("dialog");
  for (const [word, display, choice] of [
    ["browser", "浏览器", /^吃嫩叶的动物$/],
    ["Wikipedia", "维基百科", /维基百科（一个基于wiki/],
    ["port", "端口", /^\[计\] 端口$/]
  ] as const) {
    const label = entry(word).getByRole("button");
    await expect(label).toHaveAttribute("data-glossa-visual", display);
    await label.click();
    await expect(dialog.getByRole("button", { name: choice })).toHaveCount(1);
    if (word === "port") {
      await dialog.getByRole("button", { name: choice }).click();
      await expect(label).toHaveAttribute("data-glossa-visual", "端口");
      await label.click();
      await expect(dialog.getByRole("button", { name: choice })).toHaveAttribute("aria-pressed", "true");
    }
    await page.keyboard.press("Escape");
    await expect(label).toBeFocused();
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

test("keeps definitions, source links and print behavior on pages with restrictive policies and global resets", async ({ openReader }) => {
  const page = await openReader(`
    <style>
      #post { font: italic 23px/1.2 Georgia; background: #212226; color: white; padding: 18px }
      #post a { color: rgb(125, 199, 241); text-decoration: underline 2px }
      #post *:not(a) {
        padding: 0 !important; background: none !important; margin: 0 !important;
        display: inline !important; white-space: inherit !important; position: static !important;
        overflow: visible !important; font: inherit !important;
      }
      #post [role=button] { display: none !important; pointer-events: none !important }
      #post *::before, #post *::after { content: none !important; display: none !important }
    </style>
    <article id="post">We saw a <a href="#harbor">crane</a> by the lighthouse.</article>
    <button>Continue</button><div id="harbor"></div>`, {
    csp: "default-src 'none'; style-src 'unsafe-inline'; connect-src 'none'; require-trusted-types-for 'script'"
  });
  await page.keyboard.press("Alt+g");
  const word = page.locator('a [data-glossa-surface=crane]');
  const label = word.locator('glossa-label');
  const source = word.locator('glossa-source');
  await expect(label).toHaveAttribute("role", "button");
  await expect(label).toBeVisible();
  expect(await label.evaluate(node => {
    const before = getComputedStyle(node, "::before");
    return before.display !== "none" && before.content !== "none" && before.content !== '""';
  })).toBe(true);
  expect(await source.evaluate(node => {
    const style = getComputedStyle(node);
    return [style.fontStyle, style.fontSize, style.color, style.textDecorationLine];
  })).toEqual(["italic", "23px", "rgb(125, 199, 241)", "underline"]);
  const labelBox = (await label.boundingBox())!;
  const sourceBox = (await source.boundingBox())!;
  expect(labelBox.y + labelBox.height).toBeLessThanOrEqual(sourceBox.y + 1);
  await label.click();
  await expect(page.getByRole("dialog")).toBeVisible();
  expect(new URL(page.url()).hash).toBe("");
  await page.emulateMedia({ media: "print" });
  await expect(page.locator("glossa-label:visible")).toHaveCount(0);
  await expect(page.locator("[data-glossa-expanded-gloss]")).not.toBeVisible();
  await expect(page.locator("article")).toHaveText("We saw a crane by the lighthouse.");
  await page.emulateMedia({ media: "screen" });
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(label).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.locator("body > button").focus();
  await page.keyboard.press("Escape");
  await expect(page.locator("body > button")).toBeFocused();
  await source.click();
  expect(new URL(page.url()).hash).toBe("#harbor");
});

test("respects clipping through nested markup and leaves editor and control subtrees intact", async ({ openReader }) => {
  const page = await openReader(`
    <style>
      .clipped { width: 8em; white-space: nowrap; overflow: hidden; text-overflow: ellipsis }
      .preview { width: 8em; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden }
      .flex { display: flex; gap: 16px }
      .matrix { display: grid; grid-template-columns: 1fr 1fr; }
      .pass { display: contents }
    </style>
    <article>
      <div class="clipped"><a href="#"><b>lighthouse and harbor</b></a></div>
      <div class="preview"><i>glacier</i> in a <span>quasar</span> photograph.</div>
      <div class="flex"><span class="pass">nebula</span><p>crane</p></div>
      <div class="matrix">quartz<p>archive</p></div>
      <nav>compass</nav><pre>falcon</pre><code>reef</code>
      <div contenteditable><span>keystone</span></div>
      <label role="textbox">heron</label><button>spruce</button>
      <aside aria-hidden="true">thunderstorm</aside><span translate="no">cabinet</span>
    </article>`);
  const protectedElements = page.locator(".clipped,.preview,.pass,nav,pre,code,[contenteditable],label,button,aside,span[translate=no]");
  const before = await protectedElements.evaluateAll(nodes => nodes.map(node => node.outerHTML));
  await page.keyboard.press("Alt+g");
  for (const word of ["archive", "crane"]) {
    await expect(page.locator('[data-glossa-surface="' + word + '"]')).toHaveAttribute("data-glossa-status", "ready");
  }
  await expect(page.locator("article glossa-word")).toHaveCount(2);
  expect(await protectedElements.evaluateAll(nodes => nodes.map(node => node.outerHTML))).toEqual(before);
});

test("keeps labels aligned in narrow tables, mixed-direction lists and zoomed columns", async ({ openReader }) => {
  const page = await openReader(`
    <style>
      article { zoom: 1.25; line-height: 1.05 }
      table { table-layout: fixed; width: 100% }
      td { width: 33%; overflow-wrap: anywhere; padding: 0 }
      .columns { columns: 2; column-gap: 10px; overflow-wrap: anywhere }
      li { list-style-position: inside }
    </style>
    <article>
      <table><tr><td>lighthouse</td><td>glacier</td><td>harbor</td></tr></table>
      <ul dir="rtl"><li>الشمس crane تشرق</li></ul>
      <div class="columns"><p>A quasar.</p><p>The archive.</p></div>
    </article>`, { width: 360 });
  const text = await page.locator("article").textContent();
  await page.keyboard.press("Alt+g");
  await expect(page.locator('glossa-word[data-glossa-status=ready]')).toHaveCount(6);
  const errors = await page.locator("glossa-word").evaluateAll(words => words.map(word => {
    const label = word.querySelector("glossa-label")!.getBoundingClientRect();
    const source = word.querySelector("glossa-source")!.getBoundingClientRect();
    const parent = word.parentElement!.getBoundingClientRect();
    const within = label.left >= parent.left - 1 && label.right <= parent.right + 1;
    const aligned = Math.abs((label.left + label.right) - (source.left + source.right)) < 4;
    if (!within || !aligned || label.width === 0 || label.height === 0 || label.bottom > source.top + 1) {
      return { word: word.textContent, label: label.toJSON(), source: source.toJSON(), within, aligned };
    }
  }).filter(Boolean));
  expect(errors).toEqual([]);
  expect(await page.locator("article").textContent()).toBe(text);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test("discovers a component upgraded after activation and follows later rewrites inside nested open roots", async ({ openReader }) => {
  const page = await openReader(`
    <style>late-reader { display: block }</style>
    <p>The lighthouse is here.</p>
    <late-reader></late-reader>
    <section id="sealed"></section>`);
  await page.keyboard.press("Alt+g");
  await expect(page.locator("[data-glossa-surface=lighthouse]")).toHaveAttribute("data-glossa-status", "ready");
  await page.evaluate(() => {
    const hidden = document.querySelector("#sealed")!.attachShadow({ mode: "closed" });
    hidden.innerHTML = "<p>A distant quasar.</p>";
    Reflect.set(window, "sealed", hidden);
    customElements.define("late-reader", class extends HTMLElement {
      connectedCallback() {
        const column = document.createElement("section");
        column.attachShadow({ mode: "open" }).innerHTML = "<p>A glacier reaches the sea.</p>";
        this.attachShadow({ mode: "open" }).append(column);
      }
    });
  });
  const article = page.locator("late-reader p");
  await expect(article.locator("[data-glossa-surface=glacier]")).toHaveAttribute("data-glossa-status", "ready");
  await article.evaluate(p => { p.textContent = "A crane at the harbor."; });
  await expect(article.locator("[data-glossa-surface=crane]")).toBeVisible();
  await expect(article.locator("[data-glossa-surface=glacier]")).toHaveCount(0);
  await expect(article).toHaveText("A crane at the harbor.");
  expect(await page.evaluate(() => (Reflect.get(window, "sealed") as ShadowRoot).innerHTML)).toBe("<p>A distant quasar.</p>");
  await page.keyboard.press("Alt+g");
  await expect(article.locator("glossa-word")).toHaveCount(0);
  await expect(article).toHaveText("A crane at the harbor.");
});

test("honors slot visibility when an article moves between a visible column and a hidden one", async ({ openReader }) => {
  const page = await openReader(`
    <reader-chapters>
      <p slot="open">A lighthouse at dusk.</p>
      <p slot="next">An enormous glacier.</p>
    </reader-chapters>`);
  await page.locator("reader-chapters").evaluate(host => {
    host.attachShadow({ mode: "open" }).innerHTML = '<slot name="open"></slot><aside aria-hidden="true"><slot name="next"></slot></aside>';
  });
  await page.keyboard.press("Alt+g");
  await expect(page.locator("[data-glossa-surface=lighthouse]")).toHaveAttribute("data-glossa-status", "ready");
  await expect(page.locator("[slot=next] glossa-word")).toHaveCount(0);
  await page.locator("reader-chapters").evaluate(host => {
    const [first, second] = host.querySelectorAll("p");
    first!.slot = "next";
    second!.slot = "open";
  });
  await expect(page.locator("[data-glossa-surface=glacier]")).toHaveAttribute("data-glossa-status", "ready");
  await expect(page.locator("[slot=next] glossa-word")).toHaveCount(0);
  await page.locator("reader-chapters").evaluate(host => {
    host.shadowRoot!.querySelector('[name=open]')!.setAttribute("name", "other");
  });
  await expect(page.locator("reader-chapters glossa-word")).toHaveCount(0);
  await page.locator("reader-chapters").evaluate(host => {
    host.shadowRoot!.querySelector('[name=other]')!.setAttribute("name", "open");
  });
  await expect(page.locator("[data-glossa-surface=glacier]")).toBeVisible();
});

test("keeps native line breaks at punctuation, including across inline links", async ({ openReader }) => {
  const fragments = [
    "crane?", "glacier,", "lighthouse...", "harbor!", "archive:", "coral;", "‘frost’", "“canyon!”",
    "(orchid)", "[comet]", '"nebula,"', '<a href="#end">quasar</a>!', "“<em>beacon</em>.”",
    "sailor–it", "telescope—it", "the—volcano", "penguin/it", "「lantern」", "glimmer?!", "tunnel&nbsp;it"
  ];
  const page = await openReader(
    '<style>article { font: 20px/2 monospace } p { margin: 0 }</style><article>' +
    fragments.map(fragment => "<p>Can they see the " + fragment + " by the sea?</p>").join("") + "</article>",
    { height: 1400 }
  );
  const article = page.locator("article");
  const text = await article.textContent();
  const breaks = () => article.evaluate(root => {
    // Compare source characters by line for the same browser and font.
    // Half a character of clearance avoids fractional glyph rounding.
    const paragraphs = Array.from(root.querySelectorAll("p"), p => {
      const walker = document.createTreeWalker(p, NodeFilter.SHOW_TEXT);
      const points: Range[] = [];
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const value = node.nodeValue!;
        for (let i = 0; i < value.length; i++) {
          if (/\s/.test(value[i]!)) continue;
          const range = document.createRange();
          range.setStart(node, i);
          range.setEnd(node, i + 1);
          points.push(range);
        }
      }
      return points;
    });
    const columns: number[][][] = [];
    for (let width = 14.5; width < 36; width++) {
      root.style.width = width + "ch";
      columns.push(paragraphs.map(points => {
        const starts: number[] = [];
        let top = 0;
        points.forEach((range, i) => {
          const y = range.getBoundingClientRect().top;
          if (i && y > top + 10) starts.push(i);
          top = y;
        });
        return starts;
      }));
    }
    root.style.removeProperty("width");
    return columns;
  });
  const expected = await breaks();
  await page.keyboard.press("Alt+g");
  await expect(article.locator("glossa-word[data-glossa-status=ready]")).toHaveCount(fragments.length);
  expect(await breaks()).toEqual(expected);
  expect(await article.textContent()).toBe(text);
  expect(await article.evaluate(root => {
    const range = document.createRange();
    range.selectNodeContents(root);
    const selection = getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    const result = selection.toString();
    selection.removeAllRanges();
    return result.replace(/\n/g, "");
  })).toBe(text);
  expect(await article.locator("a").ariaSnapshot()).not.toMatch(/text: a |a quasar|quasar a/);
  await article.locator("a glossa-source").click();
  expect(new URL(page.url()).hash).toBe("#end");
});
