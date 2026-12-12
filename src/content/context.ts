import { occurrencesFor } from "./occurrence";
import { isReadableElement, isReadableText, yieldToPage, type ReadingPolicy } from "./readability";
import { passages, type Passage } from "./sentences";

const BOUNDARIES = "p,li,blockquote,dd,dt,figcaption,caption,td,th,h1,h2,h3,h4,h5,h6,main,section,article,aside,nav,header,footer,address,div,body,button,summary,[role=button]";
export interface SentenceContext extends Passage { boundary: Node }

export function sentenceBoundary(parent: Node): Node {
  return (parent instanceof Element && parent.closest(BOUNDARIES)) || parent.getRootNode();
}

function boundaryFor(node: Text): Node {
  const registry = occurrencesFor(node.ownerDocument);
  const token = registry.findFromNode(node);
  const wrapper = token && registry.handlesFor(token.id)?.wrapper;
  return sentenceBoundary(wrapper?.parentNode ?? node.parentNode ?? node);
}

// Flatten inline markup once, preserving UTF-16 offsets into the original
// Text nodes. Mask addresses after joining, since a link or highlight can
// split one email into multiple DOM nodes.
function* readBlock(boundary: Node, policy: ReadingPolicy) {
  const positions = new WeakMap<Text, number>();
  let text = "";
  const softBreaks = new WeakMap<Element, boolean>();
  const stack: Node[] = [];
  if (boundary.firstChild) stack.push(boundary.firstChild);
  while (stack.length) {
    const node = stack.pop()!;
    if (node.nextSibling) stack.push(node.nextSibling);
    if (node instanceof Text) {
      // A component can mask direct text in its slot. The light DOM walk
      // above never visits the element that controls its actual appearance.
      if (node.parentElement?.shadowRoot && !isReadableText(node, policy)) {
        text += " ";
        yield;
        continue;
      }
      positions.set(node, text.length);
      const data = node.data;
      if (/[\r\n]/.test(data)) {
        const parent = node.parentElement;
        const container = parent ?? (boundary instanceof ShadowRoot ? boundary.host : node.ownerDocument.body);
        let collapses = softBreaks.get(container);
        if (collapses === undefined) {
          const space = node.ownerDocument.defaultView?.getComputedStyle(container).whiteSpace;
          collapses = !space || /^(normal|nowrap)$/.test(space);
          softBreaks.set(container, collapses);
        }
        text += collapses ? data.replace(/[\r\n]/g, " ") : data;
      } else {
        text += data;
      }
    } else if (node instanceof Element) {
      if (!isReadableElement(node, true, policy)) {
        if (!occurrencesFor(node.ownerDocument).findFromNode(node)) text += " ";
      } else if (node.tagName === "BR" || node.matches(BOUNDARIES)) {
        text += "\n";
      } else if (node.firstChild) {
        stack.push(node.firstChild);
      }
    }
    yield;
  }
  const lookup = passages(text);
  return (node: Text, start: number, end: number): SentenceContext | undefined => {
    const offset = positions.get(node);
    if (offset === undefined) return;
    const passage = lookup(offset + start, offset + end);
    return passage && { boundary, ...passage };
  };
}

type Lookup = (node: Text, start: number, end: number) => SentenceContext | undefined;

export function createSentenceContextResolver(policy: ReadingPolicy = "automatic"): Lookup {
  const snapshots = new WeakMap<Node, Lookup>();
  return (node, start, end) => {
    const boundary = boundaryFor(node);
    let lookup = snapshots.get(boundary);
    if (!lookup) {
      const reader = readBlock(boundary, policy);
      let step = reader.next();
      while (!step.done) step = reader.next();
      lookup = step.value;
      snapshots.set(boundary, lookup);
    }
    return lookup(node, start, end);
  };
}

export function createAsyncSentenceContextResolver(shouldContinue: () => boolean = () => true) {
  const snapshots = new WeakMap<Node, Lookup>();
  const boundaries = new WeakMap<Text, Node>();
  return async (node: Text, start: number, end: number): Promise<SentenceContext | undefined> => {
    let boundary = boundaries.get(node);
    if (!boundary) {
      boundary = boundaryFor(node);
      boundaries.set(node, boundary);
    }
    let lookup = snapshots.get(boundary);
    if (!lookup) {
      const reader = readBlock(boundary, "automatic");
      let began = performance.now();
      let step = reader.next();
      while (!step.done) {
        if (performance.now() - began >= 8) {
          await yieldToPage();
          began = performance.now();
        }
        if (!shouldContinue()) return;
        step = reader.next();
      }
      lookup = step.value;
      snapshots.set(boundary, lookup);
    }
    return shouldContinue() ? lookup(node, start, end) : undefined;
  };
}
