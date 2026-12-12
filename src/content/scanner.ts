import type { ViewportText } from "./viewport";
import { normalizeLemma } from "../core/state";
import type { SentenceCandidate, TokenCandidate } from "../shared/types";
import { createAsyncSentenceContextResolver, type SentenceContext } from "./context";
import { fingerprint, occurrencesFor } from "./occurrence";
import { WORD_PATTERN, maskAddresses, isReadableElement, yieldToPage, composedParent, type ReadingPolicy } from "./readability";

export interface ScannedToken extends TokenCandidate {
  readingPolicy?: ReadingPolicy;
  textNode: Text;
  nodeStartOffset: number;
  nodeEndOffset: number;
  sentenceText: string;
  sourceFingerprint: string;
  scanVersion: number;
}

export interface ScannedSentence extends SentenceCandidate {
  tokens: ScannedToken[];
}

export interface ScanChunk {
  chunkIndex: number;
  sentences: ScannedSentence[];
  tokens: ScannedToken[];
}

export interface ScanStats {
  scannedTextNodes: number;
  rejectedBySubtree: number;
  rejectedByVisibility: number;
  rejectedByText: number;
  rejectedByKnownWord: number;
  rejectedByShape: number;
  rejectedByFrequency: number;
  candidateWords: number;
}

export interface ScanOptions {
  scanVersion?: number;
  maxOccurrencesPerLemma?: number;
  forceRefreshKeys?: ReadonlySet<string>;
  minWordLength?: number;
  minContextChars?: number;
  includeShortPassages?: boolean;
  requireRenderableRange?: boolean;
  requireViewportRange?: boolean;
}

export interface ScanChunkOptions extends ScanOptions {
  maxTokensPerChunk?: number;
  maxChunkDelayMs?: number;
  shouldContinue?: () => boolean;
  onShadowRoot?: (root: ShadowRoot) => void;
  viewport?: ViewportText | undefined;
  learningUntil?: ReadonlyMap<string, number>;
  hiddenSentences?: ReadonlyMap<string, string>;
}

