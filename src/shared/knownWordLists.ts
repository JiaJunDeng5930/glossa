export const KNOWN_WORD_LISTS = [
  {
    id: "junior-high",
    label: "初中课标词汇",
    file: "assets/known-wordlists/reading-junior-high.txt"
  },
  {
    id: "senior-high",
    label: "高中课标词汇",
    file: "assets/known-wordlists/reading-senior-high.txt"
  },
  {
    id: "cet4",
    label: "四级 4882 词",
    file: "assets/known-wordlists/reading-cet4.txt"
  },
  {
    id: "cet6",
    label: "六级 5953 词",
    file: "assets/known-wordlists/reading-cet6.txt"
  },
  {
    id: "toefl",
    label: "托福 6586 词",
    file: "assets/known-wordlists/reading-toefl.txt"
  },
  {
    id: "gre",
    label: "GRE 10326 词",
    file: "assets/known-wordlists/reading-gre.txt"
  },
  {
    id: "coca-20000",
    label: "COCA 20000 高频词",
    file: "assets/known-wordlists/reading-coca-20000.txt"
  }
] as const;

export type KnownWordListId = typeof KNOWN_WORD_LISTS[number]["id"];
export const KNOWN_WORD_LIST_IDS = KNOWN_WORD_LISTS.map((list) => list.id);
