import { occurrencesFor } from "./occurrence";
import { textPointFromCoordinates } from "./range";
import { composedParent } from "./readability";

function scrollOwner(node: Text): Element | undefined {
  const doc = node.ownerDocument;
  for (let owner = composedParent(node); owner; owner = composedParent(owner)) {
    if (owner === doc.scrollingElement) return owner.scrollTop > 0 ? owner : undefined;
    const css = doc.defaultView!.getComputedStyle(owner);
    if (/^(auto|scroll|overlay)$/.test(css.overflowY) && owner.scrollHeight > owner.clientHeight) {
      return owner.scrollTop > 0 ? owner : undefined;
    }
    if (css.position === "fixed" || css.position === "sticky") return;
  }
}

// Browser scroll anchoring usually works at paragraph boundaries. A single
// long text node can lose several screens of headroom when all labels are
// removed. Track one original character, even across a split or rejoin.
export function captureReadingPosition(doc: Document): ((deferred?: boolean) => void) | undefined {
  const view = doc.defaultView;
  if (!view || !doc.elementFromPoint || doc.hidden) return;
  const registry = occurrencesFor(doc);
  const range = doc.createRange();
  const width = view.innerWidth;
  const height = view.innerHeight;
  for (const [u, v] of [[.5, 1 / 3], [.32, 1 / 3], [.68, 1 / 3], [.5, .5], [.5, .2]] as const) {
    const x = u * width;
    const y = v * height;
    let element = doc.elementFromPoint(x, y);
    for (let depth = 0; element?.shadowRoot && depth < 32; depth++) {
      const inner = element.shadowRoot.elementFromPoint(x, y);
      if (!inner || inner === element) break;
      element = inner;
    }
    if (!element || element.closest("input, textarea, [contenteditable], #glossa-overlay")) continue;
    const point = textPointFromCoordinates(doc, x, y, element);
    if (!point?.node.length) continue;
    const { node } = point;
    const start = Math.min(point.offset, node.length - 1);
    range.setStart(node, start);
    range.setEnd(node, start + 1);
    const rect = range.getBoundingClientRect();
    if (!rect.height || Math.abs(rect.top - y) > Math.max(rect.height * 1.5, 40) || Math.abs(rect.x - x) > width / 4) continue;
    const owner = scrollOwner(node);
    if (!owner) continue;
    const slice = registry.slice(node, start, start + 1);
    const token = {
      textNode: slice.source.original,
      nodeStartOffset: slice.start,
      nodeEndOffset: slice.end,
      surface: node.data[start]!
    };
    const top = owner.scrollTop;
    const scale = owner !== doc.scrollingElement && owner instanceof HTMLElement && owner.offsetHeight
      ? owner.getBoundingClientRect().height / owner.offsetHeight : 1;
    return (deferred) => {
      // A separate scroll before the next paint takes precedence.
      if (deferred && owner.scrollTop !== top) return;
      const location = registry.locate(token);
      if (!location || !owner.isConnected || !scale) return;
      range.setStart(location.node, location.start);
      range.setEnd(location.node, location.end);
      const updated = range.getBoundingClientRect();
      const delta = (updated.top - rect.top) / scale;
      if (!updated.height || Math.abs(delta) <= 1) return;
      // Adjust for the remaining movement only. Native anchoring might
      // have compensated for some or all of the change already.
      if (owner.scrollTop !== top && Math.abs(delta + owner.scrollTop - top) < 1) return;
      owner.scrollBy({ top: delta, behavior: "instant" });
    };
  }
}
