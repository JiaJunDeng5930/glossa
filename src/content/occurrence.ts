import type { ScannedToken } from './scanner';
import { createSentenceContextResolver } from './context';
import { isReadableText, type ReadingPolicy } from './readability';

interface Segment { node: Text; start: number; end: number }
// Splits keep the segments ordered. A chapter can accumulate hundreds of
// them as the reader scrolls, even though a new word only needs one.
function segmentIndex(segments: readonly { start: number; end: number }[], start: number, end: number): number {
  let left = 0, right = segments.length;
  while (left < right) {
    const mid = (left + right) >>> 1;
    if (segments[mid]!.end < end) left = mid + 1;
    else right = mid;
  }
  return left < segments.length && segments[left]!.start <= start ? left : -1;
}

interface Source {
  original: Text;
  segments: Segment[];
  occurrences: Map<string, string>;
  wrappers: number;
  initial?: string;
  snapshot?: { revision: number; text: string };
  guard?: Text;
}
interface Slice { source: Source; start: number; end: number }
export interface SourceHandles { wrapper: HTMLElement; box: HTMLElement; surface: HTMLElement }
const registries = new WeakMap<Document, OccurrenceRegistry>();

/** One registry owns occurrence identity and every source segment created by wrapping. */
export function occurrencesFor(doc: Document): OccurrenceRegistry {
  let registry = registries.get(doc);
  if (!registry) { registry = new OccurrenceRegistry(doc); registries.set(doc, registry); }
  return registry;
}

export class OccurrenceRegistry {
  private sequence = 0;
  private slices = new WeakMap<Text, Slice>();
  private tokens = new Map<string, ScannedToken>();
  private handles = new Map<string, SourceHandles & { source: Source }>();
  private wrappers = new WeakMap<Node, string>();
  private expectedMutations: MutationRecord[] = [];
  private mutationObserver: MutationObserver;
  private roots = new WeakSet<Node>();
  private sourceRevision = 0;
  private selected: { anchor: Node | null; focus: Node | null } | null | undefined;
  private geometryRevisions = new WeakMap<ScannedToken, number>();
  private verifiedRevisions = new WeakMap<ScannedToken, number>();
  private contextResolvers = new Map<ReadingPolicy, ReturnType<typeof createSentenceContextResolver>>();
  constructor(private doc: Document) {
    this.mutationObserver = new MutationObserver((records) => this.invalidateContexts(records));
    this.observe(doc);
  }
  private readonly selectionChanged = () => { this.selected = undefined; };
  observe(root: Node): void {
    if (this.roots.has(root)) return;
    this.roots.add(root);
    if (root === this.doc) this.doc.addEventListener("selectionchange", this.selectionChanged);
    this.mutationObserver.observe(root, { subtree: true, childList: true, characterData: true });
  }
  disconnect(): void {
    this.invalidateContexts(this.mutationObserver.takeRecords());
    this.mutationObserver.disconnect();
    this.doc.removeEventListener("selectionchange", this.selectionChanged);
    this.roots = new WeakSet();
    this.selected = undefined;
    this.expectedMutations.length = 0;
    this.invalidate();
  }
  mutate<T>(operation: () => T): T {
    this.invalidateContexts(this.mutationObserver.takeRecords());
    try { return operation(); }
    finally {
      const records = this.mutationObserver.takeRecords();
      if (records.length) {
        this.expectedMutations.push(...records);
        // A disabled page or a disconnected shadow observer may never consume these records.
        queueMicrotask(() => { this.expectedMutations.length = 0; });
      }
      // Context text is unchanged by our wrappers, but their Text handles have changed.
      if (records.length) this.contextResolvers.clear();
    }
  }
  ownsMutation(record: MutationRecord): boolean {
    const index = this.expectedMutations.findIndex((expected) => expected.target === record.target
      && expected.type === record.type && expected.attributeName === record.attributeName
      && sameNodes(expected.addedNodes, record.addedNodes) && sameNodes(expected.removedNodes, record.removedNodes));
    if (index < 0) return false;
    this.expectedMutations.splice(index, 1);
    return true;
  }
  slice(node: Text, start: number, end: number): Slice {
    let slice = this.slices.get(node);
    if (!slice) {
      const source: Source = { original: node, wrappers: 0, segments: [{ node, start: 0, end: node.length }], occurrences: new Map() };
      slice = { source, start: 0, end: node.length };
      this.slices.set(node, slice);
    }
    this.synchronizeSource(slice.source);
    return { source: slice.source, start: slice.start + start, end: slice.start + end };
  }
  private synchronizeSource(source: Source): void {
    if (source.snapshot?.revision === this.sourceRevision) return;
    if (!source.segments.some(segment => segment.end - segment.start !== (segment.node.isConnected ? segment.node.length : 0))) return;
    const prior = source.segments.map(segment => ({ start: segment.start, end: segment.end }));
    let offset = 0;
    for (const segment of source.segments) {
      segment.start = offset;
      segment.end = offset + (segment.node.isConnected ? segment.node.length : 0);
      const slice = this.slices.get(segment.node);
      if (slice) { slice.start = segment.start; slice.end = segment.end; }
      offset = segment.end;
    }
    // A preceding segment can grow without replacing a wrapped occurrence's source node.
    // Carry its identity along with that node rather than treating the shifted coordinate as a new occurrence.
    const relocated = new Map<string, string>();
    for (const [key, id] of source.occurrences) {
      const [start, end, surface] = JSON.parse(key) as [number, number, string];
      const index = segmentIndex(prior, start, end);
      if (index < 0) continue;
      const shift = source.segments[index]!.start - prior[index]!.start;
      relocated.set(JSON.stringify([start + shift, end + shift, surface]), id);
    }
    source.occurrences = relocated;
  }
  private invalidateContexts(records: MutationRecord[]): void {
    if (!records.length) return;
    this.invalidate();
    if (!this.handles.size) return;
    for (const record of records) {
      if (record.type === "characterData" && record.target.nodeType === 3) {
        this.reconcileOriginal(record.target as Text);
      } else if (record.type === "childList") {
        for (const removed of record.removedNodes) {
          if (removed.nodeType === 3 && !removed.parentNode) this.reconcileOriginal(removed as Text, record);
        }
      }
    }
  }

