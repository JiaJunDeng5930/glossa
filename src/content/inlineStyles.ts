import theme from "../shared/theme.json";

// The reading surface stays in the article's text flow. Namespaced elements
// keep the host's span, button and ruby rules away from the annotation.
const inlineCss = `
  glossa-word[data-glossa-token], glossa-word[data-glossa-token] > * {
    all: unset;
    box-sizing: border-box;
    text-indent: 0;
  }
  glossa-word[data-glossa-token] {
    display: inline-block;
    position: relative;
    vertical-align: baseline;
    max-width: min(100%, 96vw);
    text-align: center;
    /* Use the line's existing leading before reserving extra headroom. */
    padding-top: max(0px, calc(var(--glossa-font-size) * 1.25 + 6px - (1lh - 1em) / 2));
  }
  glossa-word[data-glossa-token] > [data-glossa-token-surface] {
    display: inline;
    overflow-wrap: anywhere;
    white-space: normal;
  }
  glossa-word[data-glossa-token]:not([data-glossa-in-link]) > [data-glossa-token-surface] {
    text-decoration: underline;
    text-decoration-color: color-mix(in srgb, ${theme.accent} 58%, transparent);
    text-decoration-thickness: 1px;
    text-underline-offset: .17em;
  }
  glossa-word[data-glossa-token] > :is([data-glossa-token-label], [data-glossa-token-width]) {
    display: block;
    font: 600 var(--glossa-font-size)/1.25 var(--glossa-font-family);
    padding-inline: 4px;
    max-width: min(10em, 40vw);
    letter-spacing: normal;
    word-spacing: normal;
    text-transform: none;
    direction: ltr;
    white-space: nowrap;
    overflow: hidden;
    pointer-events: none;
    user-select: none;
  }
  glossa-word[data-glossa-token] > [data-glossa-token-width] {
    height: 0;
    visibility: hidden;
  }
  glossa-word[data-glossa-token] > [data-glossa-token-label] {
    position: absolute;
    top: 0;
    left: 50%;
    width: max-content;
    padding-block: 1px;
    text-overflow: ellipsis;
    border-radius: 3px;
    color: var(--glossa-text-color);
    -webkit-text-fill-color: currentColor;
    background: color-mix(in srgb, var(--glossa-bg-color) var(--glossa-bg-alpha), transparent);
    transform: translateX(-50%);
    animation: glossa-label-enter 120ms ease-out both;
  }
  glossa-word[data-glossa-token] > [data-glossa-token-label][role="button"] {
    padding-right: 18px;
    cursor: pointer;
    pointer-events: auto;
  }
  glossa-word[data-glossa-expandable="true"] > [data-glossa-token-width] { padding-right: 18px; }
  glossa-word [data-glossa-token-label][role="button"]::after {
    content: "⌄";
    position: absolute;
    right: 4px;
    top: -1px;
    font: 700 1em/1.25 system-ui;
  }
  glossa-word [data-glossa-token-label][role="button"]:is(:hover, [aria-expanded=true]) {
    box-shadow: inset 0 0 0 1px currentColor;
  }
  glossa-word [data-glossa-token-label][role="button"]:focus-visible {
    outline: 2px solid #b8791f;
    outline-offset: 2px;
  }
  glossa-word [data-glossa-visual]::before { content: attr(data-glossa-visual); }
  glossa-word[data-glossa-token]:is([data-glossa-status=pending], [data-glossa-feedback=card-pending]) > [data-glossa-token-label] {
    min-width: 2em;
    opacity: .72;
  }
  glossa-word[data-glossa-token]:is([data-glossa-status=error], [data-glossa-feedback=card-error], [data-glossa-feedback=card-unknown]) > [data-glossa-token-label] {
    background: color-mix(in srgb, var(--glossa-card-error-bg-color) var(--glossa-bg-alpha), transparent);
    color: #b43b32;
  }
  glossa-word[data-glossa-token][data-glossa-feedback=card-success] > [data-glossa-token-label] {
    background: color-mix(in srgb, var(--glossa-card-success-bg-color) var(--glossa-bg-alpha), transparent);
    color: #216c43;
  }
  glossa-word[data-glossa-token][data-glossa-feedback=card-unknown] > [data-glossa-token-label] {
    color: #805500;
  }
  glossa-word[data-glossa-display-kind=feedback]:is([data-glossa-feedback=card-error], [data-glossa-status=error]:not([data-glossa-feedback])) > [data-glossa-token-label] {
    width: 1.45em;
    height: 1.45em;
    padding: 0;
    border-radius: 50%;
    color: transparent;
  }
  glossa-word[data-glossa-display-kind=feedback]:is([data-glossa-feedback=card-error], [data-glossa-status=error]:not([data-glossa-feedback])) > [data-glossa-token-label]::before,
  glossa-word[data-glossa-display-kind=feedback]:is([data-glossa-feedback=card-error], [data-glossa-status=error]:not([data-glossa-feedback])) > [data-glossa-token-label]::after {
    content: "";
    position: absolute;
    left: 50%;
    top: 50%;
    width: .8em;
    height: 2px;
    border-radius: 2px;
    background: #b43b32;
    transform: translate(-50%, -50%) rotate(45deg);
  }
  glossa-word[data-glossa-display-kind=feedback]:is([data-glossa-feedback=card-error], [data-glossa-status=error]:not([data-glossa-feedback])) > [data-glossa-token-label]::after {
    transform: translate(-50%, -50%) rotate(-45deg);
  }
  @keyframes glossa-label-enter { from { opacity: 0; } }
  @media (prefers-reduced-motion: reduce) {
    glossa-word[data-glossa-token] > [data-glossa-token-label] { animation: none; }
  }
  @media print {
    glossa-word[data-glossa-token] { display: contents; }
    glossa-word[data-glossa-token] > [data-glossa-token-label],
    glossa-word[data-glossa-token] > [data-glossa-token-width] { display: none; }
    glossa-word[data-glossa-token] > [data-glossa-token-surface] { text-decoration: none !important; }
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
