import theme from "../shared/theme.json";

// The reading surface stays in the article's text flow. Namespaced elements
// keep the host's span, button and ruby rules away from the annotation.
const inlineCss = `
@layer {
  /* The host may reset every button or pseudo-element with !important.
     Keep the same scope for all rules, including print overrides. */
  :where(glossa-word[data-glossa-token], glossa-word[data-glossa-token] [data-glossa-owned]),
  :where(glossa-word[data-glossa-token], glossa-word[data-glossa-token] [data-glossa-owned])::before,
  :where(glossa-word[data-glossa-token], glossa-word[data-glossa-token] [data-glossa-owned])::after {
    all: unset !important;
    box-sizing: border-box !important;
    text-indent: 0 !important;
  }
  /* An atomic inline allows a break on either side, even before a question
     mark. Invisible letters give its boundaries the line-breaking behavior of
     English text. Generated content never enters the source, selection or
     accessible name. Keep the surrounding opportunity to wrap at a dash. */
  glossa-word[data-glossa-flow] { white-space: nowrap !important; }
  glossa-word[data-glossa-flow]::before,
  glossa-word[data-glossa-flow]::after {
    content: "a" / "" !important;
    visibility: hidden !important;
    font: 0/0 sans-serif !important;
    letter-spacing: 0 !important;
    user-select: none !important;
    pointer-events: none !important;
  }
  glossa-word[data-glossa-token]:where(:not([data-glossa-flow])),
  glossa-box[data-glossa-box] {
    display: inline-block !important;
    position: relative !important;
    vertical-align: baseline !important;
    direction: ltr !important;
    unicode-bidi: isolate !important;
    max-width: min(100%, 96vw) !important;
    text-align: center !important;
    /* Use the line's existing leading before reserving extra headroom. */
    padding-top: max(0px, calc(var(--glossa-font-size) * 1.25 + 5px - (1lh - 1em) / 2)) !important;
    margin-top: clamp(-.3em, (1em - 1lh) * .22, 0px) !important;
  }
  glossa-word[data-glossa-token] [data-glossa-token-surface] {
    display: inline !important;
    overflow-wrap: anywhere !important;
    white-space: normal !important;
  }
  glossa-word[data-glossa-in-link] [data-glossa-token-surface] {
    text-decoration: var(--glossa-link-decoration, none) !important;
    text-underline-offset: var(--glossa-link-offset, auto) !important;
  }
  glossa-word[data-glossa-token]:not([data-glossa-in-link]) [data-glossa-token-surface] {
    text-decoration: underline !important;
    text-decoration-color: color-mix(in srgb, ${theme.accent} 58%, transparent) !important;
    text-decoration-thickness: 1px !important;
    text-underline-offset: .17em !important;
  }
  glossa-word[data-glossa-token] :is([data-glossa-token-label], [data-glossa-token-width]) {
    display: block !important;
    font: 600 var(--glossa-font-size)/1.25 var(--glossa-font-family) !important;
    padding-inline: 3px !important;
    max-width: min(100%, 10em, 40vw) !important;
    letter-spacing: normal !important;
    word-spacing: normal !important;
    text-transform: none !important;
    direction: ltr !important;
    white-space: nowrap !important;
    overflow: hidden !important;
    pointer-events: none !important;
    user-select: none !important;
  }
  glossa-word[data-glossa-token] [data-glossa-token-width] {
    /* Reserve at most two ideographs plus inset. Punctuation stays next
       to the source even when a model returns a sentence-length gloss. */
    max-width: min(2.5em, 40vw) !important;
    height: 0 !important;
    visibility: hidden !important;
  }
  glossa-word[data-glossa-token] [data-glossa-token-label] {
    position: absolute !important;
    top: 0 !important;
    left: 50% !important;
    width: max-content !important;
    padding-block: 1px !important;
    text-overflow: ellipsis !important;
    border-radius: 3px !important;
    color: var(--glossa-text-color) !important;
    -webkit-text-fill-color: currentColor !important;
    background: color-mix(in srgb, var(--glossa-bg-color) var(--glossa-bg-alpha), transparent) !important;
    transform: translateX(-50%) !important;
  }
  glossa-word[data-glossa-token] [data-glossa-token-label][role="button"] {
    cursor: pointer !important;
    pointer-events: auto !important;
  }
  glossa-word[data-glossa-expandable] [data-glossa-token-label][role="button"]::after {
    content: "" !important;
    position: absolute !important;
    right: 0 !important;
    bottom: 0 !important;
    width: 5px !important;
    height: 5px !important;
    background: currentColor !important;
    clip-path: polygon(100% 0, 100% 100%, 0 100%) !important;
    opacity: .72 !important;
  }
  glossa-word [data-glossa-token-label][role="button"]:is(:hover, [aria-expanded=true]) {
    box-shadow: inset 0 0 0 1px currentColor !important;
  }
  glossa-word [data-glossa-token-label][role="button"]:focus-visible {
    outline: 2px solid #b8791f !important;
    outline-offset: 2px !important;
  }
  glossa-word [data-glossa-visual]::before { content: attr(data-glossa-visual) !important; }
  glossa-word[data-glossa-token]:is([data-glossa-status=pending], [data-glossa-feedback=card-pending]) [data-glossa-token-label] {
    min-width: 2em !important;
    opacity: .72 !important;
  }
  glossa-word[data-glossa-token]:is([data-glossa-status=error], [data-glossa-feedback=card-error], [data-glossa-feedback=card-unknown]) [data-glossa-token-label] {
    background: color-mix(in srgb, var(--glossa-card-error-bg-color) var(--glossa-bg-alpha), transparent) !important;
    color: #b43b32 !important;
  }
  glossa-word[data-glossa-token][data-glossa-feedback=card-success] [data-glossa-token-label] {
    background: color-mix(in srgb, var(--glossa-card-success-bg-color) var(--glossa-bg-alpha), transparent) !important;
    color: #216c43 !important;
  }
  glossa-word[data-glossa-token][data-glossa-feedback=card-unknown] [data-glossa-token-label] {
    color: #805500 !important;
  }
  glossa-word[data-glossa-display-kind=feedback]:is([data-glossa-feedback=card-error], [data-glossa-status=error]:not([data-glossa-feedback])) [data-glossa-token-label] {
    width: 1.45em !important;
    height: 1.45em !important;
    padding: 0 !important;
    border-radius: 50% !important;
    color: transparent !important;
  }
  glossa-word[data-glossa-display-kind=feedback]:is([data-glossa-feedback=card-error], [data-glossa-status=error]:not([data-glossa-feedback])) [data-glossa-token-label]::before,
  glossa-word[data-glossa-display-kind=feedback]:is([data-glossa-feedback=card-error], [data-glossa-status=error]:not([data-glossa-feedback])) [data-glossa-token-label]::after {
    content: "" !important;
    position: absolute !important;
    left: 50% !important;
    top: 50% !important;
    width: .8em !important;
    height: 2px !important;
    border-radius: 2px !important;
    background: #b43b32 !important;
    transform: translate(-50%, -50%) rotate(45deg) !important;
  }
  glossa-word[data-glossa-display-kind=feedback]:is([data-glossa-feedback=card-error], [data-glossa-status=error]:not([data-glossa-feedback])) [data-glossa-token-label]::after {
    transform: translate(-50%, -50%) rotate(-45deg) !important;
  }
  @media print {
    glossa-word[data-glossa-token], glossa-box[data-glossa-box] { display: contents !important; white-space: inherit !important; }
    glossa-word[data-glossa-flow]::before, glossa-word[data-glossa-flow]::after { content: none !important; }
    glossa-word[data-glossa-token] [data-glossa-token-label],
    glossa-word[data-glossa-token] [data-glossa-token-width] { display: none !important; }
    glossa-word[data-glossa-token] [data-glossa-token-surface] { text-decoration: none !important; }
  }
}
`;

/** A single stylesheet can be adopted by every accessible root in a document. */
export function createInlineStyles(doc: Document): (root: Document | ShadowRoot) => void {
  let sheet: CSSStyleSheet | undefined;
  const installed = new WeakSet<Node>();
  return root => {
    if (installed.has(root)) return;
    if (doc.defaultView?.CSSStyleSheet?.prototype.replaceSync && "adoptedStyleSheets" in root) {
      if (!sheet) {
        sheet = new doc.defaultView.CSSStyleSheet();
        sheet.replaceSync(inlineCss);
      }
      root.adoptedStyleSheets.push(sheet);
    } else {
      const style = doc.createElement("style");
      style.dataset.glossaOwned = "1";
      style.textContent = inlineCss;
      (root instanceof Document ? root.head : root).append(style);
    }
    installed.add(root);
  };
}
