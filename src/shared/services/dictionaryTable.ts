export type PhraseHints = Record<string, string[]>;
export type DictionaryEntry = [translations: string[], bases: string[], hints?: PhraseHints];

// The file contains a tag, the number of entries, then one little-endian
// uint32 offset per sorted ASCII headword and an end offset. Each record is
// a null-terminated word followed by the UTF-8 translations, bases and optional phrase hints.
// Comparisons touch only the key bytes. Only a matching value is decoded.
export const TABLE_TAG = 0x33534c47; // GLS3

// A Bloom filter next to the common entries avoids opening a data file for
// most names and identifiers. Positives always go through exact comparison.
// 2^22 bits for ~356,000 keys, with eight probes per lookup.
const FILTER_BYTES = 1 << 19;

export function wordHash(word: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < word.length; i++) hash = Math.imul(hash ^ word.charCodeAt(i), 0x01000193);
  return hash >>> 0;
}

export function partitionName(hash: number): string {
  return "words-" + (hash >>> 24).toString(16).padStart(2, "0");
}

export class RareWords {
  readonly bytes: Uint8Array;

  constructor(bytes: Uint8Array = new Uint8Array(FILTER_BYTES)) {
    if (bytes.length !== FILTER_BYTES) throw new Error("Invalid dictionary filter size");
    this.bytes = bytes;
  }

  add(hash: number): void {
    this.probe(hash, true);
  }

  mayContain(hash: number): boolean {
    return this.probe(hash, false);
  }

  private probe(hash: number, insert: boolean): boolean {
    const step = (hash >>> 10) | 1;
    for (let i = 0; i < 8; i++, hash += step) {
      const index = (hash >>> 3) & (FILTER_BYTES - 1);
      const bit = 1 << (hash & 7);
      if (insert) this.bytes[index] = this.bytes[index]! | bit;
      else if (!(this.bytes[index]! & bit)) return false;
    }
    return true;
  }
}

const decoder = new TextDecoder("utf-8", { fatal: true });

function strings(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(item => typeof item === "string" && item.trim());
}

export class DictionaryTable {
  readonly size: number;
  readonly rare?: RareWords;
  private readonly bytes: Uint8Array;
  private readonly view: DataView;

  constructor(buffer: ArrayBuffer) {
    this.view = new DataView(buffer);
    this.bytes = new Uint8Array(buffer);
    this.size = this.view.getUint32(4, true);
    const header = 12 + 4 * this.size;
    const first = this.offset(0);
    if (this.view.getUint32(0, true) !== TABLE_TAG || first < header || first > buffer.byteLength
      || this.offset(this.size) !== buffer.byteLength) throw new Error("Invalid dictionary header");
    if (first !== header) this.rare = new RareWords(this.bytes.subarray(header, first));
  }

  lookup(word: string): DictionaryEntry | undefined {
    let low = 0;
    let high = this.size;
    while (low < high) {
      const index = (low + high) >>> 1;
      const start = this.offset(index);
      const end = this.offset(index + 1);
      if (start < this.offset(0) || start >= end || end > this.bytes.length) throw new Error("Invalid dictionary offsets");
      let i = 0;
      while (i < word.length && start + i < end && this.bytes[start + i] === word.charCodeAt(i)) i++;
      if (start + i >= end) throw new Error("Truncated dictionary record");
      const order = this.bytes[start + i]! - (i < word.length ? word.charCodeAt(i) : 0);
      if (order < 0) low = index + 1;
      else if (order > 0) high = index;
      else {
        const entry: unknown = JSON.parse(decoder.decode(this.bytes.subarray(start + i + 1, end)));
        if (!Array.isArray(entry) || (entry.length !== 2 && entry.length !== 3)
          || !strings(entry[0]) || !strings(entry[1])
          || (entry.length === 3 && (!entry[2] || typeof entry[2] !== "object"
            || Array.isArray(entry[2]) || !Object.values(entry[2]).every(strings)))) {
          throw new Error("Invalid dictionary entry");
        }
        return entry as DictionaryEntry;
      }
    }
    return undefined;
  }

  private offset(index: number): number {
    return this.view.getUint32(8 + index * 4, true);
  }
}