  // The original Text remains an empty child of its parent. A framework
  // writing to that handle owns the whole run. Editing a visible segment
  // owns just that segment. Never discard content inserted by the page.
  private reconcileOriginal(node: Text, removal?: MutationRecord): void {
    const source = this.slices.get(node)?.source;
    if (!source?.wrappers || node !== source.original || source.initial === undefined) return;
    const guard = source.guard;
    // Node.normalize() removes both empty nodes. Removing just the original
    // is a host deletion, and should remove its generated text as well.
    if (!guard?.parentNode || guard.data || guard !== (removal ? removal.previousSibling : node.previousSibling)) return;
    let sibling = guard.previousSibling;
    const run: ChildNode[] = [guard];
    for (let index = source.segments.length - 1; index >= 0; index--) {
      const segment = source.segments[index]!;
      const part = segment.node;
      if (part.data !== source.initial.slice(segment.start, segment.end)) return;
      const token = this.findFromNode(part);
      const handles = token && this.handles.get(token.id);
      if (handles && (handles.surface.childNodes.length !== 1 || handles.surface.firstChild !== part)) return;
      const owned = handles?.wrapper ?? part;
      if (owned !== sibling) return;
      run.push(owned);
      sibling = owned.previousSibling;
    }
    this.mutate(() => { for (const part of run) part.remove(); });
    this.slices.delete(node);
    source.occurrences.clear();
    source.segments = [];
  }

  // A Selection follows DOM nodes, so splitting one at a selected character
  // can collapse an endpoint. Map just the affected endpoints through the
  // source offsets; leave the rest to the browser (including other ranges).
  private preserveSelection(source: Source): (() => void) | undefined {
    // Reading Selection after each DOM write forces layout in Chromium.
    // Cache the endpoints until the user or this registry changes them.
    if (this.selected === null) return;
    const selection = this.doc.getSelection();
    if (!selection) return;
    if (!this.selected) {
      this.selected = selection.isCollapsed ? null : { anchor: selection.anchorNode, focus: selection.focusNode };
    }
    const selected = this.selected;
    if (!selected || !source.segments.some(part => part.node === selected.anchor || part.node === selected.focus)) return;
    const sourceOffset = (node: Node | null, offset: number) => {
      const segment = source.segments.find(part => part.node === node);
      return segment && segment.start + offset;
    };
    const anchor = sourceOffset(selection.anchorNode, selection.anchorOffset);
    const focus = sourceOffset(selection.focusNode, selection.focusOffset);
    if (anchor === undefined && focus === undefined) return;
    return () => {
      const point = (position: number | undefined, current: Node | null, offset: number) => {
        if (position === undefined) return current && { node: current, offset };
        const segment = source.segments.find(part => part.start <= position && part.end >= position && part.node.isConnected);
        if (segment && position - segment.start <= segment.node.length) {
          return { node: segment.node, offset: position - segment.start };
        }
      };
      const a = point(anchor, selection.anchorNode, selection.anchorOffset);
      const f = point(focus, selection.focusNode, selection.focusOffset);
      if (a && f && a.node.getRootNode() === f.node.getRootNode()) {
        selection.setBaseAndExtent(a.node, a.offset, f.node, f.offset);
        this.selected = { anchor: a.node, focus: f.node };
      }
    };
  }

