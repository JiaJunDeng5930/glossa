import type { VocabularyRecord } from "../shared/types";

const DAY_MS = 24 * 60 * 60 * 1_000;

export function vocabularyKey(lang: string, lemma: string): string {
  return `${lang}:${normalizeLemma(lemma)}`;
}

export function normalizeLemma(value: string): string {
  return value.trim().replaceAll("’", "'").toLowerCase();
}

export function createCandidateRecord(
  lemma: string,
  surface: string,
  lang: string,
  now: number
): VocabularyRecord {
  return {
    key: vocabularyKey(lang, lemma),
    lemma: normalizeLemma(lemma),
    surface,
    lang,
    state: "candidate",
    lastShownAt: now
  };
}

export function markRecordShown(record: VocabularyRecord, now: number): VocabularyRecord {
  // A displayed gloss is the recognition signal: continuing to read accepts the word as known.
  return {
    ...record,
    state: record.state === "candidate" ? "known" : record.state,
    lastShownAt: now
  };
}

export function markRecordClicked(record: VocabularyRecord, now: number, learningWindowDays: number): VocabularyRecord {
  // Card creation extends visibility for the configured learning window before the word settles as known.
  return {
    ...record,
    state: "learning_active",
    expiresAt: now + learningWindowDays * DAY_MS,
    lastClickedAt: now
  };
}

export function transitionExpiredLearning(record: VocabularyRecord, now: number): VocabularyRecord {
  const hasLiveWindow = Number.isFinite(record.expiresAt) && record.expiresAt! > now;
  if (record.state === "learning_active" && !hasLiveWindow) {
    const { expiresAt: _expiresAt, ...rest } = record;
    return { ...rest, state: "known" };
  }
  return record;
}
