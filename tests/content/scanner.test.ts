import { renderWord } from "./fixtures";
import { describe, expect, it } from "vitest";

import { scanDocumentTextInChunks, type ScanChunk, type ScanChunkOptions, type ScanStats } from "../../src/content/scanner";

describe("content scanner", () => {
  it("allows live learning words past length and preset filters without exposing protected text", async () => {
    document.body.innerHTML = `
      <p>We go to school, then go to a calm bank near NASA.</p>
      <code>go to school and read the text</code>
      <div contenteditable>We learn as we go.</div>
    `;
    const later = Date.now() + 60_000;
    const result = await scanDocumentText(document, new Set("we go to school then a calm bank near nasa".split(" ")), {
      learningUntil: new Map([["go", later], ["school", later], ["bank", Date.now()], ["nasa", later]])
    });
    expect(result.tokens.map(token => token.surface)).toEqual(["go", "school"]);
    expect(result.tokens[0]).toMatchObject({ startOffset: 3, endOffset: 5 });
  });

  it("treats plural acronyms and known possessives as familiar without erasing unknown contractions or active words", async () => {
    document.body.innerHTML = "<p>The APIs and URL’s guide mention a reader’s habits and Alex's papers.</p>";
    const known = new Set(["the", "and", "guide", "mention", "reader", "habits", "papers"]);
    const words = await scanDocumentText(document, known);
    expect(words.tokens.map(t => t.surface)).toEqual(["Alex's"]);
    const learning = await scanDocumentText(document, known, { learningUntil: new Map([["reader's", Date.now() + 20000]]) });
    expect(learning.tokens.map(t => t.surface)).toEqual(["reader’s", "Alex's"]);
  });

  it("admits a different meaning just once and keeps ordinary or unconfirmed repetitions sparse", async () => {
    document.body.innerHTML = `
      <p>A <em>beam</em> of light crossed a wooden beam. Another steel beam was visible.</p>
      <p>A laser beam reached the other wall.</p>
      <p>She saw the saw. They saw it too.</p>
      <p>A crane stood there. A crane stood there again.</p>
    `;
    const collect = async (options: ScanChunkOptions) => {
      const { tokens } = await scanDocumentText(document, new Set(), options);
      return tokens.filter(t => ["beam", "saw", "crane"].includes(t.lemma)).map(t => t.lemma);
    };
    expect(await collect({ distinguishMeanings: true })).toEqual(["beam", "beam", "saw", "saw", "crane"]);
    expect(await collect({ distinguishMeanings: true, maxOccurrencesPerLemma: 1 })).toEqual(["beam", "saw", "crane"]);
    expect(await collect({})).toEqual(["beam", "saw", "crane"]);
  });

  it("extracts English word candidates with sentence context and skips inert text", async () => {
    document.body.innerHTML = `
      <main>
        <p>Press the submit button to finish. The archive is ready.</p>
        <button>Cancel request</button>
        <script>const hidden = "invisible token";</script>
        <style>.hidden { color: red; }</style>
      </main>
    `;

    const result = await scanDocumentText(document, new Set(["the", "to", "is"]));

    expect(result.sentences.map((sentence) => sentence.text)).toEqual([
      "Press the submit button to finish.",
      "The archive is ready."
    ]);
    expect(result.tokens.map((token) => token.surface)).toEqual([
      "Press",
      "submit",
      "button",
      "finish",
      "archive",
      "ready"
    ]);
    expect(result.tokens.find((token) => token.surface === "submit")?.sentenceText).toBe("Press the submit button to finish.");
    expect(result.stats.rejectedBySubtree).toBeGreaterThan(0);
  });

  it("keeps one sentence context across inline markup", async () => {
    document.body.innerHTML = "<main><p>A <em>quizzical</em> bank appears in a complicated context.</p></main>";

    const result = await scanDocumentText(document, new Set());
    const quizzical = result.tokens.find((token) => token.surface === "quizzical");
    const bank = result.tokens.find((token) => token.surface === "bank");

    expect(quizzical).toMatchObject({
      sentenceText: "A quizzical bank appears in a complicated context.",
      startOffset: 2,
      endOffset: 11
    });
    expect(bank).toMatchObject({
      sentenceText: "A quizzical bank appears in a complicated context.",
      startOffset: 12,
      endOffset: 16
    });
  });

  it("does not turn inline highlights into fragments of a compound word", async () => {
    document.body.innerHTML = "<p>The <mark>light</mark>house overlooks the harbor.</p>";
    const result = await scanDocumentText(document, new Set(["the"]));
    expect(result.tokens.map(token => token.surface)).toEqual(["overlooks", "harbor"]);
    expect(result.sentences[0]!.text).toBe("The lighthouse overlooks the harbor.");
  });

  it("keeps rendered source words in sentence context during rescans", async () => {
    document.body.innerHTML = `<p>A patient reader notices subtle patterns.</p>`;
    renderWord(document.querySelector("p")!.firstChild as Text, "patient");

    const result = await scanDocumentText(document, new Set());
    const subtle = result.tokens.find((token) => token.surface === "subtle");

    expect(subtle).toMatchObject({
      sentenceText: "A patient reader notices subtle patterns.",
      startOffset: 25,
      endOffset: 31
    });
    expect(result.tokens.map((token) => token.surface)).not.toContain("patient");
  });

  it("skips hidden, editable, code, no-translate and extension-owned text", async () => {
    document.body.innerHTML = `
      <main>
        <p>Visible quarry emerges slowly.</p>
        <p style="display: none">Hidden quarry emerges slowly.</p>
        <p aria-hidden="true">Decorative quarry emerges slowly.</p>
        <div contenteditable="true">Editable quarry emerges slowly.</div>
        <pre>Code quarry emerges slowly.</pre>
        <p class="notranslate">Protected quarry emerges slowly.</p>
        <p data-glossa-owned="1">Owned quarry emerges slowly.</p>
      </main>
    `;

    const result = await scanDocumentText(document, new Set());

    expect(result.sentences.map((sentence) => sentence.text)).toEqual(["Visible quarry emerges slowly."]);
    expect(result.tokens.map((token) => token.surface)).toEqual(["Visible", "quarry", "emerges", "slowly"]);
  });

  it("rejects code-like shapes and limits repeated lemmas", async () => {
    document.body.innerHTML = `
      <main>
        <p>API clients use obscure obscure quarry words.</p>
      </main>
    `;

    const result = await scanDocumentText(document, new Set(["use"]));

    expect(result.tokens.map((token) => token.surface)).toEqual(["clients", "obscure", "quarry", "words"]);
    expect(result.stats.rejectedByShape).toBe(1);
    expect(result.stats.rejectedByFrequency).toBe(1);
  });

  it("keeps every pending refresh occurrence beyond the ordinary lemma cap", async () => {
    // @verifies glossa.page_translation.generation_refresh.snapshot
    document.body.innerHTML = `
      <main>
        <p>Obscure archive appears clearly.</p>
        <p>Obscure archive appears clearly.</p>
      </main>
    `;
    const refreshKey = JSON.stringify(["Obscure archive appears clearly.", "obscure", 0, 7]);
    const refreshKeys = new Set([refreshKey]);
    const refreshed: ScanChunk["tokens"] = [];

    await scanDocumentTextInChunks(document, new Set(), {
      forceRefreshKeys: refreshKeys,
      maxTokensPerChunk: 1
    }, (chunk) => {
      refreshed.push(...chunk.tokens.filter((token) => token.lemma === "obscure"));
      refreshKeys.clear();
    });

    expect(refreshed).toHaveLength(2);
    expect(refreshed.every((token) => token.forceRefresh === true)).toBe(true);
  });

  it("attaches source identity to each token", async () => {
    document.body.innerHTML = "<main><p>Submit archive entries carefully.</p></main>";

    const result = await scanDocumentText(document, new Set(), { scanVersion: 7 });
    const token = result.tokens.find((item) => item.surface === "Submit");

    expect(token).toMatchObject({
      scanVersion: 7,
      surface: "Submit",
      nodeStartOffset: 0,
      nodeEndOffset: 6
    });
    expect(token?.sourceFingerprint).toMatch(/^\d+:\d+:[a-z0-9]+$/);
  });

  it("scans readable text inside open shadow roots", async () => {
    document.body.innerHTML = "<main><article id=\"host\"></article></main>";
    const host = document.querySelector("#host")!;
    const shadow = host.attachShadow({ mode: "open" });
    const paragraph = document.createElement("p");
    paragraph.textContent = "Shadow archive appears clearly.";
    shadow.append(paragraph);

    const result = await scanDocumentText(document, new Set());

    expect(result.tokens.map((token) => token.surface)).toEqual(["Shadow", "archive", "appears", "clearly"]);
  });

  it("keeps renderable tokens only when their ranges intersect the viewport", async () => {
    document.body.innerHTML = "<main><p>Visible archive appears. Hidden quarry appears.</p></main>";
    const originalGetClientRects = Range.prototype.getClientRects;
    Range.prototype.getClientRects = function () {
      const visible = this.toString().startsWith("Visible") || this.toString().startsWith("archive") || this.toString().startsWith("appears.");
      return [{
        width: 12,
        height: 12,
        top: visible ? 10 : 900,
        bottom: visible ? 22 : 912,
        left: 10,
        right: 22
      }] as unknown as DOMRectList;
    };

    try {
      const result = await scanDocumentText(document, new Set(), {
        requireRenderableRange: true,
        requireViewportRange: true
      });

      expect(result.tokens.map((token) => token.surface)).toEqual(["Visible", "archive"]);
      expect(result.stats.rejectedByVisibility).toBeGreaterThan(0);
    } finally {
      Range.prototype.getClientRects = originalGetClientRects;
    }
  });

  it("clips viewport token eligibility through overflow ancestors", async () => {
    document.body.innerHTML = `
      <main>
        <section id="scroller" style="height: 100px; overflow: auto;">
          <p>Visible archive appears.</p>
          <p>Hidden quarry appears.</p>
        </section>
      </main>
    `;
    const originalGetClientRects = Range.prototype.getClientRects;
    const originalGetBoundingClientRect = Element.prototype.getBoundingClientRect;
    Range.prototype.getClientRects = function () {
      const clipped = this.toString().startsWith("Hidden") || this.toString().startsWith("quarry");
      return [{
        width: 12,
        height: 12,
        top: clipped ? 140 : 10,
        bottom: clipped ? 152 : 22,
        left: 10,
        right: 22
      }] as unknown as DOMRectList;
    };
    Element.prototype.getBoundingClientRect = function () {
      if (this.id === "scroller") {
        return {
          width: 300,
          height: 100,
          top: 0,
          bottom: 100,
          left: 0,
          right: 300
        } as DOMRect;
      }
      return originalGetBoundingClientRect.call(this);
    };

    try {
      const result = await scanDocumentText(document, new Set(), {
        requireRenderableRange: true,
        requireViewportRange: true
      });

      expect(result.tokens.map((token) => token.surface)).toEqual(["Visible", "archive", "appears"]);
      expect(result.stats.rejectedByVisibility).toBeGreaterThan(0);
    } finally {
      Range.prototype.getClientRects = originalGetClientRects;
      Element.prototype.getBoundingClientRect = originalGetBoundingClientRect;
    }
  });

  it("clips shadow-root token eligibility through overflow ancestors outside the host", async () => {
    document.body.innerHTML = `
      <main>
        <section id="scroller" style="height: 100px; overflow: auto;">
          <article id="host"></article>
        </section>
      </main>
    `;
    const host = document.querySelector("#host")!;
    const shadow = host.attachShadow({ mode: "open" });
    const paragraph = document.createElement("p");
    paragraph.textContent = "Hidden quarry appears.";
    shadow.append(paragraph);
    const originalGetClientRects = Range.prototype.getClientRects;
    const originalGetBoundingClientRect = Element.prototype.getBoundingClientRect;
    Range.prototype.getClientRects = function () {
      return [{
        width: 12,
        height: 12,
        top: 140,
        bottom: 152,
        left: 10,
        right: 22
      }] as unknown as DOMRectList;
    };
    Element.prototype.getBoundingClientRect = function () {
      if (this.id === "scroller") {
        return {
          width: 300,
          height: 100,
          top: 0,
          bottom: 100,
          left: 0,
          right: 300
        } as DOMRect;
      }
      return originalGetBoundingClientRect.call(this);
    };

    try {
      const result = await scanDocumentText(document, new Set(), {
        requireRenderableRange: true,
        requireViewportRange: true
      });

      expect(result.tokens).toEqual([]);
      expect(result.stats.rejectedByVisibility).toBeGreaterThan(0);
    } finally {
      Range.prototype.getClientRects = originalGetClientRects;
      Element.prototype.getBoundingClientRect = originalGetBoundingClientRect;
    }
  });

  it("streams scan chunks by token count inside large text nodes", async () => {
    document.body.innerHTML = `
      <main>
        <p>Alpha archive emerges slowly. Beta quarry appears clearly.</p>
      </main>
    `;
    const chunks: string[][] = [];

    const stats = await scanDocumentTextInChunks(document, new Set(), {
      maxTokensPerChunk: 3,
      maxChunkDelayMs: 1_000
    }, (chunk) => {
      chunks.push(chunk.tokens.map((token) => token.surface));
    });

    expect(chunks).toEqual([
      ["Alpha", "archive", "emerges"],
      ["slowly", "Beta", "quarry"],
      ["appears", "clearly"]
    ]);
    expect(chunks.every((chunk) => chunk.length <= 3)).toBe(true);
    expect(stats.candidateWords).toBe(8);
  });
});

