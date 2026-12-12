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
