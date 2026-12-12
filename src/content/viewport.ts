import { sentenceBoundary } from "./context";
import { composedParent, isPermanentExclusion, isReadableText } from "./readability";
import type { ScanStats } from "./scanner";

type TextParent = Element | ShadowRoot;
type LayoutShift = PerformanceEntry & { sources?: { node?: Node | null }[] };
const ASCII_LETTER = /[A-Za-z]/;

/**
 * Observe the parents, not the Text handles. Wrapping a word replaces one Text
 * with several siblings, and virtual lists often replace all children at once.
 * The first pass streams candidates while indexing. Later passes only visit
 * intersecting parents and newly inserted branches.
 */
export class ViewportText {
  private readonly intersections: IntersectionObserver;
  private readonly componentSizes?: ResizeObserver;
  private readonly shifts?: PerformanceObserver;
  private watchingLayout = false;
  private roots = new WeakSet<ShadowRoot>();
  private observed = new WeakSet<Element>();
  private textBranches = new WeakSet<Element>();
  private englishBlocks = new WeakSet<Node>();
  private readonly visible = new Set<Element>();
  private readonly recheck = new Set<Element>();
  private readonly boxless = new Set<Element>();
  private readonly pending = new Set<Node>();
  private branch: { root: Node; stack: Node[] } | undefined;
  private started = false;

  constructor(private readonly doc: Document, changed: () => void) {
    // attachShadow itself emits no mutation. An initially empty custom
    // element often gets its first real box when it upgrades. Stop watching
    // its size as soon as we can observe its open root directly.
    if (typeof ResizeObserver !== "undefined") {
      this.componentSizes = new ResizeObserver(entries => {
        let discovered = false;
        for (const { target } of entries) {
          if (!target.isConnected) this.componentSizes?.unobserve(target);
          else if (this.discoverRoot(target)) discovered = true;
        }
        if (discovered) changed();
      });
    }
    // A shrinking widget can reveal more lines of an already intersecting
    // paragraph. Ask the browser about movement instead of measuring every tick.
    if (typeof PerformanceObserver !== "undefined" && PerformanceObserver.supportedEntryTypes?.includes("layout-shift")) {
      this.shifts = new PerformanceObserver(entries => {
        if (!this.watchingLayout) return;
        const moved = entries.getEntries().some(({ sources }: LayoutShift) =>
          !sources?.length || sources.some(({ node }) => {
            const owner = node instanceof Element ? node : node?.parentElement;
            return !owner || this.textBranches.has(owner) || owner.hasAttribute("data-glossa-token");
          }));
        if (moved) changed();
      });
    }
    this.intersections = new IntersectionObserver(entries => {
      let revealed = false;
      for (const { target, isIntersecting } of entries) {
        if (!target.isConnected) {
          this.forget(target);
        } else if (isIntersecting) {
          if (!this.visible.has(target)) revealed = true;
          this.visible.add(target);
        } else {
          this.visible.delete(target);
        }
      }
      if (revealed) changed();
    });
  }

  private stopWatchingLayout(): void {
    if (!this.watchingLayout) return;
    this.shifts?.disconnect();
    this.watchingLayout = false;
  }

  reset(): void {
    this.stopWatchingLayout();
    this.intersections.disconnect();
    this.componentSizes?.disconnect();
    this.roots = new WeakSet();
    this.observed = new WeakSet();
    this.textBranches = new WeakSet();
    this.englishBlocks = new WeakSet();
    this.visible.clear();
    this.boxless.clear();
    this.recheck.clear();
    this.branch = undefined;
    this.pending.clear();
    this.started = false;
  }

  private discoverRoot(host: Element): boolean {
    if (!host.shadowRoot || this.roots.has(host.shadowRoot)) return false;
    this.componentSizes?.unobserve(host);
    this.pending.add(host);
    return true;
  }

