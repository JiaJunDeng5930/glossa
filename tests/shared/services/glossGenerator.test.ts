import { describe, expect, it, vi } from "vitest";

import { createDiagnosticError } from "../../../src/shared/errors";
import type { GlossFrameBackendInput } from "../../../src/shared/services/aiClient";
import type { Dictionary, DictionarySense } from "../../../src/shared/services/dictionary";
import { createGlossGenerator } from "../../../src/shared/services/glossGenerator";
import { createJevClient, type JevClient } from "../../../src/shared/services/jevClient";
import { DEFAULT_SETTINGS, type GlossaSettings } from "../../../src/shared/types";
import { deferred } from "../../state-model/asyncHarness";

const senses: readonly DictionarySense[] = [
  { id: "finance", definition: "银行", partOfSpeech: "n." },
  { id: "river", definition: "河岸；堤岸", partOfSpeech: "n." }
];

describe("gloss generator", () => {
  it("shows alternate local senses without calling either remote even if fallback was previously enabled", async () => {
    const fixture = createFixture();
    fixture.dictionary.lookup.mockResolvedValueOnce({ kind: "found", senses }).mockResolvedValueOnce({ kind: "missing" });
    const settings: GlossaSettings = { ...DEFAULT_SETTINGS, translation: { mode: "dictionary", fallbackToLlm: true } };
    const response = await fixture.generator.glossFrame(frame(["bank", "unlisted"], settings));
    expect(response.items).toEqual([
      { requestItemId: "request-bank", value: {
        targetText: "bank", display: "银行", definitions: ["银行", "河岸；堤岸"]
      } },
      { requestItemId: "request-unlisted", error: expect.objectContaining({ code: "dictionary-word-not-found" }) }
    ]);
    expect(fixture.ai.glossFrame).not.toHaveBeenCalled();
    expect(fixture.jev.selectSense).not.toHaveBeenCalled();
  });

  it("preserves ordinary LLM mode without reading the dictionary or using Jev", async () => {
    const fixture = createFixture();
    const input = frame(["bank"], { ...DEFAULT_SETTINGS });
    await expect(fixture.generator.glossFrame(input)).resolves.toEqual({ items: [
      { requestItemId: "request-bank", value: { targetText: "bank", display: "普通释义" } }
    ] });
    expect(fixture.ai.glossFrame).toHaveBeenCalledWith(input);
    expect(fixture.dictionary.lookup).not.toHaveBeenCalled();
    expect(fixture.jev.selectSense).not.toHaveBeenCalled();
  });

  it("sends the sentence, target occurrence and every dictionary sense to Jev and preserves the selected definition", async () => {
    const fixture = createFixture();
    const input = frame(["bank"]);
    const controller = new AbortController();
    input.signal = controller.signal;
    await expect(fixture.generator.glossFrame(input)).resolves.toEqual({ items: [
      { requestItemId: "request-bank", value: { targetText: "bank", display: "河岸；堤岸" } }
    ] });
    expect(fixture.jev.selectSense).toHaveBeenCalledWith({
      settings: input.settings.jev,
      sentence: input.items[0]!.sentence,
      word: input.items[0]!.token,
      senses,
      signal: controller.signal
    });
    expect(fixture.ai.glossFrame).not.toHaveBeenCalled();
  });

  it("returns a missing-word error without ordinary LLM fallback when disabled", async () => {
    const fixture = createFixture();
    fixture.dictionary.lookup.mockResolvedValue({ kind: "missing" });
    await expect(fixture.generator.glossFrame(frame(["invented"]))).resolves.toMatchObject({ items: [
      { requestItemId: "request-invented", error: { code: "dictionary-word-not-found", service: "dictionary" } }
    ] });
    expect(fixture.ai.glossFrame).not.toHaveBeenCalled();
    expect(fixture.jev.selectSense).not.toHaveBeenCalled();
  });

  it("falls back only for missing words and retains dictionary successes when the ordinary LLM is disconnected", async () => {
    const fixture = createFixture();
    fixture.dictionary.lookup.mockImplementation(async ({ surface }) => surface === "bank"
      ? { kind: "found", senses }
      : { kind: "missing" });
    fixture.ai.glossFrame.mockRejectedValue(createDiagnosticError("network", "Ordinary LLM disconnected", { service: "ai" }));
    const input = frame(["bank", "invented"], dictionarySettings(true));
    await expect(fixture.generator.glossFrame(input)).resolves.toMatchObject({ items: [
      { requestItemId: "request-bank", value: { targetText: "bank", display: "河岸；堤岸" } },
      { requestItemId: "request-invented", error: { reason: "network", service: "ai" } }
    ] });
    expect(fixture.ai.glossFrame).toHaveBeenCalledWith({ ...input, items: [input.items[1]] });
  });

  it.each([
    ["unknown", ["wrong-id"]],
    ["duplicate", ["request-invented", "request-invented"]],
    ["dictionary result", ["request-bank"]]
  ] as const)("isolates an invalid fallback %s ID from dictionary successes", async (_kind, returnedIds) => {
    const fixture = createFixture();
    fixture.dictionary.lookup.mockImplementation(async ({ surface }) => surface === "bank"
      ? { kind: "found", senses }
      : { kind: "missing" });
    fixture.ai.glossFrame.mockResolvedValue({ items: returnedIds.map((requestItemId) => ({
      requestItemId, value: { targetText: "invented", display: "普通释义" }
    })) });
    await expect(fixture.generator.glossFrame(frame(["bank", "invented", "unlisted"], dictionarySettings(true)))).resolves.toMatchObject({ items: [
      { requestItemId: "request-bank", value: { targetText: "bank", display: "河岸；堤岸" } },
      { requestItemId: "request-invented", error: { reason: "invalid-response", service: "ai" } },
      { requestItemId: "request-unlisted", error: { reason: "invalid-response", service: "ai" } }
    ] });
  });

  it("keeps valid fallback items when another fallback result is omitted", async () => {
    const fixture = createFixture();
    fixture.dictionary.lookup.mockImplementation(async ({ surface }) => surface === "bank"
      ? { kind: "found", senses }
      : { kind: "missing" });
    fixture.ai.glossFrame.mockResolvedValue({ items: [
      { requestItemId: "request-invented", value: { targetText: "invented", display: "普通释义" } }
    ] });
    await expect(fixture.generator.glossFrame(frame(["bank", "invented", "unlisted"], dictionarySettings(true)))).resolves.toEqual({ items: [
      { requestItemId: "request-bank", value: { targetText: "bank", display: "河岸；堤岸" } },
      { requestItemId: "request-invented", value: { targetText: "invented", display: "普通释义" } }
    ] });
  });

  it.each(["dictionary", "jev"] as const)("does not fall back after a %s service failure", async (service) => {
    const fixture = createFixture();
    const failure = createDiagnosticError("network", "Service disconnected", { service });
    if (service === "dictionary") fixture.dictionary.lookup.mockRejectedValue(failure);
    else fixture.jev.selectSense.mockRejectedValue(failure);
    await expect(fixture.generator.glossFrame(frame(["bank"], dictionarySettings(true)))).resolves.toMatchObject({ items: [
      { requestItemId: "request-bank", error: { reason: "network", service } }
    ] });
    expect(fixture.ai.glossFrame).not.toHaveBeenCalled();
  });

  it("rejects an unknown selected sense without accepting generated text or using fallback", async () => {
    const fixture = createFixture();
    fixture.jev.selectSense.mockResolvedValue({ senseId: "not-a-candidate" });
    await expect(fixture.generator.glossFrame(frame(["bank"], dictionarySettings(true)))).resolves.toMatchObject({ items: [
      { requestItemId: "request-bank", error: { reason: "invalid-response", service: "jev" } }
    ] });
    expect(fixture.ai.glossFrame).not.toHaveBeenCalled();
  });

  it.each(["llm", "dictionary-jev"] as const)("rejects only mismatched or blank %s answers", async mode => {
    const fixture = createFixture();
    fixture.dictionary.lookup.mockResolvedValue({ kind: "missing" });
    fixture.ai.glossFrame.mockResolvedValue({ items: [
      { requestItemId: "request-bank", value: { targetText: "crane", display: "鹤" } },
      { requestItemId: "request-crane", value: { targetText: "crane", display: "\n\u200b " } },
      { requestItemId: "request-isn’t", value: { targetText: " ISN'T ", display: " 不是 " } },
      { requestItemId: "request-café", value: { targetText: "cafe\u0301", display: "咖啡馆" } }
    ] });
    const input = frame(["bank", "crane", "isn’t", "café"], { ...DEFAULT_SETTINGS, translation: { mode, fallbackToLlm: true } });
    await expect(fixture.generator.glossFrame(input)).resolves.toMatchObject({ items: [
      { requestItemId: "request-bank", error: { reason: "invalid-response", service: "ai" } },
      { requestItemId: "request-crane", error: { reason: "invalid-response", service: "ai" } },
      { requestItemId: "request-isn’t", value: { targetText: "isn’t", display: "不是" } },
      { requestItemId: "request-café", value: { targetText: "café", display: "咖啡馆" } }
    ] });
  });

  it("shows an unambiguous definition without a key, excluding form notes and labels", async () => {
    const { ai, dictionary } = createFixture();
    const fetchImpl = vi.fn<typeof fetch>();
    const generator = createGlossGenerator({ ai, dictionary, jev: createJevClient(fetchImpl) });
    dictionary.lookup
      .mockResolvedValueOnce({ kind: "found", senses: [{ id: "one", definition: "冰川" }, { id: "two", definition: "冰川" }] })
      .mockResolvedValueOnce({ kind: "found", senses: [
        { id: "pointer", definition: "go 的过去分词" }, { id: "base", definition: "去" }
      ] })
      .mockResolvedValueOnce({ kind: "found", senses: [{ id: "name", definition: "[人名]" }] });
    const response = await generator.glossFrame(frame(["glacier", "gone", "label", "bank"], dictionarySettings(true)));
    expect(response.items).toMatchObject([
      { value: { display: "冰川" } },
      { value: { display: "去" } },
      { error: { reason: "not-found", service: "dictionary" } },
      { error: { reason: "unauthorized", service: "jev" } }
    ]);
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(ai.glossFrame).not.toHaveBeenCalled();
  });

  it.each([401, 429])("does not send queued words after Jev refuses a frame with HTTP %d", async status => {
    const fixture = createFixture();
    fixture.jev.selectSense.mockRejectedValue(createDiagnosticError(
      status === 401 ? "unauthorized" : "service-error", "Jev refused", { service: "jev", status }
    ));
    const words = Array.from({ length: 16 }, (_, index) => `word${index}`);
    const response = await fixture.generator.glossFrame(frame(words, dictionarySettings(true)));
    expect(response.items).toHaveLength(words.length);
    expect(response.items.every(item => "error" in item && item.error.status === status)).toBe(true);
    expect(fixture.jev.selectSense.mock.calls.length).toBeLessThanOrEqual(4);
    expect(fixture.ai.glossFrame).not.toHaveBeenCalled();
    fixture.jev.selectSense.mockResolvedValue({ senseId: "river" });
    await expect(fixture.generator.glossFrame(frame(["bank"]))).resolves.toMatchObject({ items: [{ value: { display: "河岸；堤岸" } }] });
  });

  it("shares four Jev slots across frames and skips a queued item whose last reader left", async () => {
    const fixture = createFixture();
    const slow = deferred<{ senseId: string }>();
    fixture.jev.selectSense.mockImplementation(() => slow.promise);
    const first = fixture.generator.glossFrame(frame(["a", "b", "c", "d"]));
    const withdrawn = new AbortController();
    const second = fixture.generator.glossFrame({
      ...frame(["e", "f"]),
      itemSignals: new Map([["request-e", withdrawn.signal]])
    });
    await vi.waitFor(() => expect(fixture.jev.selectSense).toHaveBeenCalledTimes(4));
    withdrawn.abort();
    slow.resolve({ senseId: "finance" });
    await Promise.all([first, second]);
    expect(fixture.jev.selectSense.mock.calls.map(([input]) => input.word.surface)).toEqual(["a", "b", "c", "d", "f"]);
  });

  it("starts fallback alongside Jev and cancels it only when every missing word loses its last reader", async () => {
    const fixture = createFixture();
    fixture.dictionary.lookup.mockImplementation(async ({ surface }) => surface === "bank"
      ? { kind: "found", senses }
      : { kind: "missing" });
    const slow = deferred<{ senseId: string }>();
    fixture.jev.selectSense.mockImplementation(() => slow.promise);
    fixture.ai.glossFrame.mockImplementation(async ({ signal }) => new Promise((_resolve, reject) => {
      signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
    }));
    const left = new AbortController();
    const right = new AbortController();
    const pending = fixture.generator.glossFrame({
      ...frame(["bank", "left", "right"], dictionarySettings(true)),
      itemSignals: new Map([["request-left", left.signal], ["request-right", right.signal]])
    });
    await vi.waitFor(() => expect(fixture.ai.glossFrame).toHaveBeenCalledTimes(1));
    const request = fixture.ai.glossFrame.mock.calls[0]![0];
    expect(request.items.map(item => item.token.surface)).toEqual(["left", "right"]);
    left.abort();
    expect(request.signal?.aborted).toBe(false);
    right.abort();
    expect(request.signal?.aborted).toBe(true);
    slow.resolve({ senseId: "river" });
    const response = await pending;
    expect(response.items[0]).toMatchObject({ value: { display: "河岸；堤岸" } });
  });

  it("bounds classification concurrency and avoids queued requests after cancellation", async () => {
    const fixture = createFixture();
    const response = deferred<{ senseId: string }>();
    fixture.jev.selectSense.mockImplementation(() => response.promise);
    const input = frame(Array.from({ length: 12 }, (_, index) => `word${index}`));
    const controller = new AbortController();
    input.signal = controller.signal;
    const pending = fixture.generator.glossFrame(input);
    const rejected = expect(pending).rejects.toMatchObject({ name: "AbortError" });
    await vi.waitFor(() => expect(fixture.jev.selectSense).toHaveBeenCalledTimes(4));
    controller.abort();
    response.resolve({ senseId: "river" });
    await rejected;
    expect(fixture.jev.selectSense).toHaveBeenCalledTimes(4);
    expect(fixture.ai.glossFrame).not.toHaveBeenCalled();
  });
});

function dictionarySettings(fallbackToLlm = false): GlossaSettings {
  return { ...DEFAULT_SETTINGS, translation: { mode: "dictionary-jev", fallbackToLlm } };
}

function frame(words: string[], settings = dictionarySettings()): GlossFrameBackendInput {
  return { settings, items: words.map((word) => ({
    requestItemId: `request-${word}`,
    sentence: `We walked beside the ${word}.`,
    token: { surface: word, lemma: word, startOffset: 21, endOffset: 21 + word.length }
  })) };
}

function createFixture() {
  const ai = { glossFrame: vi.fn(async (input: GlossFrameBackendInput) => ({ items: input.items.map(({ requestItemId, token }) => ({
    requestItemId, value: { targetText: token.surface, display: "普通释义" }
  })) })) };
  const dictionary = {
    id: "test-dictionary", version: "v1",
    lookup: vi.fn<Dictionary["lookup"]>(async () => ({ kind: "found", senses }))
  };
  const jev = { selectSense: vi.fn<JevClient["selectSense"]>(async () => ({ senseId: "river" })) };
  return { ai, dictionary, jev, generator: createGlossGenerator({ ai, dictionary, jev }) };
}
