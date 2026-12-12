import { KNOWN_WORD_LISTS, type KnownWordListId } from "../shared/knownWordLists";
export { KNOWN_WORD_LISTS } from "../shared/knownWordLists";
import { normalizeLemma } from "./state";

const FALLBACK_KNOWN_WORDS = [
  "a",
  "an",
  "and",
  "are",
  "as",
  "at",
  "be",
  "by",
  "for",
  "from",
  "in",
  "is",
  "it",
  "of",
  "on",
  "or",
  "that",
  "the",
  "this",
  "to",
  "with"
];

export function createKnownWordSet(words: Iterable<string> = FALLBACK_KNOWN_WORDS): Set<string> {
  const known = new Set<string>();
  for (const word of words) known.add(normalizeLemma(word));
  return known;
}

export function isKnownLemma(known: ReadonlySet<string>, value: string): boolean {
  return known.has(normalizeLemma(value));
}

// Both the page and the worker resolve identifiers against the same packaged
// files. Never accept a resource URL or path from a message.
export async function fetchKnownWordList(listId: KnownWordListId, timeoutMs = 2_000): Promise<string> {
  const list = KNOWN_WORD_LISTS.find(item => item.id === listId);
  if (!list) throw new Error("Unknown word list");
  const url = chrome.runtime.getURL(list.file);
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        reject(new Error("Word list read timed out"));
        controller.abort();
      }, timeoutMs);
    });
    const response = await Promise.race([fetch(url, { signal: controller.signal }), deadline]);
    if (!response.ok) throw new Error("Word list unavailable");
    const text = await Promise.race([response.text(), deadline]);
    if (!text.trim()) throw new Error("Empty word list");
    return text;
  } finally {
    clearTimeout(timer);
  }
}

export async function loadKnownWords(
  listId: KnownWordListId,
  recover?: () => Promise<string | undefined>
): Promise<Set<string>> {
  let text: string | undefined;
  try {
    text = await fetchKnownWordList(listId, recover ? 500 : undefined);
  } catch {
    text = await recover?.();
  }
  return text ? createKnownWordSet(text.split(/\s+/).filter(Boolean)) : createKnownWordSet();
}