  // A clock in a separate block cannot change the meaning of an English
  // word. A number in the same sentence can, even across inline markup.
  private affectsReading(parent: Node, text: Text): boolean {
    if (!this.shifts || !text.length || ASCII_LETTER.test(text.data)) return true;
    const block = sentenceBoundary(parent);
    if (!this.englishBlocks.has(block)) {
      if (!this.watchingLayout) {
        this.shifts.observe({ type: "layout-shift" });
        this.watchingLayout = true;
      }
      return false;
    }
    // The first replacement can remove a gloss. Once a recycled row is
    // down to only its numeric value, following ticks are independent.
    let only: Node | null = text;
    while (only && only !== block && !only.previousSibling && !only.nextSibling) only = only.parentNode;
    if (only === block) this.englishBlocks.delete(block);
    return true;
  }

  changed(mutation: MutationRecord): boolean {
    if (!this.started) return true;
    if (mutation.type === "childList") {
      const added = mutation.addedNodes[0];
      const removed = mutation.removedNodes[0];
      if (mutation.addedNodes.length === 1 && mutation.removedNodes.length === 1
        && added instanceof Text && removed instanceof Text && !this.affectsReading(mutation.target, added)) {
        this.pending.delete(removed);
        return false;
      }
      for (const node of mutation.addedNodes) this.pending.add(node);
      for (const node of mutation.removedNodes) {
        this.pending.delete(node);
        if (node instanceof Element && !node.isConnected) this.forgetBranch(node);
      }
    } else if (mutation.type === "characterData") {
      if (mutation.target instanceof Text && mutation.target.parentNode
        && !this.affectsReading(mutation.target.parentNode, mutation.target)) return false;
      this.pending.add(mutation.target);
    } else if (mutation.target instanceof Element) {
      if (mutation.attributeName === "name" && !(mutation.target instanceof HTMLSlotElement)) return false;
      const discovered = this.discoverRoot(mutation.target);
      const style = mutation.attributeName === "style" || mutation.attributeName === "class";
      // Spinners, progress bars, and animated icons often change every frame.
      // Their siblings' visibility is independently tracked by intersections.
      if (style && !discovered && !this.textBranches.has(mutation.target)) return false;
      if (this.observed.has(mutation.target)) this.recheck.add(mutation.target);
      if (!style) this.pending.add(mutation.target);
    }
    return true;
  }