async function scanDocumentText(
  doc: Document,
  knownWords: ReadonlySet<string>,
  options: ScanChunkOptions = {}
): Promise<{ sentences: ScanChunk["sentences"]; tokens: ScanChunk["tokens"]; stats: ScanStats }> {
  const sentences: ScanChunk["sentences"] = [];
  const tokens: ScanChunk["tokens"] = [];
  const stats = await scanDocumentTextInChunks(doc, knownWords, {
    ...options,
    maxTokensPerChunk: Number.MAX_SAFE_INTEGER,
    maxChunkDelayMs: Number.MAX_SAFE_INTEGER
  }, (chunk) => {
    sentences.push(...chunk.sentences);
    tokens.push(...chunk.tokens);
  });
  return { sentences, tokens, stats };
}

it('yields and can cancel while discovering a tree with no word candidates', async () => {
  document.body.innerHTML = `<main>${'<span>1234</span>'.repeat(3000)}</main>`;
  let keepGoing = true;
  let timerRan = false;
  setTimeout(() => { timerRan = true; keepGoing = false; }, 0);
  const stats = await scanDocumentTextInChunks(document, new Set(), { shouldContinue: () => keepGoing }, () => {});
  expect(timerRan).toBe(true);
  expect(stats.candidateWords).toBe(0);
  expect(stats.rejectedByText).toBeLessThan(3000);
});

it("keeps private editors, navigation, technical text and nested controls out of automatic glosses", async () => {
  document.body.innerHTML = `
    <nav>Account preferences</nav>
    <section role="toolbar">Document settings</section>
    <div contenteditable="plaintext-only">Personal journal</div>
    <div role="textbox">Unpublished message</div>
    <div inert>Stale suggestions</div>
    <div class="monaco-editor">Private collection</div>
    <button>Restore previous changes</button>
    <p>Children’s stories aren’t stored in record_id or version2 or café.</p>
  `;
  const { tokens } = await scanDocumentText(document, new Set(["or"]));
  expect(tokens.map(token => token.surface)).toEqual(["Children’s", "stories", "aren’t", "stored"]);
  expect(tokens[0]?.lemma).toBe("children's");
});

it("excludes input around URLs and email addresses from requests", async () => {
  document.body.innerHTML = "<p>Reach anyone@example.org at https://my.test/private/studies?q=token for assistance.</p>";
  const { tokens } = await scanDocumentText(document, new Set(["for"]));
  expect(tokens.map(token => token.surface)).toEqual(["Reach", "assistance"]);
  expect(tokens[0]?.sentenceText).not.toMatch(/example|private|token/);
});
