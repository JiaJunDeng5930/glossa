import { composedParent } from "./readability";

// A reader can switch themes without changing the system preference. Look
// for the nearest opaque paper behind the word when opening a floating UI.
export function isDarkSurface(source: Element): boolean {
  const view = source.ownerDocument.defaultView!;
  for (let node: Element | null = source; node; node = composedParent(node)) {
    const background = view.getComputedStyle(node).backgroundColor;
    const rgb = background.match(/^rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)$/);
    if (!rgb || Number(rgb[4] ?? 1) < .7) continue;
    return .2126 * Number(rgb[1]) + .7152 * Number(rgb[2]) + .0722 * Number(rgb[3]) < 130;
  }
  return view.matchMedia?.("(prefers-color-scheme: dark)").matches ?? false;
}
