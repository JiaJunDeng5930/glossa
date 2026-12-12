// @vitest-environment node
import { readFile } from "node:fs/promises";
import { basename, resolve } from "node:path";
import { assertPhrases, compilePhrases } from "../../../scripts/dictionaryPhrases";
import { encodeTable } from "../../../scripts/packDictionary";
import { KNOWN_WORD_LISTS } from "../../../src/shared/knownWordLists";
import { dictionaryCard, dictionaryLabel } from "../../../src/shared/services/localDictionary";
import type { DictionaryEntry } from "../../../src/shared/services/dictionaryTable";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { EcdictDictionary, dictionaryIdentity } from "../../../src/shared/services/dictionary";

const assetUrl = (path: string) => path;
const lookupWord = (word: string) => ({ surface: word, lemma: word.toLowerCase() });

let readingLists: ReadonlyMap<string, string>;
let files: ReadonlyMap<string, Uint8Array<ArrayBuffer>>;

beforeAll(async () => {
  const { packEcdictAssets } = await import(resolve("scripts/ecdict.mjs"));
  ({ files, readingLists } = await packEcdictAssets());
}, 120_000);

function assetFetch() {
  return vi.fn(async (url: string | URL | Request) => new Response(files.get(basename(String(url)))!));
}

function dictionary(fetchImpl: ReturnType<typeof assetFetch>): EcdictDictionary {
  return new EcdictDictionary({ assetUrl, fetchImpl: fetchImpl as typeof fetch });
}

