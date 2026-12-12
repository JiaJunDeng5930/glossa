import { splitDictionarySenses } from "../src/shared/services/dictionarySenses.ts";
import type { PhraseHints } from "../src/shared/services/dictionaryTable.ts";

const functionWords = new Set((
  "a an the is are be am was were being been have has had do does did will would could should may might must can "
  + "this that these those it its you your she her his him they them their he we our us my me who which how what "
  + "whom where when whose if or and so for as in at on with from to under before after about behind by into without not now "
  + "some other only most any many all each more such one two both also over off out through than down nor upon up while"
).split(" "));

interface Candidate {
  text: string;
  verb: boolean;
}

// Phrase translations are only evidence about an existing sense. They are
// never displayed as definitions for the individual words of the phrase.
export function compilePhrases(
  rows: readonly string[][],
  wordColumn: number,
  translationColumn: number,
  entries: ReadonlyMap<string, [Set<string>, Set<string>]>
): Record<string, PhraseHints> {
  const cache = new Map<string, Candidate[]>();
  function candidates(word: string): Candidate[] {
    const known = cache.get(word);
    if (known) return known;
    const values = new Map<string, Candidate>();
    for (const translation of entries.get(word)?.[0] ?? []) {
      for (const { definition: text, partOfSpeech: part } of splitDictionarySenses(translation)) {
        if (!/^\p{Script=Han}{1,8}$/u.test(text) || part === "abbr.") continue;
        const verb = /^v(?:i|t)?\./.test(part ?? "");
        if (!values.has(text) || !verb) values.set(text, { text, verb });
      }
    }
    const result = [...values.values()];
    cache.set(word, result);
    return result;
  }

  const byWord = new Map<string, Map<string, string>>();
  for (const row of rows) {
    const phrase = row[wordColumn]!.trim().replace(/^(?:a|an|the) /, "");
    if (!/^[a-z]+(?: [a-z]+){1,3}$/.test(phrase) || /\b(?:sb|sth|smb|esp|etc)\b/.test(phrase)) continue;
    const words = phrase.split(" ");
    if (new Set(words).size !== words.length || words.filter(word => !functionWords.has(word)).length < 2) continue;
    const translation = row[translationColumn]!.split(/\\n|\n/)
      .filter(line => !line.includes("[网络]")).join("\n").replace(/\[[^\]]+\]|【[^】]+】/g, "");
    if (!translation) continue;
    for (const [index, word] of words.entries()) {
      if (word.length < 3 || functionWords.has(word)) continue;
      const senses = candidates(word);
      if (senses.length < 2) continue;
      const matches = senses.filter(({ text }) => text.length >= 2 && translation.includes(text));
      if (matches.length !== 1 || matches[0] === senses[0]) continue;
      const { text, verb } = matches[0]!;
      // A noun compound ending in "book" cannot promote "登记" just
      // because a specialist translation happens to contain "登记簿".
      if (verb && !senses[0]!.verb && (index > 0 || words[1] === "of")) continue;
      if (words.some(other => other !== word && candidates(other).some(sense => sense.text === text))) continue;
      let hints = byWord.get(word);
      if (!hints) byWord.set(word, hints = new Map());
      const template = words.map((part, i) => index === i ? "*" : part).join(" ");
      hints.set(template, hints.has(template) && hints.get(template) !== text ? "" : text);
    }
  }

  const groups = new Map<string, PhraseHints>();
  for (const [word, hints] of byWord) {
    const grouped: PhraseHints = {};
    for (const [phrase, text] of hints) if (text) (grouped[text] ??= []).push(phrase);
    if (Object.keys(grouped).length) groups.set(word, grouped);
  }
  return Object.fromEntries(groups);
}

export function assertPhrases(word: string, translations: string[], hints: PhraseHints): void {
  const meanings = new Set(translations.flatMap(splitDictionarySenses).map(sense => sense.definition));
  const seen = new Set<string>();
  for (const [meaning, phrases] of Object.entries(hints)) {
    if (!meanings.has(meaning) || !Array.isArray(phrases) || !phrases.length) {
      throw new Error("Invalid ECDICT meaning for " + word);
    }
    for (const phrase of phrases) {
      if (typeof phrase !== "string" || !/^(?:[a-z]+|\*)(?: (?:[a-z]+|\*)){1,3}$/.test(phrase)
        || phrase.split("*").length !== 2 || seen.has(phrase)) throw new Error("Invalid ECDICT phrase for " + word);
      seen.add(phrase);
    }
  }
  if (!seen.size) throw new Error("Empty ECDICT phrases for " + word);
}
