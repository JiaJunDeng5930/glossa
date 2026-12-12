import { occurrencesFor } from "./occurrence";

export type ReadingPolicy = "automatic" | "selection";
// A typographic apostrophe belongs to the word. Never pick a partial identifier or an accent-stripped fragment.
export const WORD_PATTERN = /(?<![\p{Script=Latin}\p{M}\d_])[A-Za-z]+(?:['’-][A-Za-z]+)*(?![\p{Script=Latin}\p{M}\d_])/gu;

const NEVER_READ = "script,style,noscript,template,svg,canvas,math,textarea,input,select,option,pre,code,kbd,samp,var,rt,rp,[data-glossa-owned='1'],[data-glossa-label],#glossa-overlay";
const EXCLUDED = "details:not([open]),.sr-only,.visually-hidden,[contenteditable]:not([contenteditable='false' i]),[hidden],[inert],[aria-hidden='true' i],[translate='no' i],.notranslate,.imt-notranslate,[role='textbox'],[role='searchbox'],[role='combobox'],.monaco-editor,.cm-editor,.CodeMirror,.ace_editor,.textLayer";
const CHROME = "button,nav,summary,[role='navigation'],[role='toolbar'],[role='button'],[role='menu'],[role='menubar'],[role='tablist'],[role='switch'],[role='slider'],[role='listbox'],[role='tree'],[role='checkbox'],[role='radio']";
const INPUT = "input,textarea,select,[contenteditable]:not([contenteditable='false' i]),[role='textbox'],[role='searchbox'],[role='combobox']";

export function isPermanentExclusion(element: Element): boolean {
  return element.matches(NEVER_READ);
}

export function isExcludedBranch(node: Node): boolean {
  const element = node instanceof Element ? node : node.parentElement;
  return Boolean(element?.closest("script,style,textarea,pre,code,svg,canvas,[inert],[aria-hidden='true' i],[hidden],[contenteditable]:not([contenteditable='false' i])"));
}

// Light DOM children without a matching slot, and fallback content of an
// occupied slot, remain connected even though the reader cannot see them.
function isDistributed(node: Text | Element): boolean {
  const parent = node.parentElement;
  if (parent?.shadowRoot && !node.assignedSlot) return false;
  return !(parent instanceof HTMLSlotElement && parent.assignedNodes().length);
}

export function isReadableElement(element: Element, includeSource = false, policy: ReadingPolicy = "automatic"): boolean {
  if (!isDistributed(element)) return false;
  if (includeSource && occurrencesFor(element.ownerDocument).sourceScaffold(element)) return true;
  if (isPermanentExclusion(element) || element.matches(EXCLUDED) || (policy === "automatic" && element.matches(CHROME))) return false;
  const style = element.ownerDocument.defaultView?.getComputedStyle(element);
  // A clipped title may contain a link, emphasis or another inline wrapper.
  // Adding headroom anywhere under it would change the visible excerpt.
  if (style && policy === "automatic" && clipsLines(style)) return false;
  return !style || (style.display !== "none" && style.visibility !== "hidden" && style.visibility !== "collapse"
    && style.opacity !== "0" && style.contentVisibility !== "hidden"
    && style.clipPath !== "inset(50%)" && style.clip !== "rect(0px, 0px, 0px, 0px)");
}

function clipsLines(style: CSSStyleDeclaration): boolean {
  return (style.textOverflow === "ellipsis" && style.whiteSpace === "nowrap")
    || (!!style.webkitLineClamp && style.webkitLineClamp !== "none");
}

/** Clipping and editing boundaries also apply across slots and open shadow hosts. */
export function composedParent(node: Node): Element | null {
  if (node instanceof Element || node instanceof Text) {
    if (node.assignedSlot) return node.assignedSlot;
  }
  return node.parentElement ?? (node.parentNode instanceof ShadowRoot ? node.parentNode.host : null);
}

export function isReadableText(node: Text, policy: ReadingPolicy = "selection", cache?: WeakMap<Element, boolean>): boolean {
  if (!node.isConnected || node.ownerDocument.designMode === "on" || !isDistributed(node)) return false;
  if (policy === "automatic" && !supportsInlineLayout(node)) return false;
  const ancestors: Element[] = [];
  let readable = true;
  for (let element = composedParent(node); element; element = composedParent(element)) {
    const cached = cache?.get(element);
    if (cached !== undefined) { readable = cached; break; }
    ancestors.push(element);
    if (!isReadableElement(element, true, policy)) { readable = false; break; }
  }
  if (cache) for (const element of ancestors) cache.set(element, readable);
  return readable;
}

// Splitting a bare text node in a flex/grid container turns every fragment
// into a separate layout item. A nested paragraph is an independent line box.
function supportsInlineLayout(node: Text): boolean {
  const view = node.ownerDocument.defaultView;
  if (!view) return true;
  for (let element = composedParent(node); element; element = composedParent(element)) {
    if (element.hasAttribute("data-glossa-owned")) continue;
    const style = view.getComputedStyle(element);
    if (style.display === "contents") continue;
    if (/^(?:inline-)?(?:flex|grid)$/.test(style.display)) return false;
    return style.writingMode !== "vertical-rl" && style.writingMode !== "vertical-lr";
  }
  return true;
}

export function isEditing(event: Event): boolean {
  return event.composedPath().some(node => node instanceof Element && node.matches(INPUT))
    || (event.target instanceof Node && event.target.ownerDocument?.designMode === "on");
}

/** Keep offsets stable for the original Range even when the sentence contains contact details. */
export function maskAddresses(text: string, marker = "·"): string {
  if (!/@|https?:\/\/|www\./i.test(text)) return text;
  return text.replace(/(?:\b(?:https?:\/\/|www\.)[^\s<>]+|(?:mailto:)?[\w.+-]{1,64}@[\w.-]+\.[a-z]{2,})/gi, value => {
    // The final sentence delimiter is usually outside a linked address.
    let end = value.length;
    while (end && /[.!?,;:'")\]}。！？、，’”]/u.test(value[end - 1]!)) end--;
    return marker.repeat(end) + value.slice(end);
  });
}

export async function yieldToPage(): Promise<void> {
  // Let the page's own timers, event handlers and pending port messages run
  // between slices, including while there are no candidates to send.
  await new Promise<void>(resolve => setTimeout(resolve, 0));
}
