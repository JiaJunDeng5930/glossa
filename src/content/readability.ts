import { occurrencesFor } from "./occurrence";

export type ReadingPolicy = "automatic" | "selection";
// A typographic apostrophe belongs to the word. Never pick a partial identifier or an accent-stripped fragment.
export const WORD_PATTERN = /(?<![\p{Script=Latin}\p{M}\d_])[A-Za-z]+(?:['’-][A-Za-z]+)*(?![\p{Script=Latin}\p{M}\d_])/gu;

const NEVER_READ = "script,style,noscript,template,svg,canvas,math,textarea,input,select,option,pre,code,kbd,samp,var,rt,rp,[data-glossa-owned='1'],[data-glossa-label],#glossa-overlay";
const EXCLUDED = "details:not([open]),.sr-only,.visually-hidden,[contenteditable]:not([contenteditable='false' i]),[hidden],[inert],[aria-hidden='true' i],[translate='no' i],.notranslate,.imt-notranslate,[role='textbox'],[role='searchbox'],[role='combobox'],.monaco-editor,.cm-editor,.CodeMirror,.ace_editor,.textLayer";
const CHROME = [
  "button,nav,menu,summary,[role='navigation'],[role='toolbar'],[role='button'],[role='menu'],[role='menubar'],[role='tablist'],[role='switch'],[role='slider'],[role='listbox'],[role='tree'],[role='checkbox'],[role='radio']",
  "[role='doc-toc'],[role='doc-pagelist'],[aria-label='Table of contents' i]",
  "[typeof~='BreadcrumbList' i],[itemtype$='/BreadcrumbList' i],[itemprop~='breadcrumb' i],[aria-label='Breadcrumb' i],[aria-label='Breadcrumbs' i]",
  ":is(div,ol,ul,section,aside,header,span):is(.breadcrumb,.breadcrumbs,.toc,#toc,.table-of-contents,#table-of-contents)",
  ":is(address,div,p,span,small).byline,a[rel~='author' i],:is(a,span)[itemprop~='author' i]"
].join(",");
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

// Older layouts often put an entire menu (including the account link)
// in a single table row. Require a compact sequence of links and separators,
// or a timestamp plus engagement counts. Ordinary prose stops the walk.
function isLinkStrip(root: Element): boolean {
  let links = 0, separators = 0, budget = 48;
  let timestamp = false, engagement = false;
  function visit(parent: Element, linked: boolean): boolean {
    for (let child = parent.firstChild; child; child = child.nextSibling) {
      if (--budget < 0) return false;
      if (child instanceof Text) {
        if (child.length > 64) return false;
        const text = child.data.trim();
        if (!text) continue;
        if (/^[\d,.]+\s+(?:points?|votes?|comments?|likes?|views?|repl(?:y|ies))$/i.test(text)) engagement = true;
        else if (linked) {
          if (text.length > 32 || /(?:\S+\s+){3}\S/.test(text)) return false;
        } else if (/^[|·•›»/→]$/.test(text)) separators++;
        else if (!/^(?:posted |submitted )?by$/i.test(text)) return false;
      } else if (child instanceof Element) {
        const tag = child.localName;
        if (tag === "a" && child.hasAttribute("href")) {
          links++;
          if (!visit(child, true)) return false;
        } else if ((tag === "time" && child.hasAttribute("datetime"))
          || /^\d{4}-\d\d-\d\d[T ]\d\d:\d\d/.test(child.getAttribute("title") ?? "")) {
          timestamp = true;
        } else if (tag === "span" || tag === "b" || tag === "strong" || tag === "small" || tag === "td") {
          if (!visit(child, linked)) return false;
        } else if (tag !== "img" && tag !== "svg") return false;
      }
    }
    return true;
  }
  if (!visit(root, false)) return false;
  if (timestamp && engagement && links) return true;
  if (links < 3 || separators < 2) return false;
  if (root.localName !== "tr" && root.closest("p,li,dt,dd,th,td:not(:only-child),h1,h2,h3,h4,h5,h6")) return false;
  const table = root.closest("table");
  return !table || (!table.caption && !table.tHead && !table.matches("[role='table'],[role='grid'],[role='treegrid']"));
}

function isAuxiliary(element: Element): boolean {
  if (element.matches(CHROME)) return true;
  const tag = element.localName;
  if (tag === "dl") {
    // Distinguish publication details from a glossary or a reference table.
    const metadata = ".metadata,#metadata,[id$='-metadata'],.article-meta,.post-meta,.entry-meta";
    return !!(element.matches(metadata) || element.parentElement?.matches(metadata))
      && !!element.querySelector("time[datetime],[itemprop~='author'],[rel~='author'],.author");
  }
  if (tag === "tr") {
    const group = element.parentElement;
    return group?.localName === "tbody" && !element.previousElementSibling && !element.nextElementSibling
      && !group.previousElementSibling && !group.nextElementSibling && isLinkStrip(element);
  }
  if (tag !== "span" && tag !== "div" && tag !== "small" && tag !== "header" && tag !== "footer") return false;
  const first = element.firstElementChild;
  return !!first?.nextElementSibling && first.matches("a,span,b,strong,time,small") && isLinkStrip(element);
}

export function isReadableElement(element: Element, includeSource = false, policy: ReadingPolicy = "automatic"): boolean {
  if (!isDistributed(element)) return false;
  if (includeSource && occurrencesFor(element.ownerDocument).sourceScaffold(element)) return true;
  if (isPermanentExclusion(element) || element.matches(EXCLUDED) || (policy === "automatic" && isAuxiliary(element))) return false;
  const style = element.ownerDocument.defaultView?.getComputedStyle(element);
  // Masked runs still contain the original characters in their Text nodes.
  // Exclude them before either selecting a word or building its sentence.
  const mask = style?.getPropertyValue("-webkit-text-security");
  if (mask && mask !== "none") return false;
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

// Plain hosts need stronger evidence than a dot. In particular, acronyms,
// file extensions and property references like System.IO are common in docs.
const BARE_HOST = /(?<![\w.-])(?:[a-zA-Z0-9-]{1,63}\.)+(?:com|org|net|edu|gov|mil|int|biz|info|io|co|ai|dev|wiki|blog|app|site|tech|online|cloud|xyz|uk|au|de|fr|ie|cn|jp|ca|test(?=[/?#]))(?![\w(-]|\.[\w-])(?::\d{1,5})?(?:[/?#][^\s<>。，！？、；]*)?/g;
const CONTACT = /(?:\b(?:https?:\/\/|www\.)[^\s<>。，！？、；]+|(?:mailto:)?[\w.+-]{1,64}@[\w.-]+\.[a-z]{2,})/gi;

/** Keep offsets stable for the original Range even when the sentence contains contact details. */
export function maskAddresses(text: string, marker = "·"): string {
  function mask(value: string) {
    // The final sentence delimiter is usually outside a linked address.
    let end = value.length;
    while (end && /[.!?,;:'")\]}。！？、，’”]/u.test(value[end - 1]!)) end--;
    return marker.repeat(end) + value.slice(end);
  }
  if (/@|https?:\/\/|www\./i.test(text)) text = text.replace(CONTACT, mask);
  return /\.[a-z]{2}/.test(text) ? text.replace(BARE_HOST, mask) : text;
}

export async function yieldToPage(): Promise<void> {
  // Let the page's own timers, event handlers and pending port messages run
  // between slices, including while there are no candidates to send.
  await new Promise<void>(resolve => setTimeout(resolve, 0));
}