  *nodes(
    stats: ScanStats,
    onShadowRoot?: (root: ShadowRoot) => void,
    onExistingWord?: (element: HTMLElement) => void
  ): Generator<Text | undefined> {
    this.stopWatchingLayout();
    if (!this.started) {
      this.started = true;
      if (this.doc.body) this.pending.add(this.doc.body);
    }
    const seen = new WeakSet<Text>();
    const readable = new WeakMap<Element, boolean>();
    const accept = (text: Text): Text | undefined => {
      if (!ASCII_LETTER.test(text.data)) { stats.rejectedByText++; return; }
      if (seen.has(text)) return;
      seen.add(text);
      // Mark the block before yielding to the scanner. Offscreen owners
      // need no extra ancestry lookup until they enter the viewport.
      if (text.parentNode) this.englishBlocks.add(sentenceBoundary(text.parentNode));
      if (!isReadableText(text, "automatic", readable)) { stats.rejectedBySubtree++; return; }
      return text;
    };

    // A visibility toggle can precede the next intersection delivery.
    for (const element of this.recheck) if (element.isConnected) this.updateVisibility(element);
    this.recheck.clear();
    const current: Text[] = [];
    for (const owner of [...this.visible, ...this.boxless]) {
      if (!owner.isConnected) { this.forget(owner); continue; }
      this.collectDirectText(owner, current, onExistingWord);
      if (owner.shadowRoot && !this.discoverRoot(owner)) this.collectDirectText(owner.shadowRoot, current, onExistingWord);
    }
    current.sort(documentOrder);
    for (const text of current) yield accept(text);

    // Retain the traversal cursor when a scroll or live update interrupts
    // discovery. Starting again at the top can starve the end of a feed.
    while (this.branch || this.pending.size) {
      if (!this.branch) {
        const root = this.pending.values().next().value!;
        this.pending.delete(root);
        this.branch = { root, stack: [root] };
      }
      const { root, stack } = this.branch;
      if (root.isConnected) {
        while (stack.length) {
          const node = stack.pop()!;
          if (node !== root && node.nextSibling) stack.push(node.nextSibling);
          if (node instanceof Element) {
            if (isPermanentExclusion(node)) {
              // A moved row can carry an already wrapped source.
              if (node.hasAttribute("data-glossa-token") && node.parentNode) this.englishBlocks.add(sentenceBoundary(node.parentNode));
              stats.rejectedBySubtree++;
              yield;
              continue;
            }
            if (node.firstChild) stack.push(node.firstChild);
            if (node.shadowRoot) {
              if (!this.roots.has(node.shadowRoot)) {
                this.componentSizes?.unobserve(node);
                this.roots.add(node.shadowRoot);
                onShadowRoot?.(node.shadowRoot);
              }
              if (node.shadowRoot.firstChild) stack.push(node.shadowRoot.firstChild);
            } else if (node.localName.includes("-")) {
              this.componentSizes?.observe(node);
            }
          } else if (node instanceof Text && ASCII_LETTER.test(node.data)) {
            const owner = node.parentElement ?? (node.parentNode instanceof ShadowRoot ? node.parentNode.host : undefined);
            if (owner) {
              for (let branch: Element | null = node.assignedSlot ?? owner; branch && !this.textBranches.has(branch); branch = composedParent(branch)) {
                this.textBranches.add(branch);
              }
            }
            if (owner && !this.observed.has(owner)) {
              this.observed.add(owner);
              this.intersections.observe(owner);
              this.updateVisibility(owner);
            }
            if (owner && (this.visible.has(owner) || this.boxless.has(owner))) {
              yield accept(node);
              continue;
            }
            stats.rejectedByVisibility++;
          } else {
            stats.rejectedByText++;
          }
          yield;
        }
      }
      this.branch = undefined;
    }
  }

  private collectDirectText(parent: TextParent, result: Text[], onExistingWord?: (element: HTMLElement) => void): void {
    for (let child = parent.firstChild; child; child = child.nextSibling) {
      if (child instanceof Text && child.length) result.push(child);
      else if (child instanceof HTMLElement && child.hasAttribute("data-glossa-token")) onExistingWord?.(child);
    }
  }

  private updateVisibility(element: Element): void {
    const rect = element.getBoundingClientRect();
    const view = this.doc.defaultView!;
    if (rect.width === 0 && rect.height === 0 && view.getComputedStyle(element).display === "contents") {
      this.boxless.add(element);
    } else {
      this.boxless.delete(element);
    }
    if (rect.bottom >= 0 && rect.right >= 0 && rect.top <= view.innerHeight && rect.left <= view.innerWidth
      && rect.height > 0 && rect.width > 0) this.visible.add(element);
    else this.visible.delete(element);
  }

  private forget(element: Element): void {
    if (element.localName.includes("-")) this.componentSizes?.unobserve(element);
    if (!this.observed.delete(element)) return;
    this.intersections.unobserve(element);
    this.visible.delete(element);
    this.boxless.delete(element);
  }

  private forgetBranch(element: Element): void {
    this.forget(element);
    for (const child of element.querySelectorAll("*")) {
      this.forget(child);
      if (child.shadowRoot) for (const sub of child.shadowRoot.children) this.forgetBranch(sub);
    }
    if (element.shadowRoot) for (const child of element.shadowRoot.children) this.forgetBranch(child);
  }
}

function documentOrder(a: Text, b: Text): number {
  const position = a.compareDocumentPosition(b);
  if (position & Node.DOCUMENT_POSITION_DISCONNECTED) return 0;
  return position & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1;
}
