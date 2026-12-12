import { maskAddresses } from "./readability";

interface Span { start: number; end: number }
export interface Passage {
  sentenceStart: number;
  text: string;
  startOffset: number;
  endOffset: number;
}

let english: Intl.Segmenter | undefined;
const TITLE = /(?:^|[\s(“"])(?:Mr|Mrs|Ms|Dr|Prof|Rev|St|Capt|Gen|Lt|Sen|Gov|Col|Sgt|Rep|Jr|Sr|Fig|e\.g|i\.e|[A-Z])\.$/u;
const MARKER = "\uFFFC";
const BLOCK_SIZE = 1024;
const MARGIN = 448;

function continued(part: Intl.SegmentData): boolean {
  const trimmed = part.segment.trimEnd();
  return !/[\r\n]/.test(part.segment.slice(trimmed.length)) && TITLE.test(trimmed);
}

// One index per reading block. Ask the browser for the sentence containing
// a visible word, avoiding an up-front index of every sentence in an ebook.
export function passages(raw: string) {
  const text = maskAddresses(raw, MARKER);
  const segments = (english ??= new Intl.Segmenter("en", { granularity: "sentence" })).segment(text);
  let current: Span | undefined;

  function sentenceAt(offset: number): Span | undefined {
    if (current && offset >= current.start && offset < current.end) return current;
    const hit = segments.containing(offset);
    if (!hit) return;
    let start = hit.index;
    let last = hit;
    // English titles and adjacent initials often precede a capitalized name.
    while (start > 0 && offset - start < MARGIN) {
      const previous = segments.containing(start - 1);
      if (!previous || !continued(previous)) break;
      start = previous.index;
    }
    while (continued(last) && last.index - offset < MARGIN) {
      const next = segments.containing(last.index + last.segment.length);
      if (!next) break;
      last = next;
    }
    const end = last.index + last.segment.trimEnd().length;
    const leading = text.slice(start, end).match(/^\s*/u)![0].length;
    current = { start: start + leading, end };
    return current;
  }

  return (from: number, to: number): Passage | undefined => {
    if (from < 0 || from >= to || to > text.length || text.slice(from, to).includes(MARKER)) return;
    // Search highlighting can split a word at a markup boundary. Never
    // translate either fragment as a different, unrelated dictionary entry.
    if (/[\p{Script=Latin}\p{M}\d_]$/u.test(text.slice(Math.max(0, from - 2), from))
      || /^[\p{Script=Latin}\p{M}\d_]/u.test(text.slice(to, to + 2))) return;
    const sentence = sentenceAt(from);
    if (!sentence || from < sentence.start || to > sentence.end) return;
    let { start, end } = sentence;
    // Unpunctuated transcripts can be many thousands of words. Neighboring
    // targets share a bounded excerpt, including context on both sides.
    if (end - start > 2048) {
      const block = start + Math.floor((from - start) / BLOCK_SIZE) * BLOCK_SIZE;
      start = Math.max(start, block - MARGIN);
      end = Math.min(end, block + BLOCK_SIZE + MARGIN);
      if (start !== sentence.start) {
        const gap = text.slice(start, start + 80).search(/\s/u);
        if (gap >= 0) start += gap + 1;
        else if (/[\uDC00-\uDFFF]/.test(text[start]!)) start++;
      }
      if (end !== sentence.end) {
        const gap = text.slice(end - 80, end).match(/\s\S*$/u);
        if (gap) end -= gap[0].length;
        else if (/[\uD800-\uDBFF]/.test(text[end - 1]!)) end--;
      }
      if (to > end) return;
    }

    const prefix = start > sentence.start ? "… " : "";
    const suffix = end < sentence.end ? " …" : "";
    const excerpt = text.slice(start, end);
    const before = from - start;
    const compact = (value: string) => value.replace(/\uFFFC+/g, "…");
    const startOffset = prefix.length + (excerpt.includes(MARKER) ? compact(excerpt.slice(0, before)).length : before);
    return {
      sentenceStart: start,
      text: prefix + compact(excerpt) + suffix,
      startOffset,
      endOffset: startOffset + to - from
    };
  };
}
