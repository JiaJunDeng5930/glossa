function preset<Id extends string>(id: Id, label: string) {
  return {
    id, label,
    source: `assets/known-wordlists/${id}.txt`,
    file: `assets/known-wordlists/reading-${id}.txt`
  } as const;
}

export const KNOWN_WORD_LISTS = [
  preset("junior-high", "初中课标词汇"),
  preset("senior-high", "高中课标词汇"),
  preset("cet4", "四级 4882 词"),
  preset("cet6", "六级 5953 词"),
  preset("toefl", "托福 6586 词"),
  preset("gre", "GRE 10326 词"),
  preset("coca-20000", "COCA 20000 高频词")
] as const;

export type KnownWordListId = typeof KNOWN_WORD_LISTS[number]["id"];
export const KNOWN_WORD_LIST_IDS = KNOWN_WORD_LISTS.map((list) => list.id);
