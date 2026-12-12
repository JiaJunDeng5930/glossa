import { TABLE_TAG, type DictionaryEntry, type RareWords } from "../src/shared/services/dictionaryTable.ts";

export function encodeTable(entries: ReadonlyMap<string, DictionaryEntry>, rare?: RareWords): ArrayBuffer {
  const keys = [...entries.keys()].sort();
  const records = keys.map(key => key + "\0" + JSON.stringify(entries.get(key)));
  const headerSize = 12 + 4 * records.length + (rare?.bytes.length ?? 0);
  const size = records.reduce((sum, record) => sum + Buffer.byteLength(record), headerSize);
  const buffer = new ArrayBuffer(size);
  const bytes = Buffer.from(buffer);
  bytes.writeUInt32LE(TABLE_TAG, 0);
  bytes.writeUInt32LE(keys.length, 4);
  if (rare) bytes.set(rare.bytes, 12 + 4 * records.length);
  let offset = headerSize;
  for (const [i, record] of records.entries()) {
    bytes.writeUInt32LE(offset, 8 + 4 * i);
    offset += bytes.write(record, offset);
  }
  bytes.writeUInt32LE(offset, 8 + 4 * keys.length);
  if (offset !== size) throw new Error("Incomplete dictionary table");
  return buffer;
}

// Only expand a relationship recorded by ECDICT. Stripping suffixes from
// arbitrary page text would, for example, turn "news" into "new".
function familiarBase(word: string, [translations, bases]: DictionaryEntry): string | undefined {
  const base = bases[0];
  if (!base || bases.length !== 1 || !/^[a-z]+$/.test(base)) return;
  if (translations.every(value => /^(?:v\.\s*)?[a-z]+\s*的(?:过去式|过去分词|复数|现在分词)(?:和过去分词)?(?:形式)?$/i.test(value))) {
    return base;
  }
  if (word === base + "s" || word === base + "es" || (base.endsWith("y") && word === base.slice(0, -1) + "ies")) {
    return base;
  }
  // Retain independent nouns and adjectives such as building and learned,
  // and irregular homographs such as saw and left.
  if (translations.some(value => /(?:^|\\n|\n)\s*(?:n|a|adj|adv|prep)\./i.test(value))) return;
  const stem = base.endsWith("e") ? base.slice(0, -1) : base;
  const doubled = base + base.at(-1);
  if (word === stem + "ing" || word === base + "ing" || word === doubled + "ing"
    || word === stem + "ed" || word === doubled + "ed"
    || (base.endsWith("y") && word === base.slice(0, -1) + "ied")
    || (base.endsWith("ie") && word === base.slice(0, -2) + "ying")) return base;
}

// Lexicon entries such as "does" also occur as independent nouns. The
// high-frequency auxiliaries need their own closed set of finite forms.
function addAuxiliaries(words: Set<string>): void {
  if (words.has("be")) for (const form of ["am", "is", "are", "was", "were", "been"]) words.add(form);
  if (words.has("do")) for (const form of ["does", "did"]) words.add(form);
  if (words.has("have")) for (const form of ["has", "had"]) words.add(form);
  const subjects = {
    m: ["am", "i"],
    re: ["are", "you", "we", "they"],
    s: ["is", "he", "she", "it", "that", "what", "who", "how", "here", "where", "there", "when", "why"],
    ve: ["have", "i", "you", "we", "they", "should", "would", "could", "might", "must"],
    d: ["would", "i", "you", "he", "she", "it", "we", "they", "who"],
    ll: ["will", "i", "you", "he", "she", "it", "we", "they", "that", "there", "who"]
  } as const;
  for (const [suffix, [auxiliary, ...pronouns]] of Object.entries(subjects)) {
    if (!words.has(auxiliary)) continue;
    for (const stem of pronouns) if (stem === "i" || words.has(stem)) words.add(stem + "'" + suffix);
  }
  if (words.has("let") && words.has("us")) words.add("let's");
  if (!words.has("not")) return;
  for (const verb of ["do", "does", "did", "can", "could", "will", "would", "should", "must", "is", "are", "was", "were", "have", "has", "had", "need"]) {
    if (words.has(verb)) {
      words.add(verb === "can" ? "can't" : verb === "will" ? "won't" : verb + "n't");
    }
  }
}

export function compileReadingLists(
  lists: ReadonlyMap<string, ReadonlySet<string>>,
  entries: ReadonlyMap<string, DictionaryEntry>
): Map<string, string> {
  const forms = new Map<string, string[]>();
  for (const [word, entry] of entries) {
    const base = familiarBase(word, entry);
    if (!base) continue;
    const related = forms.get(base) ?? [];
    related.push(word);
    forms.set(base, related);
  }
  const output = new Map<string, string>();
  for (const [file, preset] of lists) {
    const words = new Set(preset);
    for (const base of preset) for (const word of forms.get(base) ?? []) words.add(word);
    addAuxiliaries(words);
    output.set("reading-" + file, [...words].sort().join("\n") + "\n");
  }
  return output;
}
