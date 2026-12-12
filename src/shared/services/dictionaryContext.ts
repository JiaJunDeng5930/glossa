import type { DictionarySense } from "./dictionarySenses";

// Common ambiguities with short or non-contiguous clues that cannot be
// extracted by aligning multi-character Chinese translations. Each key
// must still be a sense of the selected headword in the packaged dictionary.
const clues: Readonly<Record<string, Record<string, RegExp>>> = {
  bank: { 岸: /^(?:rivers?|riverbank|streams?|lakes?|canal|creek|pond|brook|muddy|grassy)$/,
    银行: /^(?:loans?|account|lender|money|cards?|cash|deposit|financial|central|credit|mortgage|withdraw)$/ },
  bark: { 树皮: /^(?:tree|oak|pine|branch|trunk|birch|peel)$/, 吠声: /^(?:heard|puppy|dogs?|hounds?)$/ },
  bat: { 球棒: /^(?:swing|swung|baseball|cricket|ball|batter)$/ },
  beam: { 横梁: /^(?:steel|wooden|wood|timber|concrete|roof|ceiling|floor|supporting|support|structural|oak)$/,
    光线: /^(?:sun|light|sunlight|laser|flashlight|torch|lighthouse|beacon|headlights?|shone|shines?|shining|catch(?:es|ing)?|reflect(?:s|ed|ing)?|rays?|bright|glow(?:s|ing)?)$/ },
  beyond: { 在那一边: /^(?:hills?|river|mountains?|road|house|trees?|walls?|horizon|forest|bridge|harbou?r|valley|gates?|village|fence|town|lake)$/ },
  branch: { 支店: /^(?:bank|company|local|store)$/, 支流: /^(?:river|stream|lake)$/ },
  bulb: { 电灯泡: /^(?:light|lamp|led|watts?|electric|bright|filament)$/ },
  capital: { 首都: /^(?:country|city|nation|national|province)$/, 资本: /^(?:venture|investment|funds?|raise|investors?)$/ },
  cell: { 细胞: /^(?:blood|stem|cancer|brain|immune|nerve|tissue|human|body|genes?|organism)$/, 电池: /^(?:solar|battery|fuel|lithium)$/ },
  charge: { 使充电: /^(?:phone|laptop|battery|device|batteries)$/, 费用: /^(?:fee|additional|extra|service|delivery|monthly|annual|small|free)$/ },
  coach: { 教练: /^(?:football|soccer|sports?|team|basketball|player|athlete|head|training|tennis)$/ },
  crane: { 起重机: /^(?:lift(?:ed|s|ing)?|hoist(?:ed|s|ing)?|construction|load|cargo|containers?|steel|concrete|tower|mobile|operator|truck)$/,
    鹤: /^(?:birds?|wings?|flies|fly|flying|flew|flock|marsh|feathers?|nest(?:ing)?|wetlands?)$/ },
  cross: { 越过: /^(?:road|river|street|border|ocean|mountains?|bridge|lake|path|beam|field|valley|line|channel|sea)$/ },
  draft: { 草稿: /^(?:first|rough|final|early|initial|edit|article|email|manuscript|wrote|review)$/, 草案: /^(?:bill|law|constitution|proposal|legislation)$/ },
  fan: { 爱好者: /^(?:sports?|football|music|movie|soccer|baseball|basketball|club|loyal)$/ },
  file: { 文件: /^(?:open|delete|copy|save|upload|download|text|folder|pdf|zip|path|image|input|output|log|config)$/ },
  glide: { 滑翔: /^(?:birds?|wings?|sky|eagle|air|hawk|plane|seagull)$/, 滑过: /^(?:boats?|sailboats?|swans?|ships?|water|ice|skates?|lake|surface)$/ },
  guide: { 指南: /^(?:reference|manual|travel|quick|tutorial|user|read|beginner|step|book)$/ },
  glass: { 玻璃杯: /^(?:drank|drink|wine|milk|water|juice|beer|pour|poured|empty|filled)$/ },
  light: { 灯: /^(?:bulbs?|switch|traffic|turned|flash)$/, 轻的: /^(?:suitcase|luggage|weight|bag|feather|meal|snack)$/ },
  land: { 登陆: /^(?:ship|island|vessel|shore|sailors)$/ },
  match: { 火柴: /^(?:strike|struck|flame|candle|lit|matchbox|lighted|burning)$/ },
  mouse: { 鼠标: /^(?:clicks?|clicked|pointer|keyboard|cursor|computer|screen|button|wireless|usb|pad|drag|scroll)$/ },
  patient: { 有耐性的: /^(?:please|stay|remain|very|extremely|quite|more|less|always|trying|be)$/ },
  plane: { 飞机: /^(?:airport|flies|fly|flew|flight|boarding|pilot|passengers?|landed|airline|tickets?|runway|aboard)$/ },
  plant: { 工厂: /^(?:manufacturing|engine|production|automobile|industrial|processing|factory|nuclear|power|coal|workers)$/ },
  port: { "[计] 端口": /^(?:tcp|udp|localhost|listen|server|usb|hdmi|serial|socket|ethernet|network)$/ },
  record: { 唱片: /^(?:vinyl|album|music|label)$/, 最高纪录: /^(?:world|broke|olympic|breaking)$/ },
  ring: { 戒指: /^(?:wedding|diamond|engagement|finger|jewelry)$/, 铃声: /^(?:phone|telephone|doorbell)$/ },
  rock: { 摇滚乐: /^(?:music|band|punk|concert|singer|guitar|genre)$/ },
  seal: { 海豹: /^(?:swims?|swam|swimming|ocean|sea|pups?|shore|zoo|arctic|diving|beach|flippers?)$/ },
  spring: { 弹簧: /^(?:coil|metal|steel|compression|mattress|loaded|wire)$/, 泉: /^(?:mineral|water|hot|natural|freshwater|drinking|thermal)$/ },
  star: { 星: /^(?:sky|galaxy|sun|moon|night|shone|twinkle|brightest|constellation)$/, 明星: /^(?:film|movie|pop|rock|football|soccer|famous)$/ },
  stock: { 股票: /^(?:market|trade|shares?|investors?|exchange|prices?|investment)$/, 库存: /^(?:out|inventory|low|limited|available|store|supply)$/ },
  table: { 表格: /^(?:rows?|columns?|html|database|data|cells?|sql|below|schema|spreadsheet)$/ },
  volume: { 音量: /^(?:sound|music|speaker|audio|up|down|loud|mute|headphones)$/ },
  watch: { 手表: /^(?:wrist|gold|pocket|wore|wearing|checked|wear|digital)$/ },
  wave: { 挥手示意: /^(?:children|child|girl|boy|people|man|woman|crowd|she|he|they|friends?|goodbye|hello|hands?|smil(?:es?|ing|ed)|farewell)$/,
    飘动: /^(?:flags?|wind|breeze|grass)$/, 波浪: /^(?:sea|ocean|shore|beach|tide|water|surf)$/ }
};

