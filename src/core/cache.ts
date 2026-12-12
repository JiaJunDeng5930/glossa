import { hashText } from "../shared/hash";
import type { GlossaSettings } from "../shared/types";
import { LOCAL_READING_VERSION } from "../shared/services/localDictionary";
import { dictionaryIdentity } from "../shared/services/dictionary";

export interface GlossCacheKeyInput {
  targetLang: string;
  sentence: string;
  targetText: string;
  targetSpan: readonly [number, number];
  settings: GlossaSettings;
}

export function buildGlossCacheKey(input: GlossCacheKeyInput): Promise<string> {
  return createGlossKeyBuilder(input.settings)(input);
}

// Tokens arrive grouped by sentence. Retain just the current sentence and
// its digest, so long-lived sessions never accumulate text from the article.
export function createGlossKeyBuilder(settings: GlossaSettings) {
  let generationHash: Promise<string> | undefined;
  let current: { sentence: string; hash: Promise<string> } | undefined;
  return async (input: Omit<GlossCacheKeyInput, "settings">): Promise<string> => {
    generationHash ??= hashText(glossGenerationIdentity(settings));
    if (current?.sentence !== input.sentence) {
      current = { sentence: input.sentence, hash: hashText(input.sentence) };
    }
    const [generation, sentence] = await Promise.all([generationHash, current.hash]);
    return [
      "gloss", input.targetLang, generation, sentence,
      input.targetText.toLocaleLowerCase("en-US"),
      `${input.targetSpan[0]}-${input.targetSpan[1]}`
    ].join(":");
  };
}

export interface CardCacheKeyInput {
  lang: string;
  lemma: string;
  targetLang: string;
  promptVersion: string;
  sentence: string;
  targetSpan: readonly [number, number];
}

export async function buildCardCacheKey(input: CardCacheKeyInput): Promise<string> {
  // Repeated spellings can have different meanings even within the same sentence.
  // Duplicate confirmation still applies to the word as a whole.
  const sentenceHash = await hashText(input.sentence);
  return [
    "card",
    input.lang,
    input.targetLang,
    input.promptVersion,
    input.lemma.toLocaleLowerCase("en-US"),
    sentenceHash,
    `${input.targetSpan[0]}-${input.targetSpan[1]}`
  ].join(":");
}

export function glossGenerationIdentity(settings: GlossaSettings): string {
  if (settings.translation.mode === "dictionary") {
    return JSON.stringify(["dictionary", dictionaryIdentity.id, dictionaryIdentity.version, LOCAL_READING_VERSION]);
  }
  const llmIdentity = [
    settings.ai.provider,
    settings.ai.endpoint,
    settings.ai.reasoningEffort,
    settings.ai.apiKey ?? "",
    settings.promptVersion,
    settings.modelVersion,
    settings.prompts.gloss
  ];
  if (settings.translation.mode === "llm") return JSON.stringify(["llm", ...llmIdentity]);
  return JSON.stringify([
    "dictionary-jev",
    settings.translation.fallbackToLlm,
    dictionaryIdentity.id,
    dictionaryIdentity.version,
    settings.jev.endpoint,
    settings.jev.model,
    settings.jev.apiKey ?? "",
    ...(settings.translation.fallbackToLlm ? llmIdentity : [])
  ]);
}

export function glossScanConfigHash(settings: GlossaSettings): string {
  const value = [
    settings.knownWordList,
    String(settings.glossCacheTtlMs),
    glossGenerationIdentity(settings)
  ].join("\n");
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}
