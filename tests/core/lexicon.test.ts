import { readFile } from "node:fs/promises";

import { afterEach, describe, expect, it, vi } from "vitest";

import { KNOWN_WORD_LISTS, createKnownWordSet, fetchKnownWordList, loadKnownWords } from "../../src/core/lexicon";

describe("known-word lists", () => {
  it("exposes curriculum, exam and frequency filters", () => {
    expect(KNOWN_WORD_LISTS.map((list) => list.id)).toEqual([
      "junior-high",
      "senior-high",
      "cet4",
      "cet6",
      "toefl",
      "gre",
      "coca-20000"
    ]);
  });

  it("ships word-list assets for scanner filtering", async () => {
    const junior = await readWords("assets/known-wordlists/junior-high.txt");
    const senior = await readWords("assets/known-wordlists/senior-high.txt");
    const cet4 = await readWords("assets/known-wordlists/cet4.txt");
    const cet6 = await readWords("assets/known-wordlists/cet6.txt");
    const toefl = await readWords("assets/known-wordlists/toefl.txt");
    const gre = await readWords("assets/known-wordlists/gre.txt");
    const coca = await readWords("assets/known-wordlists/coca-20000.txt");

    expect(junior.size).toBeGreaterThan(1_400);
    expect(senior.size).toBeGreaterThan(2_900);
    expect(cet4.size).toBeGreaterThan(4_400);
    expect(cet6.size).toBeGreaterThan(2_100);
    expect(toefl.size).toBeGreaterThan(4_400);
    expect(gre.size).toBeGreaterThan(7_500);
    expect(coca.size).toBeGreaterThan(17_000);
    expect(junior).toContain("ability");
    expect(junior).toContain("according");
    expect(senior).toContain("abandon");
    expect(senior).toContain("abstract");
    expect(cet4).toContain("abandon");
    expect(cet6).toContain("absurd");
    expect(toefl).toContain("abduct");
    expect(gre).toContain("aberration");
    expect(coca).toContain("the");
  });

  it("ships each advanced preset with its complete foundation vocabulary", async () => {
    const junior = await readWords("assets/known-wordlists/junior-high.txt");
    const senior = await readWords("assets/known-wordlists/senior-high.txt");
    const cet4 = await readWords("assets/known-wordlists/cet4.txt");
    const cet6 = await readWords("assets/known-wordlists/cet6.txt");
    const toefl = await readWords("assets/known-wordlists/toefl.txt");
    const gre = await readWords("assets/known-wordlists/gre.txt");

    expect(isSubset(junior, senior)).toBe(true);
    expect(isSubset(senior, cet4)).toBe(true);
    expect(isSubset(cet4, cet6)).toBe(true);
    expect(isSubset(senior, toefl)).toBe(true);
    expect(isSubset(senior, gre)).toBe(true);
  });

  it("normalizes custom word input", () => {
    expect(createKnownWordSet(["Ability", " abstract "])).toEqual(new Set(["ability", "abstract"]));
  });
});

async function readWords(path: string): Promise<Set<string>> {
  return new Set((await readFile(path, "utf8")).trim().split(/\s+/));
}

function isSubset(subset: ReadonlySet<string>, superset: ReadonlySet<string>): boolean {
  return Array.from(subset).every((word) => superset.has(word));
}

describe("packaged word-list reads", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("bounds a hung response body, closes the request and accepts only the backup", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("chrome", { runtime: { getURL: (path: string) => path } });
    let finish!: (text: string) => void;
    const stalled = new Promise<string>(resolve => { finish = resolve; });
    const fetch = vi.fn(async (_url: string, _init: RequestInit) => ({ ok: true, text: () => stalled }));
    vi.stubGlobal("fetch", fetch);
    const recover = vi.fn(async () => "They\nhas");
    const pending = loadKnownWords("junior-high", recover);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(fetch.mock.calls[0]?.[1].signal?.aborted).toBe(true);
    expect(recover).toHaveBeenCalledTimes(1);
    finish("stale");
    expect(await pending).toEqual(new Set(["they", "has"]));
    expect(vi.getTimerCount()).toBe(0);
  });

  it("never fetches a guessed list or accepts an empty package as a complete vocabulary", async () => {
    const getURL = vi.fn((path: string) => path);
    vi.stubGlobal("chrome", { runtime: { getURL } });
    vi.stubGlobal("fetch", async () => new Response("  "));
    await expect(fetchKnownWordList("../manifest.json" as never)).rejects.toThrow();
    expect(getURL).not.toHaveBeenCalled();
    await expect(fetchKnownWordList("gre")).rejects.toThrow();
    expect(await loadKnownWords("cet4")).toEqual(createKnownWordSet());
  });
});