export async function scanDocumentTextInChunks(
  doc: Document,
  knownWords: ReadonlySet<string>,
  options: ScanChunkOptions,
  onChunk: (chunk: ScanChunk) => Promise<boolean | void> | boolean | void
): Promise<ScanStats> {
  const stats = createScanStats();
  const registry = occurrencesFor(doc);
  // A rescan only visits unwrapped text. Count glosses already in view as
  // well, so each small scroll cannot reveal the next copy of the same word.
  const rendered = new Map<string, HTMLElement[]>();
  const textNodes = options.viewport?.nodes(stats, options.onShadowRoot, wrapper => {
    const token = registry.findFromNode(wrapper);
    if (!token || wrapper.dataset.glossaStatus === "none") return;
    const roots = rendered.get(token.lemma) ?? [];
    roots.push(wrapper);
    rendered.set(token.lemma, roots);
  }) ?? (doc.body ? discoverTextNodes(doc.body, stats, options.onShadowRoot) : []);
  const clipping = new WeakMap<Element, ClipBox>();
  const probe = options.requireRenderableRange ? doc.createRange() : undefined;
  const shouldContinue = options.shouldContinue ?? (() => true);
  let sliceStarted = nowMs();
  const lemmaCounts = new Map<string, number>();
  const resolveSentenceContext = createAsyncSentenceContextResolver(shouldContinue);
  const sentenceIds = new WeakMap<Node, Map<number, string>>();
  let sentenceIndex = 0;
  let chunkIndex = 0;
  let chunkStartedAt = nowMs();
  let chunkSentences: ScannedSentence[] = [];
  let chunkTokens: ScannedToken[] = [];
  const scanVersion = options.scanVersion ?? 0;
  // Automatic glossing stays sparse by design: short shapes, acronyms, and repeated lemmas reduce page noise.
  const maxOccurrencesPerLemma = options.maxOccurrencesPerLemma ?? 1;
  const scanTime = Date.now();
  const minWordLength = options.minWordLength ?? 3;
  const minContextChars = options.minContextChars ?? 12;
  const maxTokensPerChunk = options.maxTokensPerChunk ?? 64;
  const maxChunkDelayMs = options.maxChunkDelayMs ?? 16;
  // @behavior glossa.page_translation.generation_refresh.snapshot One scan keeps an immutable refresh-key snapshot across every streamed chunk.
  const forceRefreshKeys = options.forceRefreshKeys?.size ? new Set(options.forceRefreshKeys) : undefined;

  const flushChunk = async (): Promise<boolean> => {
    if (!shouldContinue()) return false;
    if (chunkTokens.length === 0) {
      chunkStartedAt = nowMs();
      return true;
    }
    const chunk: ScanChunk = {
      chunkIndex,
      sentences: chunkSentences,
      tokens: chunkTokens
    };
    chunkIndex += 1;
    chunkSentences = [];
    chunkTokens = [];
    chunkStartedAt = nowMs();
    const keepGoing = await onChunk(chunk);
    return keepGoing !== false;
  };

  const sentenceIdFor = (context: SentenceContext): string => {
    let ids = sentenceIds.get(context.boundary);
    if (!ids) {
      ids = new Map();
      sentenceIds.set(context.boundary, ids);
    }
    let id = ids.get(context.sentenceStart);
    if (!id) {
      id = `s${sentenceIndex++}`;
      ids.set(context.sentenceStart, id);
    }
    return id;
  };

  const appendToken = (token: ScannedToken): void => {
    const sentence = chunkSentences.find((item) => item.id === token.sentenceId);
    if (sentence) {
      sentence.tokens.push(token);
      return;
    }
    chunkSentences.push({ id: token.sentenceId, text: token.sentenceText, tokens: [token] });
  };

  for (const textNode of textNodes) {
    if (!shouldContinue()) return stats;
    if (chunkTokens.length > 0 && nowMs() - chunkStartedAt >= maxChunkDelayMs && !await flushChunk()) return stats;
    if (nowMs() - sliceStarted >= 8) { await yieldToPage(); sliceStarted = nowMs(); }
    if (!textNode) continue;
    stats.scannedTextNodes += 1;
    const text = textNode.data;
    for (const wordMatch of maskAddresses(text).matchAll(WORD_PATTERN)) {
      if (!shouldContinue()) return stats;
      if (nowMs() - sliceStarted >= 8) { await yieldToPage(); sliceStarted = nowMs(); }
      const surface = wordMatch[0];
      const lemma = normalizeLemma(surface);
      const learning = (options.learningUntil?.get(lemma) ?? 0) > scanTime;
      if (!isEligibleSurface(surface, learning ? 1 : minWordLength)) {
        stats.rejectedByShape += 1;
        continue;
      }
      if (!learning && knownWords.has(lemma)) {
        stats.rejectedByKnownWord += 1;
        continue;
      }
      const nodeStartOffset = wordMatch.index ?? 0;
      const nodeEndOffset = nodeStartOffset + surface.length;
      let count = lemmaCounts.get(lemma);
      if (count === undefined) {
        count = 0;
        for (const wrapper of rendered.get(lemma) ?? []) {
          const clip = options.requireViewportRange ? clipFor(wrapper, clipping) : undefined;
          if (inView(wrapper.getBoundingClientRect(), clip) && ++count >= maxOccurrencesPerLemma) break;
        }
        lemmaCounts.set(lemma, count);
      }
      if (count >= maxOccurrencesPerLemma && !forceRefreshKeys) {
        stats.rejectedByFrequency++;
        continue;
      }
      if (probe) {
        const location = textNode.isConnected && nodeEndOffset <= textNode.length
          ? { node: textNode, start: nodeStartOffset, end: nodeEndOffset }
          : registry.locate({ textNode, nodeStartOffset, nodeEndOffset, surface });
        if (!location || !hasRenderableRange(probe, location, options.requireViewportRange ? clipping : undefined)) {
          stats.rejectedByVisibility++;
          continue;
        }
      }
      const context = await resolveSentenceContext(textNode, nodeStartOffset, nodeEndOffset);
      // A dictionary can define a single table cell or caption without
      // sending sparse context to a model or decorating stray menu items.
      if (!context || (context.text.length < minContextChars && !learning
        && !(options.includeShortPassages && context.boundary instanceof Element
          && context.boundary.matches("p,li,blockquote,dd,dt,figcaption,caption,td,th,h1,h2,h3,h4,h5,h6,article")))) {
        stats.rejectedByText += 1;
        continue;
      }
      const forceRefresh = forceRefreshKeys?.has(glossRefreshKey({
        sentenceText: context.text,
        lemma,
        startOffset: context.startOffset,
        endOffset: context.endOffset
      })) === true;
      if (count >= maxOccurrencesPerLemma && !forceRefresh) {
        stats.rejectedByFrequency += 1;
        continue;
      }
      const id = registry.identify(textNode, nodeStartOffset, nodeEndOffset, surface);
      if (!forceRefresh && options.hiddenSentences?.get(id) === context.text) {
        lemmaCounts.set(lemma, count + 1);
        stats.rejectedByKnownWord++;
        continue;
      }
      const sentenceId = sentenceIdFor(context);
      const sourceFingerprint = createSourceFingerprint(text, nodeStartOffset, nodeEndOffset);
      const token: ScannedToken = {
        id,
        sentenceId,
        surface,
        lemma,
        startOffset: context.startOffset,
        endOffset: context.endOffset,
        textNode,
        nodeStartOffset,
        nodeEndOffset,
        sentenceText: context.text,
        sourceFingerprint,
        scanVersion,
        ...(forceRefresh ? { forceRefresh: true } : {})
      };
      registry.register(token, probe !== undefined);
      appendToken(token);
      chunkTokens.push(token);
      lemmaCounts.set(lemma, count + 1);
      stats.candidateWords += 1;

      if (
        chunkTokens.length >= maxTokensPerChunk
        || nowMs() - chunkStartedAt >= maxChunkDelayMs
      ) {
        const keepGoing = await flushChunk();
        if (!keepGoing) {
          return stats;
        }
      }
    }

    if (
      chunkTokens.length >= maxTokensPerChunk
      || (chunkTokens.length > 0 && nowMs() - chunkStartedAt >= maxChunkDelayMs)
    ) {
      const keepGoing = await flushChunk();
      if (!keepGoing) {
        return stats;
      }
    }
  }

  await flushChunk();
  return stats;
}

