import { describe, expect, it } from "vitest";

import { renderWord } from "./fixtures";
import { createSentenceContextResolver } from "../../src/content/context";

describe("sentence context resolver", () => {
  it("keeps every inline word at its original offset in a shared sentence", () => {
    document.body.innerHTML = `<div>${Array.from({ length: 12 }, (_, index) => `<span>word${index}${index === 11 ? "." : " "}</span>`).join("")}</div>`;
    const nodes = Array.from(document.querySelectorAll("span"), (element) => element.firstChild as Text);
    const resolveContext = createSentenceContextResolver();
    for (const [index, node] of nodes.entries()) {
      const word = "word" + index;
      const result = resolveContext(node, 0, word.length)!;
      expect(result.text).toBe(document.querySelector("div")!.textContent);
      expect(result.text.slice(result.startOffset, result.endOffset)).toBe(word);
    }
  });

  it("excludes editable descendants from the surrounding sentence", () => {
    document.body.innerHTML = `<p>Visible archive<span contenteditable="true"> private draft</span> appears clearly.</p>`;
    const node = document.querySelector("p")!.firstChild as Text;
    const resolveContext = createSentenceContextResolver();

    const context = resolveContext(node, 8, 15);

    expect(context).toMatchObject({
      text: "Visible archive  appears clearly.",
      startOffset: 8,
      endOffset: 15
    });
  });

  it("uses rendered line breaks as sentence boundaries", () => {
    document.body.innerHTML = `<p>Previous sentence without punctuation<br><em>quizzical</em> term appears.</p>`;
    const node = document.querySelector("em")!.firstChild as Text;
    const resolveContext = createSentenceContextResolver();

    const context = resolveContext(node, 0, "quizzical".length);

    expect(context).toMatchObject({
      text: "quizzical term appears.",
      startOffset: 0,
      endOffset: "quizzical".length
    });
  });

  it("uses semantic block containers as the sentence boundary", () => {
    document.body.innerHTML = `<main><span>A contextual <em>quizzical</em> term appears.</span></main>`;
    const node = document.querySelector("em")!.firstChild as Text;
    const resolveContext = createSentenceContextResolver();

    const context = resolveContext(node, 0, "quizzical".length);

    expect(context).toMatchObject({
      text: "A contextual quizzical term appears.",
      startOffset: 13,
      endOffset: 22
    });
  });

  it("uses page context around a rendered token without a semantic container", () => {
    document.body.innerHTML = `Before archive appears here.`;
    renderWord(document.body.firstChild as Text, "archive");
    const node = document.querySelector("[data-glossa-token-surface]")!.firstChild as Text;
    const resolveContext = createSentenceContextResolver();

    const context = resolveContext(node, 0, "archive".length);

    expect(context).toMatchObject({
      boundary: document.body,
      text: "Before archive appears here.",
      startOffset: 7,
      endOffset: 14
    });
  });
});

describe.each(["automatic", "selection"] as const)("sentence context for %s", policy => {
  it("keeps titles, initials, decimals and quoted punctuation together without pulling in the next sentence", () => {
    document.body.innerHTML = '<p>Earlier news. Dr. J. Lee watched <em>cranes</em> from 1.8 miles away. Then she left.</p>';
    const node = document.querySelector("em")!.firstChild as Text;
    const resolve = createSentenceContextResolver(policy);
    const context = resolve(node, 0, node.length)!;
    expect(context.text).toBe("Dr. J. Lee watched cranes from 1.8 miles away.");
    expect(context.text.slice(context.startOffset, context.endOffset)).toBe("cranes");
    document.body.innerHTML = '<article>另一句。He asked, “Which <strong>harbor</strong>?” 那一边。</article>';
    const noun = document.querySelector("strong")!.firstChild as Text;
    expect(resolve(noun, 0, noun.length)?.text).toBe("He asked, “Which harbor?”");
  });

  it("omits emails and links split across nodes and preserves the target after each redaction", () => {
    document.body.innerHTML = '<p>Ask amy@<em>example</em>.org or visit https://site.test/<a>private</a>?key=value for <b>assistance</b>. Read on.</p>';
    const resolve = createSentenceContextResolver(policy);
    for (const selector of ["em", "a"]) {
      const part = document.querySelector(selector)!.firstChild as Text;
      expect(resolve(part, 0, part.length)).toBeUndefined();
    }
    const node = document.querySelector("b")!.firstChild as Text;
    const context = resolve(node, 0, node.length)!;
    expect(context.text).toBe("Ask … or visit … for assistance.");
    expect(context.text.slice(context.startOffset, context.endOffset)).toBe("assistance");
  });

  it("stays within the reading block even beside unpunctuated panels and controls", () => {
    document.body.innerHTML = '<main><section>Hidden from sentence</section>A <em>glacier</em> appears<button>Continue reading</button></main>';
    const resolve = createSentenceContextResolver(policy);
    const node = document.querySelector("em")!.firstChild as Text;
    expect(resolve(node, 0, node.length)?.text).toBe("A glacier appears");
    if (policy === "selection") {
      const button = document.querySelector("button")!.firstChild as Text;
      expect(resolve(button, 0, 8)?.text).toBe("Continue reading");
    }
  });

  it("collapses source newlines but preserves line breaks in pre-line excerpts", () => {
    document.body.innerHTML = '<p>A distant\nshore near the <i>harbor</i>.</p><p style="white-space:pre-line">Another thought\nThe glacier arrives.</p>';
    const resolve = createSentenceContextResolver(policy);
    const noun = document.querySelector("i")!.firstChild as Text;
    expect(resolve(noun, 0, noun.length)?.text).toBe("A distant shore near the harbor.");
    const line = document.querySelector("p:last-child")!.firstChild as Text;
    const start = line.data.indexOf("glacier");
    expect(resolve(line, start, start + 7)?.text).toBe("The glacier arrives.");
  });

  it("bounds a transcript without punctuation and shares one coherent excerpt between nearby words", () => {
    const paragraph = document.createElement("p");
    const prefix = "people on the coast ".repeat(500);
    paragraph.textContent = prefix + "cranes and seagulls " + "in the distance ".repeat(500);
    document.body.replaceChildren(paragraph);
    const resolve = createSentenceContextResolver(policy);
    const node = paragraph.firstChild as Text;
    const first = resolve(node, prefix.length, prefix.length + 6)!;
    const second = resolve(node, prefix.length + 11, prefix.length + 19)!;
    expect(first.text).toBe(second.text);
    expect(first.text.length).toBeLessThanOrEqual(2048);
    expect(first.text.startsWith("… ")).toBe(true);
    expect(first.text.endsWith(" …")).toBe(true);
    expect(first.text.slice(first.startOffset, first.endOffset)).toBe("cranes");
    expect(second.text.slice(second.startOffset, second.endOffset)).toBe("seagulls");
  });
});
