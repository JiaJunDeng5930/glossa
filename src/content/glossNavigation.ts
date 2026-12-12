// A page can have hundreds of glosses among ordinary links and form
// controls. Keep one Tab stop per document or shadow tree. Dictionary
// responses can arrive in any order, so use DOM order for navigation.
interface Group {
  labels: Set<HTMLElement>;
  current?: HTMLElement;
  visited: boolean;
}

function follows(first: HTMLElement, second: HTMLElement): boolean {
  return !!(first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING);
}

function setCurrent(group: Group, label: HTMLElement): void {
  if (group.current && group.current !== label) group.current.tabIndex = -1;
  group.current = label;
  label.tabIndex = 0;
}

export class GlossNavigation {
  private groups = new WeakMap<Node, Group>();
  private membership = new WeakMap<HTMLElement, Group>();

  register(label: HTMLElement): void {
    const root = label.getRootNode();
    const existing = this.membership.get(label);
    if (existing && existing === this.groups.get(root)) return;
    if (existing) this.remove(label);
    const group: Group = this.groups.get(root) ?? { labels: new Set(), visited: false };
    this.groups.set(root, group);
    group.labels.add(label);
    this.membership.set(label, group);
    if (!group.current || (!group.visited && follows(label, group.current))) setCurrent(group, label);
    else label.tabIndex = -1;
  }

  focus(label: HTMLElement): void {
    const group = this.membership.get(label);
    if (!group) return;
    group.visited = true;
    setCurrent(group, label);
  }

  move(label: HTMLElement, event: KeyboardEvent): boolean {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.isComposing) return false;
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return false;
    const group = this.membership.get(label);
    if (!group || group.labels.size < 2) return false;
    event.preventDefault();
    event.stopPropagation();
    const labels = [...group.labels].filter(item => item.isConnected)
      .sort((a, b) => a === b ? 0 : follows(a, b) ? -1 : 1);
    const direction = event.key === "ArrowLeft" ? -1 : 1;
    for (let i = labels.indexOf(label) + direction; i >= 0 && i < labels.length; i += direction) {
      // Collapsed sections or hidden slides may still own a previous gloss.
      const next = labels[i]!;
      next.focus();
      if (next.matches(":focus")) break;
    }
    return true;
  }

  remove(label: HTMLElement): void {
    const group = this.membership.get(label);
    if (!group) return;
    group.labels.delete(label);
    this.membership.delete(label);
    if (group.current !== label) return;
    delete group.current;
    const next = group.labels.values().next().value;
    if (next) setCurrent(group, next);
  }

  clear(): void {
    this.groups = new WeakMap();
    this.membership = new WeakMap();
  }
}
