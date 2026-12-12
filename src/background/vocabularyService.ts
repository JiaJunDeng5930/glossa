import { normalizeLemma } from "../core/state";
import { createDiagnosticError } from "../shared/errors";
import type { ExtensionStorage } from "../storage/db";

export function createVocabularyService(storage: ExtensionStorage) {
  const lemmaFrom = (value: string): string => {
    const lemma = normalizeLemma(value);
    if (!lemma) throw createDiagnosticError("runtime", "Known word lemma must not be empty", { service: "runtime" });
    return lemma;
  };
  return {
    async activeWords(now: number) {
      const records = await storage.lexicon.listByState("learning_active");
      return records.flatMap(({ lemma, expiresAt }) =>
        expiresAt !== undefined && Number.isFinite(expiresAt) && expiresAt > now ? [{ lemma, expiresAt }] : []);
    },
    countKnown: () => storage.lexicon.countByState("known"),
    async listKnown() {
      const records = await storage.lexicon.listByState("known");
      return records.sort((left, right) => left.lemma.localeCompare(right.lemma));
    },
    addKnown: (lemma: string, now: number) => storage.lexicon.addKnown(lemmaFrom(lemma), now),
    removeKnown: (lemma: string) => storage.lexicon.removeKnown(lemmaFrom(lemma)),
    clearKnown: () => storage.lexicon.clearKnown()
  };
}