export function glossRefreshKey(input: { sentenceText: string; lemma: string; startOffset: number; endOffset: number }): string {
  return JSON.stringify([input.sentenceText, input.lemma, input.startOffset, input.endOffset]);
}

function* discoverTextNodes(root: HTMLElement, stats: ScanStats, onShadowRoot?: (root: ShadowRoot) => void): Generator<Text | undefined> {
  const stack: Node[] = [root];
  while (stack.length) {
    const node = stack.pop()!;
    if (node !== root && node.nextSibling) stack.push(node.nextSibling);
    if (node instanceof Element && !isReadableElement(node)) { stats.rejectedBySubtree++; yield undefined; continue; }
    if (node instanceof Text) { if (hasMeaningfulText(node.data)) yield node; else { stats.rejectedByText++; yield undefined; } continue; }
    if (node.firstChild) stack.push(node.firstChild);
    if (node instanceof Element && node.shadowRoot) { occurrencesFor(node.ownerDocument).observe(node.shadowRoot); onShadowRoot?.(node.shadowRoot); if (node.shadowRoot.firstChild) stack.push(node.shadowRoot.firstChild); }
    yield undefined;
  }
}

function nowMs(): number {
  return globalThis.performance?.now?.() ?? Date.now();
}

function createScanStats(): ScanStats {
  return {
    scannedTextNodes: 0,
    rejectedBySubtree: 0,
    rejectedByVisibility: 0,
    rejectedByText: 0,
    rejectedByKnownWord: 0,
    rejectedByShape: 0,
    rejectedByFrequency: 0,
    candidateWords: 0
  };
}