function templates(before: string, after: string): string[][] {
  const left = before.match(/(?:[a-z]+\s+){1,3}$/)?.[0].trim().split(/\s+/) ?? [];
  const right = after.match(/^(?:\s+[a-z]+){1,3}/)?.[0].trim().split(/\s+/) ?? [];
  const groups: string[][] = [];
  for (let width = 3; width > 0; width--) {
    const group: string[] = [];
    for (let i = Math.min(width, left.length); i >= Math.max(0, width - right.length); i--) {
      group.push([...left.slice(left.length - i), "*", ...right.slice(0, width - i)].join(" "));
    }
    if (group.length) groups.push(group);
  }
  return groups;
}

function nearby(text: string, backwards: boolean, word: string): string[] {
  const parts = text.split(/[;:!?.\n]|\b(?:but|and|or|while|whereas)\b/);
  const words: string[] = parts.at(backwards ? -1 : 0)?.match(/[a-z]+/g) ?? [];
  if (backwards) words.reverse();
  const repeated = words.indexOf(word);
  return words.slice(0, repeated < 0 ? 4 : Math.min(repeated, 4));
}

// The reader only admits a second occurrence when it has two different,
// concrete cues. The worker also looks up inflections and verifies that a
// cue actually names an available definition before ranking it.
export function readingClue(word: string, sentence: string, start: number, end: number): string | undefined {
  if (word === "saw") {
    const before = sentence.slice(Math.max(0, start - 24), start);
    if (/\b(?:a|the|my|our|his|her|this|that|hand|chain|power)\s+$/i.test(before)) return "锯子";
    if (/\b(?:to|can|should|could|will|must|would)\s+$/i.test(before) || !before.trim()) return;
    if (/\b(?:i|we|you|she|he|they|who)\s+$/i.test(before) || /^\s+(?:a|an|the|my|our|his|her)\b/i.test(sentence.slice(end, end + 24))) return "看见";
    return;
  }
  if (!Object.hasOwn(clues, word)) return;
  const left = nearby(sentence.slice(Math.max(0, start - 80), start).toLowerCase(), true, word);
  const right = nearby(sentence.slice(end, end + 80).toLowerCase(), false, word);
  const rules = Object.entries(clues[word]!);
  for (let i = 0; i < Math.max(left.length, right.length); i++) {
    let match: string | undefined;
    for (const [text, rule] of rules) {
      if (!rule.test(left[i] ?? "") && !rule.test(right[i] ?? "")) continue;
      if (match) return;
      match = text;
    }
    if (match) return match;
  }
}

export function contextDefinition(
  senses: readonly DictionarySense[],
  sentence: string,
  token: { startOffset: number; endOffset: number; surface: string },
  preferredPart?: string
): string | undefined {
  const { startOffset: start, endOffset: end } = token;
  const specific = senses.filter(sense => sense.phrases?.length);
  if (specific.length) {
    const before = sentence.slice(Math.max(0, start - 80), start).toLowerCase();
    const after = sentence.slice(end, end + 80).toLowerCase();
    for (const group of templates(before, after)) {
      let match: string | undefined;
      for (const { definition, phrases } of specific) {
        if (!group.some(phrase => phrases!.includes(phrase))) continue;
        if (match && match !== definition) return;
        match = definition;
      }
      if (match) return match;
    }
  }
  let previous: string | undefined;
  for (const { headword } of senses) {
    if (!headword || previous === headword) continue;
    previous = headword;
    const clue = readingClue(headword, sentence, start, end);
    if (clue && senses.some(s => s.definition === clue
      && !(preferredPart === "verb" && s.partOfSpeech === "n." && headword !== "glide")
      && !(preferredPart === "noun" && s.partOfSpeech?.startsWith("v")))) return clue;
  }
}
