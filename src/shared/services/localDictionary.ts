import { createDiagnosticError } from "../errors";
import type { AnkiCard, TokenCandidate } from "../types";
import type { Dictionary, DictionarySense } from "./dictionary";

// Inflected entries can consist entirely of a pointer such as “go 的过去式”.
// Their base senses are already present in the lookup, in source order.
const formNote = /[a-z'-]+\s*的(?:名词|动词|形容词)?(?:复数|过去|现在分词|第三人称|比较级|最高级|单数)/i;
const trailingForm = /[（(]\s*[a-z'-]+\s*的[^（）()]*[）)]\s*$/i;

export const LOCAL_READING_VERSION = "local-v2";

interface ReadingContext {
  sentence: string;
  token: Pick<TokenCandidate, "surface" | "startOffset" | "endOffset">;
}

interface Meaning {
  text: string;
  priority: number;
  part: string;
}

// Prefer a part of speech only when a nearby word gives a useful cue. Read
// the selected occurrence, not the first matching spelling in the sentence.
function usage({ sentence, token: { surface, startOffset, endOffset } }: ReadingContext) {
  const before = sentence.slice(Math.max(0, startOffset - 48), startOffset).toLowerCase();
  const previous = before.match(/\b([a-z]+|\d+)\s+$/)?.[1] ?? "";
  const next = sentence.slice(endOffset, endOffset + 32).toLowerCase().match(/^\s+([a-z]+)\b/)?.[1] ?? "";
  const article = /^(?:a|an|the|my|your|his|her|our|their|its|this|that|these|those)$/;
  const counted = /^(?:\d+|one|two|three|four|five|six|seven|eight|nine|ten|many|few|several|both|each|every)$/;
  const auxiliary = /^(?:is|are|was|were|has|had|have|can|could|would|will|should|may|might|must|does|do|did)$/;
  const preposition = /^(?:in|by|of|at|to|on|up|over|past|under|through|across|with|for|from|into|out|off|as)$/;
  const finiteVerb = /^(?:he|she|it|i|we|they|you|who|can|could|will|would|must|shall|should|may|might|cannot)$/;
  const word = surface.toLowerCase();
  if (counted.test(previous)) return { part: "noun", base: true };
  if (article.test(previous)) {
    if (next && !auxiliary.test(next) && !preposition.test(next) && !/(?:ed|s)$/.test(next)
      && !/^(?:and|or|but|who|that|which|when|where)$/.test(next)) return { part: "adjective" };
    return { part: "noun" };
  }
  if (finiteVerb.test(previous) || (previous === "to" && article.test(next))
    || (/(?:ed|ing)$/.test(word) && (auxiliary.test(previous) || /,\s*$/.test(before)))
    || (/s$/.test(word) && previous && !preposition.test(previous) && (article.test(next) || preposition.test(next)))) {
    return { part: "verb", base: !/^(?:to|can|could|will|would|must|shall|should|may|might|cannot)$/.test(previous) };
  }
  if (preposition.test(previous) && !next) return { part: "noun" };
  return undefined;
}

function partOfSpeech(label = ""): string {
  if (/^v(?:t|i)?\./.test(label)) return "verb";
  if (/^(?:n|pl)\./.test(label)) return "noun";
  if (/^(?:a|adj)\./.test(label)) return "adjective";
  return label;
}

function meanings(senses: readonly DictionarySense[], context?: ReadingContext): Meaning[] {
  const preferred = context && usage(context);
  const original = context?.token.surface.toLowerCase();
  const candidates: Meaning[] = [];
  for (const { definition, partOfSpeech: label, headword } of senses) {
    const text = definition.replace(trailingForm, "").trim();
    if (!text || formNote.test(text) || !/\p{Script=Han}/u.test(text)) continue;
    const part = partOfSpeech(label);
    // Keep specialist terms and expansions of acronyms available on demand.
    // Within each group ECDICT order stays stable.
    const specialist = text.startsWith("[") || text.startsWith("【") || part === "abbr.";
    const mismatch = preferred && part !== preferred.part;
    const inflected = preferred?.base && headword && headword === original;
    const priority = (specialist ? 4 : 0) + (mismatch ? 2 : 0) + (inflected ? 1 : 0);
    candidates.push({ text, priority, part });
  }
  if (!candidates.length) return [...new Set(senses.map(sense => sense.definition))]
    .map(text => ({ text, priority: 0, part: "" }));
  const seen = new Set<string>();
  return candidates.sort((a, b) => a.priority - b.priority).filter(({ text }) => {
    if (seen.has(text)) return false;
    seen.add(text);
    return true;
  });
}

export function dictionaryDefinitions(senses: readonly DictionarySense[], context?: ReadingContext): string[] {
  return meanings(senses, context).map(meaning => meaning.text);
}

export function dictionaryLabel(senses: readonly DictionarySense[], context?: ReadingContext): { display: string; definitions?: string[] } {
  const ranked = meanings(senses, context);
  const definitions = ranked.map(meaning => meaning.text);
  const first = ranked[0]!;
  const second = ranked[1];
  // A pair is useful for two short alternatives (e.g. crane). Long lists
  // belong in the disclosure, where they cannot push punctuation away.
  const alternatives = second && first.priority === second.priority && first.part === second.part;
  const pair = alternatives ? first.text + "、" + second.text : "";
  const compact = !context || (first.part !== "verb" && first.part !== "adjective"
    && (ranked[2]?.part !== first.part || ranked[2]?.priority !== first.priority));
  const display = pair && compact && pair.length <= Math.min(6, context?.token.surface.length ?? 6)
    && !pair.includes("[") ? pair : first.text;
  return definitions.length > 1 ? { display, definitions } : { display };
}

export async function dictionaryCard(
  dictionary: Dictionary,
  sentence: string,
  token: TokenCandidate,
  chosenDefinition?: string
): Promise<AnkiCard> {
  const { startOffset: start, endOffset: end, surface } = token;
  if (!surface || !Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end > sentence.length || sentence.slice(start, end) !== surface) {
    throw createDiagnosticError("invalid-response", "Word no longer matches the selected text", { service: "dictionary" });
  }
  const entry = await dictionary.lookup(token);
  if (entry.kind === "missing" || !entry.senses.length) {
    throw createDiagnosticError("not-found", "Word absent from dictionary", { code: "dictionary-word-not-found", service: "dictionary" });
  }
  const front = escapeHtml(sentence.slice(0, start)) + "<b>" + escapeHtml(surface) + "</b>" + escapeHtml(sentence.slice(end));
  const definitions = dictionaryDefinitions(entry.senses, { sentence, token });
  if (chosenDefinition !== undefined && !definitions.includes(chosenDefinition)) {
    throw createDiagnosticError("invalid-response", "Chosen definition is no longer in the dictionary", {
      code: "dictionary-choice-unavailable", service: "dictionary"
    });
  }
  const back = chosenDefinition === undefined
    ? definitions.slice(0, 5).map(escapeHtml).join("；")
    : escapeHtml(chosenDefinition);
  return { front, back };
}

function escapeHtml(text: string): string {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}
