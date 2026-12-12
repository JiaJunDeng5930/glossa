import { DictionaryTable, partitionName, wordHash, type DictionaryEntry } from "./dictionaryTable";
import manifest from "../../../assets/dictionaries/ecdict/manifest.json" with { type: "json" };
import { createDiagnosticError, diagnosticErrorFrom } from "../errors";

export interface DictionarySense {
  id: string;
  definition: string;
  partOfSpeech?: string;
  headword?: string;
}

export interface Dictionary {
  readonly id: string;
  readonly version: string;
  prepare?(): Promise<void>;
  lookup(word: { surface: string; lemma: string }, signal?: AbortSignal): Promise<
    { kind: "found"; senses: readonly DictionarySense[] } | { kind: "missing" }
  >;
}

export const dictionaryIdentity = Object.freeze({ id: manifest.id, version: manifest.version });

const dictionaryAssetRoot = "assets/dictionaries/ecdict/";
const maxRareBytes = 6 * 1024 * 1024;
const partOfSpeechPattern = /^((?:(?:adj|adv|pron|prep|conj|interj|int|num|art|aux|abbr|modal|linkv|vbl|pref|suff|symb|vt|vi|n|v|a|pl)\.\s*(?:(?:\/|&|,|，|and)\s*)?)+)/i;

export function createDictionary(): Dictionary {
  return new EcdictDictionary();
}

export class EcdictDictionary implements Dictionary {
  readonly id = dictionaryIdentity.id;
  readonly version = dictionaryIdentity.version;
  private readonly fetchImpl: typeof fetch;
  private readonly assetUrl: (path: string) => string;
  private readonly tables = new Map<string, Promise<DictionaryTable>>();
  private readonly rareSizes = new Map<string, number>();
  private rareBytes = 0;

  constructor(options: { fetchImpl?: typeof fetch; assetUrl?: (path: string) => string } = {}) {
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.assetUrl = options.assetUrl ?? ((path) => chrome.runtime.getURL(path));
  }

  async lookup(word: { surface: string; lemma: string }, signal?: AbortSignal): Promise<
    { kind: "found"; senses: readonly DictionarySense[] } | { kind: "missing" }
  > {
    signal?.throwIfAborted();
    const pending = [...new Set([word.surface, word.lemma].map(normalizeDictionaryWord))];
    const visited = new Set<string>();
    const senses: DictionarySense[] = [];
    while (pending.length > 0) {
      signal?.throwIfAborted();
      const headword = pending.shift()!;
      if (visited.has(headword) || !/^[a-z]+(?:[-'][a-z]+)*$/.test(headword)) continue;
      visited.add(headword);
      const entry = await this.find("common", headword, signal);
      if (!entry) continue;
      const [translations, bases] = entry;
      for (const [translationIndex, translation] of translations.entries()) {
        for (const [senseIndex, sense] of splitDictionarySenses(translation).entries()) {
          senses.push({ headword, id: `${this.id}:${headword}:${translationIndex}:${senseIndex}`, ...sense });
        }
      }
      pending.push(...bases);
    }
    return senses.length > 0 ? { kind: "found", senses } : { kind: "missing" };
  }

  async prepare(): Promise<void> {
    await this.table("common");
  }

  private table(name: string): Promise<DictionaryTable> {
    let pending = this.tables.get(name);
    if (!pending) {
      // Each subscriber can leave independently. Only the shared load owns
      // the cached promise, including retry after a failed asset read.
      pending = this.load(name).catch(error => {
        this.tables.delete(name);
        throw error;
      });
      this.tables.set(name, pending);
    }
    return pending;
  }

  private async find(name: string, word: string, signal?: AbortSignal): Promise<DictionaryEntry | undefined> {
    signal?.throwIfAborted();
    const pending = this.table(name);
    const table = await abortable(pending, signal);
    signal?.throwIfAborted();
    const bytes = this.rareSizes.get(name);
    if (bytes !== undefined) {
      this.rareSizes.delete(name);
      this.rareSizes.set(name, bytes);
    }
    try {
      const result = table.lookup(word);
      if (result || name !== "common") return result;
      const hash = wordHash(word);
      if (table.rare && !table.rare.mayContain(hash)) return undefined;
      return this.find(partitionName(hash), word, signal);
    } catch (error) {
      if (this.tables.get(name) === pending) this.evict(name);
      throw diagnosticErrorFrom(error, { reason: "invalid-response", message: "Invalid dictionary record", service: "dictionary" });
    }
  }

  private evict(name: string): void {
    this.tables.delete(name);
    this.rareBytes -= this.rareSizes.get(name) ?? 0;
    this.rareSizes.delete(name);
  }

  private async load(name: string): Promise<DictionaryTable> {
    try {
      const fetchImpl = this.fetchImpl;
      const response = await fetchImpl(this.assetUrl(`${dictionaryAssetRoot}${name}.bin`));
      if (!response.ok || !response.body) {
        throw createDiagnosticError("service-error", `ECDICT asset load failed: ${name} (HTTP ${response.status})`, { service: "dictionary", status: response.status });
      }
      const bytes = await response.arrayBuffer();
      const table = new DictionaryTable(bytes);
      if (name !== "common") {
        this.rareSizes.set(name, bytes.byteLength);
        this.rareBytes += bytes.byteLength;
        while (this.rareSizes.size > 1 && this.rareBytes > maxRareBytes) this.evict(this.rareSizes.keys().next().value!);
      }
      return table;
    } catch (error) {
      throw diagnosticErrorFrom(error, { reason: "invalid-response", message: `ECDICT asset could not be read: ${name}`, service: "dictionary" });
    }
  }
}

function normalizeDictionaryWord(value: string): string {
  return value.trim().toLowerCase().replaceAll("’", "'");
}

function splitDictionarySenses(translation: string): Array<Omit<DictionarySense, "id">> {
  const senses: Array<Omit<DictionarySense, "id">> = [];
  for (const rawLine of translation.replaceAll("\\n", "\n").split(/\r?\n/)) {
    let line = rawLine.trim();
    if (!line) continue;
    const partOfSpeech = line.match(partOfSpeechPattern)?.[1]?.trim();
    if (partOfSpeech) line = line.slice(partOfSpeech.length).trim();
    const domain = line.match(/^(?:(?:\[[^\]]+\]|【[^】]+】)\s*)+/)?.[0]?.trim() ?? "";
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

function abortable<T>(promise: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", onAbort));
  });
}
