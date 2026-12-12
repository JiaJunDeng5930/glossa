import { createDiagnosticError } from "../errors";
import type { AnkiCard, TokenCandidate } from "../types";
import type { Dictionary, DictionarySense } from "./dictionary";

// Inflected entries can consist entirely of a pointer such as “go 的过去式”.
// Their base senses are already present in the lookup, in source order.
const formNote = /[a-z'-]+\s*的(?:名词|动词|形容词)?(?:复数|过去|现在分词|第三人称|比较级|最高级|单数)/i;
const trailingForm = /[（(]\s*[a-z'-]+\s*的[^（）()]*[）)]\s*$/i;

export function dictionaryDefinitions(senses: readonly DictionarySense[]): string[] {
  const definitions = new Set<string>();
  const specialist = new Set<string>();
  const notes = new Set<string>();
  for (const { definition } of senses) {
    const short = definition.replace(trailingForm, "").trim();
    if (!short || formNote.test(short) || !/\p{Script=Han}/u.test(short)) {
      notes.add(definition);
    } else if (short.startsWith("[") || short.startsWith("【")) {
      specialist.add(short);
    } else {
      definitions.add(short);
    }
  }
  const meanings = [...definitions, ...specialist];
  return meanings.length ? meanings : [...notes];
}

export function dictionaryLabel(senses: readonly DictionarySense[]): { display: string; definitions?: string[] } {
  const definitions = dictionaryDefinitions(senses);
  // A short second sense makes an ambiguous entry useful without suggesting
  // that a context-free dictionary knows which meaning the author intended.
  const first = definitions[0]!;
  const pair = definitions.length > 1 ? definitions.slice(0, 2).join("、") : first;
  const display = pair.length <= 6 && !pair.includes("[") ? pair : first;
  return definitions.length > 1 ? { display, definitions } : { display };
}

export async function dictionaryCard(
  dictionary: Dictionary,
  sentence: string,
  token: TokenCandidate
): Promise<AnkiCard> {
  const { startOffset: start, endOffset: end, surface } = token;
  if (!surface || start < 0 || end > sentence.length || sentence.slice(start, end) !== surface) {
    throw createDiagnosticError("invalid-response", "Word no longer matches the selected text", { service: "dictionary" });
  }
  const entry = await dictionary.lookup(token);
  if (entry.kind === "missing" || !entry.senses.length) {
    throw createDiagnosticError("not-found", "Word absent from dictionary", { code: "dictionary-word-not-found", service: "dictionary" });
  }
  const front = escapeHtml(sentence.slice(0, start)) + "<b>" + escapeHtml(surface) + "</b>" + escapeHtml(sentence.slice(end));
  const back = dictionaryDefinitions(entry.senses).slice(0, 5).map(escapeHtml).join("；");
  return { front, back };
}

function escapeHtml(text: string): string {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}
