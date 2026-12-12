export type DictionaryEntry = [translations: string[], bases: string[]];

// The file contains a tag, the number of entries, then one little-endian
// uint32 offset per sorted ASCII headword and an end offset. Each record is
// a null-terminated word followed by the original pair of UTF-8 JSON arrays.
// Comparisons touch only the key bytes. Only a matching value is decoded.
export const TABLE_TAG = 0x31534c47; // GLS1
const decoder = new TextDecoder("utf-8", { fatal: true });

export class DictionaryTable {
  readonly size: number;
  private readonly bytes: Uint8Array;
  private readonly view: DataView;

  constructor(buffer: ArrayBuffer) {
    this.view = new DataView(buffer);
    this.bytes = new Uint8Array(buffer);
    this.size = this.view.getUint32(4, true);
    if (this.view.getUint32(0, true) !== TABLE_TAG ||
      this.offset(0) !== 12 + 4 * this.size || this.offset(this.size) !== buffer.byteLength) {
      throw new Error("Invalid dictionary header");
    }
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
        if (!Array.isArray(entry) || entry.length !== 2 || !entry.every(part =>
          Array.isArray(part) && part.every(item => typeof item === "string" && item.trim()))) {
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
