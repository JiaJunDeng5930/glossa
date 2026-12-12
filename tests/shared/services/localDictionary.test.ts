import { describe, expect, it, vi } from "vitest";
import { dictionaryCard, dictionaryLabel } from "../../../src/shared/services/localDictionary";
import type { Dictionary } from "../../../src/shared/services/dictionary";

describe("offline definitions", () => {
  it("removes inflection notes, preserves word order and puts general meanings first", () => {
    const words = ["[医] 库", "banks 的复数", "银行", "堤（bank的复数形式）", "银行", "岸"];
    expect(dictionaryLabel(words.map((definition, i) => ({ definition, id: String(i) })))).toEqual({
      display: "银行、堤", definitions: ["银行", "堤", "岸", "[医] 库"]
    });
  });

  it("quotes arbitrary page markup and bolds only the requested occurrence", async () => {
    const dictionary: Dictionary = { id: "test", version: "1", lookup: vi.fn(async () => ({
      kind: "found" as const, senses: [{ id: "1", definition: "起重机 <吊车>" }]
    })) };
    const sentence = "crane & <em>crane</em>";
    const startOffset = sentence.lastIndexOf("crane");
    const token = { id: "w", sentenceId: "s", surface: "crane", lemma: "crane", startOffset, endOffset: startOffset + 5 };
    expect(await dictionaryCard(dictionary, sentence, token)).toEqual({
      front: "crane &amp; &lt;em&gt;<b>crane</b>&lt;/em&gt;",
      back: "起重机 &lt;吊车&gt;"
    });
    await expect(dictionaryCard(dictionary, "new text", token)).rejects.toMatchObject({ payload: { service: "dictionary" } });
    expect(dictionary.lookup).toHaveBeenCalledTimes(1);
  });
});
