import { occurrencesFor } from "./occurrence";

const watch: MutationObserverInit = {
  childList: true, characterData: true, subtree: true,
  attributeFilter: ["class", "style", "hidden", "open", "aria-hidden", "inert", "contenteditable", "translate", "role", "slot", "name"]
};

// The page and the source registry need different mutation records. Turn
// both subscriptions on and off together, including those in open roots.
export class PageChanges {
  private readonly observer: MutationObserver;
  private observed = new WeakSet<ShadowRoot>();
  private readonly scrollRoots = new Set<WeakRef<ShadowRoot>>();
  private active?: boolean;

  constructor(private doc: Document, changed: (records: MutationRecord[]) => void, private scroll: () => void) {
    this.observer = new MutationObserver(changed);
  }

  setActive(active: boolean): void {
    if (this.active === active) return;
    this.active = active;
    const registry = occurrencesFor(this.doc);
    if (active) {
      registry.observe(this.doc);
      this.observer.observe(this.doc.documentElement, watch);
      this.doc.addEventListener("scroll", this.scroll, { passive: true, capture: true });
    } else {
      this.observer.disconnect();
      registry.disconnect();
      this.doc.removeEventListener("scroll", this.scroll, true);
      for (const ref of this.scrollRoots) ref.deref()?.removeEventListener("scroll", this.scroll, true);
      this.scrollRoots.clear();
      this.observed = new WeakSet();
    }
  }

  observeShadowRoot(root: ShadowRoot): void {
    if (!this.active || this.observed.has(root)) return;
    this.observed.add(root);
    root.addEventListener("scroll", this.scroll, { passive: true, capture: true });
    this.scrollRoots.add(new WeakRef(root));
    this.observer.observe(root, watch);
    occurrencesFor(this.doc).observe(root);
  }
}