  private joinSource(source: Source): void {
    delete source.initial;
    if (source.guard && !source.guard.length) source.guard.remove();
    delete source.guard;
    const { original, segments } = source;
    // Never normalize the host paragraph. Adjacent text the page created,
    // inserted markup and text moved elsewhere all have their own identity.
    const contiguous = segments.every((segment, index) =>
      segment.node.nextSibling === (segments[index + 1]?.node ?? original));
    if (!original.parentNode || original.length || !contiguous || !segments.length) {
      for (const segment of segments) this.slices.delete(segment.node);
      if (this.slices.get(original)?.source === source) this.slices.delete(original);
      return;
    }
    this.synchronizeSource(source);
    const current = segments.map(segment => segment.node.data).join("");
    original.data = current;
    for (const segment of segments) segment.node.remove();
    source.segments = [{ node: original, start: 0, end: current.length }];
    this.slices.set(original, { source, start: 0, end: current.length });
  }
  invalidate(): void {
    this.sourceRevision++;
    this.contextResolvers.clear();
  }
  identify(node: Text, start: number, end: number, surface: string): string {
    this.invalidateContexts(this.mutationObserver.takeRecords());
    const slice = this.slice(node, start, end);
    const key = JSON.stringify([slice.start, slice.end, surface]);
    let id = slice.source.occurrences.get(key);
    if (!id) { id = `occurrence:${++this.sequence}`; slice.source.occurrences.set(key, id); }
    return id;
  }
  // Reads in discovery are reusable until the page changes. Our own labels
  // move line boxes but do not invalidate the frozen set of visible ranges.
  hasCurrentGeometry(token: ScannedToken): boolean {
    return this.geometryRevisions.get(token) === this.sourceRevision;
  }
  register(token: ScannedToken, visible = false): ScannedToken {
    if (this.verifiedRevisions.has(token)) return token;
    this.invalidateContexts(this.mutationObserver.takeRecords());
    const slice = this.slice(token.textNode, token.nodeStartOffset, token.nodeEndOffset);
    if (token.sourceFingerprint === fingerprint(token.textNode.data, token.nodeStartOffset, token.nodeEndOffset)) {
      const current = this.sourcePosition(slice);
      token.sourceFingerprint = fingerprint(current.text, current.start, current.end);
    }
    this.verifiedRevisions.set(token, this.sourceRevision);
    if (visible) this.geometryRevisions.set(token, this.sourceRevision);
    return Object.freeze(token);
  }
  token(id: string): ScannedToken | undefined { return this.tokens.get(id); }
  handlesFor(id: string): SourceHandles | undefined { return this.handles.get(id); }
  findFromNode(node: Node): ScannedToken | undefined {
    let current: Node | null = node;
    while (current) { const id = this.wrappers.get(current); if (id) return this.tokens.get(id); current = current.parentNode; }
    return undefined;
  }
  sourceScaffold(element: Element): boolean {
    const token = this.findFromNode(element);
    const handles = token && this.handles.get(token.id);
    return !!handles && (element === handles.wrapper || element === handles.box || handles.surface.contains(element));
  }
  currentSource(id: string): string | undefined {
    const handles = this.handles.get(id);
    return handles?.wrapper.contains(handles.surface) ? handles.surface.textContent ?? '' : undefined;
  }
  locate(token: Pick<ScannedToken, "textNode" | "nodeStartOffset" | "nodeEndOffset" | "surface">): { node: Text; start: number; end: number } | undefined {
    const slice = this.slice(token.textNode, token.nodeStartOffset, token.nodeEndOffset);
    const { segments } = slice.source;
    const segment = segments[segmentIndex(segments, slice.start, slice.end)];
    if (!segment?.node.isConnected) return undefined;
    const start = slice.start - segment.start;
    const end = slice.end - segment.start;
    if (segment.node.data.slice(start, end) !== token.surface) return undefined;
    return { node: segment.node, start, end };
  }
  valid(token: ScannedToken): boolean {
    this.invalidateContexts(this.mutationObserver.takeRecords());
    const handles = this.handles.get(token.id);
    if (handles && (!handles.wrapper.isConnected || this.currentSource(token.id) !== token.surface)) return false;
    const location = this.locate(token);
    if (!location) return false;
    const slice = this.slice(token.textNode, token.nodeStartOffset, token.nodeEndOffset);
    const current = this.sourcePosition(slice);
    if (fingerprint(current.text, current.start, current.end) !== token.sourceFingerprint) return false;
    if (this.verifiedRevisions.get(token) !== this.sourceRevision) {
      const policy = token.readingPolicy ?? "automatic";
      if (!isReadableText(location.node, policy)) return false;
      let resolve = this.contextResolvers.get(policy);
      if (!resolve) { resolve = createSentenceContextResolver(policy); this.contextResolvers.set(policy, resolve); }
      const context = resolve(location.node, location.start, location.end);
      if (!context || context.text !== token.sentenceText || context.startOffset !== token.startOffset || context.endOffset !== token.endOffset) return false;
      this.verifiedRevisions.set(token, this.sourceRevision);
    }
    return true;
  }
  private sourcePosition(slice: Slice): { text: string; start: number; end: number } {
    // Registry splits only redistribute existing text. Build one source
    // string per external revision instead of joining a whole chapter for
    // every fingerprint. synchronizeSource already accounts for shifted offsets.
    const { source, start, end } = slice;
    if (source.snapshot?.revision !== this.sourceRevision) {
      const text = source.segments.map(part => part.node.isConnected ? part.node.data : "").join("");
      source.snapshot = { revision: this.sourceRevision, text };
    }
    return { text: source.snapshot.text, start, end };
  }

