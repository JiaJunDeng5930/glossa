import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DictionaryTable, partitionName, wordHash } from "../src/shared/services/dictionaryTable.ts";
import { checkEcdictAssets } from "./ecdict.mjs";

// Read the actual extension files with the same decoder as the worker. A
// valid source manifest alone cannot catch a missing key or a false negative
// in the filter, either of which would silently hide a word on the page.
const dist = process.argv[2] ?? fileURLToPath(new URL("../dist/", import.meta.url));
const root = resolve(dist, "assets/dictionaries/ecdict");
const packaged = JSON.parse(await readFile(resolve(root, "manifest.json"), "utf8"));
const tables = new Map();
let entries = 0;
for (const [name, part] of Object.entries(packaged.partitions)) {
  assert.match(name, /^(?:common|words-[a-f0-9]{2})$/);
  assert.equal(part.file, name + ".bin");
  const bytes = await readFile(resolve(root, part.file));
  assert.equal(bytes.length, part.bytes, part.file);
  assert.equal(createHash("sha256").update(bytes).digest("hex"), part.sha256, part.file);
  const table = new DictionaryTable(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
  assert.equal(table.size, part.entries, name);
  tables.set(name, table);
  entries += table.size;
}

const common = tables.get("common");
assert(common?.rare, "Missing dictionary filter");
let checked = 0;
let phrases = 0;
const source = await checkEcdictAssets((_initial, words) => {
  for (const [word, expected] of Object.entries(words)) {
    let entry = common.lookup(word);
    if (!entry) {
      const hash = wordHash(word);
      assert(common.rare.mayContain(hash), `Filter excluded ${word}`);
      entry = tables.get(partitionName(hash))?.lookup(word);
    }
    assert.deepEqual(entry, expected, word);
    if (entry[2]) for (const matches of Object.values(entry[2])) phrases += matches.length;
    checked++;
  }
});
assert.equal(packaged.id, source.id);
assert.equal(packaged.version, source.version);
assert.equal(entries, checked);
assert.equal(checked, source.coverage.entries);
console.log(`Verified ${checked} packaged dictionary entries and ${phrases} phrase matches in ${tables.size} files.`);
