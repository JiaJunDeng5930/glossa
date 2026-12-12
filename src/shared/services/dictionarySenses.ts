export interface DictionarySense {
  id: string;
  definition: string;
  partOfSpeech?: string;
  headword?: string;
  phrases?: readonly string[];
}

// Inflected entries can consist entirely of a pointer such as “go 的过去式”.
// Their base senses are already present in the lookup, in source order.
const formNote = /[a-z'-]+\s*的(?:名词|动词|形容词)?(?:复数|过去|现在分词|第三人称|比较级|最高级|单数)/i;
const trailingForm = /[（(]\s*[a-z'-]+\s*的[^（）()]*[）)]\s*$/i;

const leadingDomain = /^(?:(?:\[[^\]]+\]|【[^】]+】)\s*)+/;

export function readableDefinition(definition: string): string | undefined {
  const text = definition.replace(trailingForm, "").trim();
  if (formNote.test(text) || !/\p{Script=Han}/u.test(text.replace(leadingDomain, ""))) return;
  return text;
}

const partOfSpeechPattern = /^((?:(?:adj|adv|pron|prep|conj|interj|int|num|art|aux|abbr|modal|linkv|vbl|pref|suff|symb|vt|vi|n|v|a|pl)\.\s*(?:(?:\/|&|,|，|and)\s*)?)+)/i;

export function splitDictionarySenses(translation: string): Array<Omit<DictionarySense, "id">> {
  const senses: Array<Omit<DictionarySense, "id">> = [];
  for (const rawLine of translation.replaceAll("\\n", "\n").split(/\r?\n/)) {
    let line = rawLine.trim();
    if (!line) continue;
    const partOfSpeech = line.match(partOfSpeechPattern)?.[1]?.trim();
    if (partOfSpeech) line = line.slice(partOfSpeech.length).trim();
    const domain = line.match(leadingDomain)?.[0]?.trim() ?? "";
    if (domain) line = line.slice(domain.length).trim();
    const definitions = splitOutsideBrackets(line);
    for (const definition of definitions) {
      senses.push({ definition: domain ? `${domain} ${definition}` : definition, ...(partOfSpeech ? { partOfSpeech } : {}) });
    }
    // Even a source line containing only a label is still retained as a candidate.
    if (definitions.length === 0) senses.push({ definition: rawLine.trim() });
  }
  return senses;
}

function splitOutsideBrackets(text: string): string[] {
  const closingBrackets: Record<string, string> = { "(": ")", "（": "）", "[": "]", "【": "】", "{": "}", "〈": "〉", "《": "》" };
  const stack: string[] = [];
  const parts: string[] = [];
  let start = 0;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]!;
    if (closingBrackets[char]) stack.push(closingBrackets[char]!);
    else if (char === stack[stack.length - 1]) stack.pop();
    else if (stack.length === 0 && /[,，;；、]/.test(char)) {
      const part = text.slice(start, index).trim();
      if (part) parts.push(part);
      start = index + 1;
    }
  }
  const last = text.slice(start).trim();
  if (last) parts.push(last);
  return parts;
}