  wrap(token: ScannedToken, handles: SourceHandles): boolean {
    const location = this.locate(token);
    if (!location || !this.valid(token)) return false;
    const { node, start, end } = location;
    const parent = node.parentNode;
    if (!parent) return false;
    const slice = this.slice(node, 0, node.length);
    const index = segmentIndex(slice.source.segments, slice.start, slice.end);
    const old = slice.source.segments[index];
    if (old?.node !== node) return false;
    const restoreSelection = this.preserveSelection(slice.source);
    const keepOriginal = node === slice.source.original;
    if (slice.source.wrappers++ === 0) slice.source.initial = slice.source.original.data;
    const before = this.doc.createTextNode(node.data.slice(0, start));
    const surface = this.doc.createTextNode(node.data.slice(start, end));
    const after = this.doc.createTextNode(node.data.slice(end));
    const next: Segment[] = [];
    if (before.length) next.push({ node: before, start: old.start, end: old.start + start });
    next.push({ node: surface, start: old.start + start, end: old.start + end });
    if (after.length) next.push({ node: after, start: old.start + end, end: old.end });
    for (const part of next) this.slices.set(part.node, { source: slice.source, start: part.start, end: part.end });
    slice.source.segments.splice(index, 1, ...next);
    this.tokens.set(token.id, token);
    this.handles.set(token.id, { ...handles, source: slice.source });
    this.wrappers.set(handles.wrapper, token.id);
    this.mutate(() => {
      handles.surface.append(surface);
      const fragment = this.doc.createDocumentFragment();
      if (before.length) fragment.append(before);
      fragment.append(handles.wrapper);
      if (after.length) fragment.append(after);
      if (keepOriginal) {
        slice.source.guard = this.doc.createTextNode("");
        fragment.append(slice.source.guard);
        node.data = "";
        parent.insertBefore(fragment, node);
      } else {
        parent.replaceChild(fragment, node);
      }
    });
    restoreSelection?.();
    return true;
  }
  unwrap(id: string): void {
    const handles = this.handles.get(id);
    if (!handles) return;
    const { source } = handles;
    const restoreSelection = this.preserveSelection(source);
    this.mutate(() => {
      if (handles.wrapper.parentNode) {
        const fragment = this.doc.createDocumentFragment();
        // Move the current source children; snapshots must never resurrect text overwritten by the page.
        if (handles.wrapper.contains(handles.surface)) fragment.append(...Array.from(handles.surface.childNodes));
        handles.wrapper.replaceWith(fragment);
      }
      if (--source.wrappers === 0) this.joinSource(source);
    });
    restoreSelection?.();
    this.handles.delete(id);
    this.tokens.delete(id);
    this.wrappers.delete(handles.wrapper);
  }
}
function sameNodes(a: NodeList, b: NodeList): boolean { return a.length === b.length && Array.from(a).every((node, i) => node === b[i]); }
export function fingerprint(text: string, start: number, end: number): string {
  let hash = 2166136261;
  const value = `${text.slice(Math.max(0, start - 16), start)}|${text.slice(start, end)}|${text.slice(end, end + 16)}`;
  for (let i = 0; i < value.length; i++) { hash ^= value.charCodeAt(i); hash = Math.imul(hash, 16777619); }
  return `${start}:${end}:${(hash >>> 0).toString(36)}`;
}