function isEligibleSurface(surface: string, minWordLength: number): boolean {
  if (surface.length < minWordLength) {
    return false;
  }
  if (/^[A-Z]{2,}$/.test(surface)) {
    return false;
  }
  if (/[-']{2,}/.test(surface)) {
    return false;
  }
  if (/^[a-fA-F0-9]{6,}$/.test(surface)) {
    return false;
  }
  return true;
}

function hasMeaningfulText(text: string | null): boolean {
  return typeof text === "string" && /[A-Za-z]/.test(text);
}

interface ClipBox { left: number; right: number; top: number; bottom: number }

function hasRenderableRange(
  probe: Range,
  { node, start, end }: { node: Text; start: number; end: number },
  clipping?: WeakMap<Element, ClipBox>
): boolean {
  if (end > node.length) return false;
  probe.setStart(node, start);
  probe.setEnd(node, end);
  const clip = clipping && clipFor(node, clipping);
  const rects = probe.getClientRects();
  for (let i = 0; i < rects.length; i++) {
    if (inView(rects[i]!, clip)) return true;
  }
  return false;
}

function inView(rect: DOMRect, clip?: ClipBox): boolean {
  return rect.width > 0 && rect.height > 0 && (!clip ||
    (Math.min(clip.right, rect.right) > Math.max(clip.left, rect.left)
      && Math.min(clip.bottom, rect.bottom) > Math.max(clip.top, rect.top)));
}

function clipFor(node: Text | Element, cache: WeakMap<Element, ClipBox>): ClipBox {
  const doc = node.ownerDocument;
  const view = doc.defaultView;
  const ancestors: Element[] = [];
  let clip: ClipBox = { top: 0, left: 0, right: view?.innerWidth ?? doc.documentElement.clientWidth, bottom: view?.innerHeight ?? doc.documentElement.clientHeight };
  for (let element = composedParent(node); element; element = composedParent(element)) {
    const cached = cache.get(element);
    if (cached) { clip = cached; break; }
    ancestors.push(element);
  }
  for (const element of ancestors.reverse()) {
    const style = view?.getComputedStyle(element);
    const x = style && clipsOverflow(style.overflowX || style.overflow);
    const y = style && clipsOverflow(style.overflowY || style.overflow);
    if (x || y) {
      const rect = element.getBoundingClientRect();
      clip = {
        left: x ? Math.max(clip.left, rect.left) : clip.left,
        right: x ? Math.min(clip.right, rect.right) : clip.right,
        top: y ? Math.max(clip.top, rect.top) : clip.top,
        bottom: y ? Math.min(clip.bottom, rect.bottom) : clip.bottom
      };
    }
    cache.set(element, clip);
  }
  return clip;
}

function clipsOverflow(value: string): boolean {
  return value === "auto" || value === "scroll" || value === "hidden" || value === "clip";
}

export const createSourceFingerprint = fingerprint;

export function toSerializableSentence(sentence: ScannedSentence): SentenceCandidate {
  return {
    id: sentence.id,
    text: sentence.text,
    tokens: sentence.tokens.map(({ id, sentenceId, surface, lemma, startOffset, endOffset, forceRefresh }) => ({
      id,
      sentenceId,
      surface,
      lemma,
      startOffset,
      endOffset,
      ...(forceRefresh ? { forceRefresh: true } : {})
    }))
  };
}
