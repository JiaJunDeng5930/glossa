import { expect, it } from "vitest";
import { createSentenceContextResolver } from "../../src/content/context";
import { maskAddresses } from "../../src/content/readability";
import { scanDocumentTextInChunks, type ScannedToken } from "../../src/content/scanner";

async function read(markup: string) {
  document.body.innerHTML = markup;
  const tokens: ScannedToken[] = [];
  await scanDocumentTextInChunks(document, new Set(), { minContextChars: 0 }, chunk => {
    tokens.push(...chunk.tokens);
  });
  return tokens;
}

it("saves repeated words for the article instead of breadcrumbs, contents and publication details", async () => {
  const tokens = await read(`
    <ol typeof="BreadcrumbList"><li><a href="#reference">Intersection Observer</a></li></ol>
    <div class="breadcrumbs"><a href="#reference">Intersection Observer</a></div>
    <div id="toc"><h2>Contents</h2><nav>Intersection</nav></div>
    <section role="doc-toc">Reference</section>
    <header><dl class="metadata"><dt>Published</dt><dd><time datetime="2024">April</time></dd></dl></header>
    <div class="byline">Wednesday</div>
    <article><header><h1><a href="#reference">Intersection Observer</a></h1></header></article>`);
  expect(tokens.map(token => token.surface)).toEqual(["Intersection", "Observer"]);
  expect(tokens.every(token => token.textNode.parentElement?.closest("h1"))).toBe(true);
});

it("recognizes compact menus and dated statistics without dropping linked prose, headlines or table cells", async () => {
  const tokens = await read(`
    <div><a href="#">Profile</a> | <a href="#">Settings</a> | <a href="#">Logout</a></div>
    <table><tr><td><footer><a href="#">Guidelines</a> | <a href="#">Security</a> | <a href="#">Contact</a></footer></td></tr></table>
    <small><a href="#">Someone</a> <time datetime="2024-08-28">Wednesday</time> · <a href="#">15 comments</a></small>
    <h2><span><a href="#">Sky</a> | <a href="#">Ocean</a> | <a href="#">Land</a></span></h2>
    <p><a href="#">Crane</a>, <a href="#">glacier</a> and <a href="#">harbor</a>.</p>
    <div><a href="#">How enormous glaciers shape landscapes</a> | <a href="#">History</a> | <a href="#">Atlas</a></div>
    <table><tr><th>Features</th><td><span><a href="#">Buoy</a> | <a href="#">Lantern</a> | <a href="#">Docks</a></span></td></tr></table>
    <table><caption>Ports</caption><tr><td><span><a href="#">South</a> | <a href="#">West</a> | <a href="#">North</a></span></td></tr></table>
    <section id="metadata"><dl><dt>Encoding</dt><dd>Character representation</dd></dl></section>`);
  const words = tokens.map(token => token.surface);
  expect(words).toEqual(["Sky", "Ocean", "Land", "Crane", "glacier", "and", "harbor", "How", "enormous", "glaciers", "shape", "landscapes",
    "History", "Atlas", "Features", "Buoy", "Lantern", "Docks", "Ports", "South", "West", "North", "Encoding", "Character", "representation"]);
});

it("masks host labels, URLs and email split by inline markup while retaining offsets", async () => {
  const tokens = await read(`<p>Visit docs.<em>example</em>.org:8443/path?q=secret or email editor@<b>site</b>.net for <i>assistance</i>.</p>`);
  expect(tokens.map(token => token.surface)).toEqual(["Visit", "email", "for", "assistance"]);
  const last = tokens.at(-1)!;
  expect(last.sentenceText).toBe("Visit … or email … for assistance.");
  expect(last.sentenceText.slice(last.startOffset, last.endOffset)).toBe("assistance");
  const text = "See https://example.test/path，then archive.co.uk and local.dev/guide.";
  const masked = maskAddresses(text);
  expect(masked).toHaveLength(text.length);
  expect(masked.replace(/·+/g, "…")).toBe("See …，then … and ….");
  const code = "Use Array.from, System.IO, ASP.NET, Node.js, RegExp.test(), settings.json, i.e. the U.S. example.";
  expect(maskAddresses(code)).toBe(code);
  const node = document.querySelector("i")!.firstChild as Text;
  expect(createSentenceContextResolver("selection")(node, 0, node.length)?.text).toBe(last.sentenceText);
});