describe("ECDICT dictionary", () => {
  it("aligns exact translations, excluding conflicting, ambiguous and unrelated terms", () => {
    const translations = ["n. 监护人, 管理人, 看守人"];
    const entries = new Map<string, [Set<string>, Set<string>]>([
      ["keeper", [new Set(translations), new Set()]],
      ["book", [new Set(["n. 书, 书籍\\nv. 登记, 预订"]), new Set()]]
    ]);
    const hints = compilePhrases([
      ["lighthouse keeper", "灯塔看守人"], ["stock keeper", "管理人"], ["stock keeper", "看守人"],
      ["zoo keeper", "动物园管理员"], ["garden keeper", "管理人, 看守人"], ["adventure book", "[经] 信托品登记簿"]
    ], 0, 1, entries);
    expect(hints).toEqual({ keeper: { 看守人: ["lighthouse *"] } });
    expect(() => assertPhrases("keeper", translations, hints.keeper!)).not.toThrow();
    expect(() => assertPhrases("keeper", translations, { 灯塔看守人: ["lighthouse *"] })).toThrow();
    expect(() => assertPhrases("keeper", translations, { 看守人: ["* *"] })).toThrow();
    expect(() => assertPhrases("keeper", translations, { 看守人: ["stock *"], 管理人: ["stock *"] })).toThrow();
  });

  it("compiles the seven presets with confirmed forms without hiding unrelated headwords", async () => {
    expect(readingLists.size).toBe(KNOWN_WORD_LISTS.length);
    for (const { file, source, id } of KNOWN_WORD_LISTS) {
      const original = (await readFile(resolve(source), "utf8")).toLowerCase().trim().split(/\s+/);
      const compiled = new Set(readingLists.get(basename(file))!.trim().split("\n"));
      expect(original.filter(word => !compiled.has(word))).toEqual([]);
      expect(compiled.size).toBeGreaterThan(original.length);
      for (const word of ["am", "is", "are", "does", "has", "don't", "they're", "it's"]) {
        expect(compiled.has(word), id + " " + word).toBe(true);
      }
    }
    expect(readingLists.get("reading-coca-20000.txt")).toContain("\nlighthouses\n");
    expect(readingLists.get("reading-gre.txt")).toContain("\narchives\n");
    expect(readingLists.get("reading-toefl.txt")).toContain("\nglaciers\n");
    const words = new Set(readingLists.get("reading-junior-high.txt")!.trim().split("\n"));
    for (const form of ["see", "sees", "years", "seconds", "carries", "climbed", "catches", "went", "don't", "doesn't", "it's", "let's", "they're", "can't", "won't", "i've", "i'm"]) {
      expect(words.has(form), form).toBe(true);
    }
    for (const word of ["lighthouse", "saw", "learned", "glides"]) expect(words.has(word), word).toBe(false);
  });

  it.each([
    ["She saw the saw.", "saw", 4, "看见"],
    ["She saw the saw.", "saw", 12, "锯子"],
    ["The nurse wipes the bench.", "wipes", 10, "擦"],
    ["He sees them across the street.", "sees", 3, "看见"],
    ["After a few seconds the signal changed.", "seconds", 12, "秒"],
    ["They passed through a shallow valley.", "shallow", 22, "浅的"],
    ["The eagle glides over the trees.", "glides", 10, "滑翔"],
    ["The archive is empty.", "archive", 4, "档案馆"],
    ["The lighthouse keeper went home.", "keeper", 15, "看守人"],
    ["Lighthouse  keepers enjoy quiet.", "keepers", 12, "看守人"],
    ["The beam of light crossed the wooden beam.", "beam", 4, "光线"],
    ["The beam of light crossed the wooden beam.", "beam", 37, "横梁"],
    ["The laser beam is visible.", "beam", 10, "光线"],
    ["A child stood nearby, waving.", "waving", 22, "挥手示意"],
    ["The flags were waving.", "waving", 15, "飘动"],
    ["They sat by the river bank.", "bank", 22, "岸"],
    ["They opened a bank account.", "bank", 14, "银行"],
    ["The crane lifts a box.", "crane", 4, "起重机"],
    ["The crane flies past.", "crane", 4, "鹤"],
    ["They booked a seat.", "booked", 5, "预订"],
    ["The adventure book is popular.", "book", 14, "书"],
    ["Check the server port.", "port", 17, "[计] 端口"],
    ["Please be patient.", "patient", 10, "有耐性的"],
    ["The patient was sleeping.", "patient", 4, "病人"],
    ["A lighthouse keeper saw a child on deck.", "saw", 20, "看见"],
    ["They will saw the plank.", "saw", 10, "锯"],
    ["He crossed the road.", "crossed", 3, "越过"],
    ["The sailboat glides across the lake.", "glides", 13, "滑过"]
  ] as const)("uses the selected occurrence in %s (%s at %d) for both the label and the card", async (sentence, surface, startOffset, expected) => {
    const client = dictionary(assetFetch());
    const token = { ...lookupWord(surface), startOffset, endOffset: startOffset + surface.length, sentenceId: "s", id: "t" };
    const entry = await client.lookup(token);
    if (entry.kind !== "found") throw new Error("Expected dictionary entry");
    const label = dictionaryLabel(entry.senses, { sentence, token });
    expect(label.display.startsWith(expected)).toBe(true);
    const card = await dictionaryCard(client, sentence, token);
    expect(card.back.split("；")[0]).toBe(expected);
    expect(card.front.indexOf("<b>")).toBe(startOffset);
    if (surface === "wipes") expect(label.definitions).toContain("抹布");
    if (surface === "sees") expect(label.definitions?.some(value => value.includes("企业应用"))).toBe(true);
  });

  it.each([
    ["The browser opens a second tab.", "browser", "浏览器"],
    ["Deer are browsers and eat young leaves.", "browsers", "食叶动物"],
    ["The server returned the JSON response.", "server", "服务器"],
    ["The server won the tennis match.", "server", "发球员"],
    ["Use a browser window for the web app.", "window", "窗口"],
    ["He opened the window to let the breeze in.", "window", "窗户"],
    ["The browser renders an HTML element.", "renders", "渲染"],
    ["An HTML element has several properties.", "properties", "属性"],
    ["The user clicks the button to upload a file.", "clicks", "点击"],
    ["A bank account earns interest.", "interest", "利息"],
    ["Her interest in music grew.", "interest", "兴趣"],
    ["The central bank raised interest rates.", "rates", "利率"],
    ["A steep fall in financial markets continued.", "fall", "下降"],
    ["The rocket landed safely near the coast.", "landed", "降落"],
    ["The broken lenses were replaced.", "broken", "坏掉的"],
    ["The guide studies the stars in the sky.", "stars", "星"]
  ])("reads %s with a short local meaning and retains the other choices for %s", async (sentence, surface, expected) => {
    const client = dictionary(assetFetch());
    const startOffset = sentence.indexOf(surface);
    const token = { ...lookupWord(surface), startOffset, endOffset: startOffset + surface.length, sentenceId: "s", id: "t" };
    const entry = await client.lookup(token);
    if (entry.kind !== "found") throw new Error("Missing " + surface);
    const label = dictionaryLabel(entry.senses, { sentence, token });
    expect(label.display.split("、")[0]).toBe(expected);
    const card = await dictionaryCard(client, sentence, token, expected);
    expect(card.back).toBe(expected);
    if (surface === "browser") {
      expect(label.definitions).toContain("吃嫩叶的动物");
      expect(entry.senses.map(s => s.definition)).not.toContain(expected);
    }
  });

  it("leaves ambiguous contexts alone and lets the reader override an automatic match", async () => {
    const client = dictionary(assetFetch());
    for (const sentence of ["A construction crane flew.", "The crane appeared, but a bird flew away.", "An old crane."]) {
      const startOffset = sentence.indexOf("crane");
      const token = { ...lookupWord("crane"), startOffset, endOffset: startOffset + 5 };
      const entry = await client.lookup(token);
      if (entry.kind !== "found") throw new Error("Missing crane");
      expect(dictionaryLabel(entry.senses, { sentence, token }).display).toBe("鹤、起重机");
    }
    const token = { ...lookupWord("crane"), startOffset: 4, endOffset: 9, sentenceId: "s", id: "t" };
    const card = await dictionaryCard(client, "The crane lifts a box.", token, "鹤");
    expect(card.back).toBe("鹤");
  });

  it("uses the versioned packaged dictionary and returns every bank sense with stable identity", async () => {
    const fetchImpl = assetFetch();
    const client = dictionary(fetchImpl);
    expect(client).toMatchObject(dictionaryIdentity);
    const first = await client.lookup(lookupWord("Bank"));
    expect(first.kind).toBe("found");
    if (first.kind !== "found") throw new Error("Expected dictionary entry");
    expect(first.senses.map((sense) => [sense.definition, sense.partOfSpeech])).toEqual([
      ["银行", "n."], ["堤", "n."], ["岸", "n."], ["[医] 库", undefined]
    ]);
    expect(new Set(first.senses.map((sense) => sense.id)).size).toBe(first.senses.length);
    expect(await client.lookup(lookupWord("bank"))).toEqual(first);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("combines a word form's own senses with its base senses across partitions", async () => {
    const client = dictionary(assetFetch());
    const banks = await client.lookup(lookupWord("banks"));
    expect(banks.kind === "found" && banks.senses.some((sense) => sense.definition === "[医] 库")).toBe(true);
    expect(banks.kind === "found" && banks.senses.some((sense) => sense.definition === "堤（bank的复数形式）")).toBe(true);
    const went = await client.lookup(lookupWord("went"));
    expect(went.kind === "found" && went.senses.some((sense) => sense.definition === "go的过去式")).toBe(true);
    expect(went.kind === "found" && went.senses.some((sense) => sense.definition === "达到")).toBe(true);
    const running = await client.lookup(lookupWord("running"));
    expect(running.kind === "found" && running.senses.some((sense) => sense.definition === "流动的")).toBe(true);
    expect(running.kind === "found" && running.senses.some((sense) => sense.definition === "驾驶")).toBe(true);
  });

  it("resolves reverse exchange mappings for forms absent as source headwords", async () => {
    const client = dictionary(assetFetch());
    const result = await client.lookup(lookupWord("actioned"));
    expect(result.kind === "found" && result.senses.some((sense) => sense.definition === "行动")).toBe(true);
  });

  it("preserves parenthetical commas and never silently caps large candidate sets", async () => {
    const original: DictionaryEntry = [[`n. 带有（甲,乙）的词义,第二项;第三项\\n${Array.from({ length: 260 }, (_, index) => `候选${index}`).join("，")}`], []];
    const fetchImpl = vi.fn(async () => new Response(encodeTable(new Map([["bank", original]]))));
    const result = await dictionary(fetchImpl).lookup(lookupWord("bank"));
    expect(result.kind).toBe("found");
    if (result.kind !== "found") throw new Error("Expected dictionary entry");
    expect(result.senses).toHaveLength(263);
    expect(result.senses[0]).toMatchObject({ definition: "带有（甲,乙）的词义", partOfSpeech: "n." });
    expect(result.senses.at(-1)?.definition).toBe("候选259");
  });

  it("returns missing only for an absent entry or unsupported word shape", async () => {
    const fetchImpl = assetFetch();
    const client = dictionary(fetchImpl);
    expect(await client.lookup(lookupWord("glossanonexistentword"))).toEqual({ kind: "missing" });
    expect(await client.lookup(lookupWord("1+2"))).toEqual({ kind: "missing" });
    expect(fetchImpl.mock.calls.map(([url]) => basename(String(url)))).toEqual(["common.bin"]);
  });

  it("joins concurrent preloads and evicts failed preloads before a lookup", async () => {
    const fetchImpl = assetFetch();
    const client = dictionary(fetchImpl);
    fetchImpl.mockImplementationOnce(async () => new Response("unavailable", { status: 503 }));
    await expect(client.prepare()).rejects.toMatchObject({ payload: { status: 503 } });
    const [, , ready] = await Promise.all([client.prepare(), client.prepare(), client.lookup(lookupWord("bank"))]);
    expect(ready.kind).toBe("found");
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("shares a rare word read and retries just that file after failure", async () => {
    const fetchImpl = assetFetch();
    const client = dictionary(fetchImpl);
    await client.lookup(lookupWord("bank"));
    fetchImpl.mockImplementationOnce(async () => new Response("unavailable", { status: 503 }));
    await expect(client.lookup(lookupWord("anisotropy"))).rejects.toMatchObject({ payload: { status: 503 } });
    const results = await Promise.all(["anisotropy", "anisotropy"].map(word => client.lookup(lookupWord(word))));
    expect(results.map(result => result.kind)).toEqual(["found", "found"]);
    const urls = fetchImpl.mock.calls.map(([url]) => basename(String(url)));
    expect(urls).toEqual(["common.bin", expect.stringMatching(/^words-.*[.]bin$/), urls[1]]);
  });

  it("reports asset failures as diagnostics and retries the next lookup", async () => {
    const fetchImpl = assetFetch();
    fetchImpl.mockImplementationOnce(async () => new Response("unavailable", { status: 503 }));
    const client = dictionary(fetchImpl);
    await expect(client.lookup(lookupWord("bank"))).rejects.toMatchObject({ payload: { reason: "service-error", service: "dictionary", status: 503 } });
    expect((await client.lookup(lookupWord("bank"))).kind).toBe("found");
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it.each([
    ["broken header", () => new Response("broken archive")],
    ["truncated asset", () => new Response(files.get("common.bin")!.slice(0, -1))],
    ["invalid entry", () => new Response(encodeTable(new Map([["bank", "invalid" as unknown as DictionaryEntry]])))],
    ["unparseable JSON", () => {
      const bytes = new Uint8Array(encodeTable(new Map([["bank", [["n. 银行"], []]]])));
      bytes[bytes.length - 1] = 0;
      return new Response(bytes);
    }]
  ])("reports %s as a diagnostic instead of missing", async (_name, response) => {
    const fetchImpl = vi.fn(async () => (response as () => Response)());
    await expect(dictionary(fetchImpl).lookup(lookupWord("bank"))).rejects.toMatchObject({ payload: { reason: "invalid-response", service: "dictionary" } });
  });

  it("isolates subscriber cancellation from a shared partition load", async () => {
    let release!: (response: Response) => void;
    const fetchImpl = vi.fn(async () => new Promise<Response>((resolve) => { release = resolve; }));
    const client = dictionary(fetchImpl);
    const controller = new AbortController();
    const first = client.lookup(lookupWord("bank"), controller.signal);
    const rejection = expect(first).rejects.toMatchObject({ name: "AbortError" });
    const second = client.lookup(lookupWord("bank"));
    controller.abort();
    await rejection;
    release(new Response(files.get("common.bin")!));
    expect((await second).kind).toBe("found");
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect((await client.lookup(lookupWord("bank"))).kind).toBe("found");
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
});
