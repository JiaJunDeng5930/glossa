const MODIFIER_LABELS = {
  Control: "Ctrl",
  Alt: "Alt",
  Shift: "Shift",
  Meta: "Meta"
} as const;

const modifiers = Object.values(MODIFIER_LABELS);
type ShortcutEvent = Pick<KeyboardEvent, "key" | "ctrlKey" | "altKey" | "shiftKey" | "metaKey"> & { code?: string };

function modifierFor(key: string): string | undefined {
  return Object.hasOwn(MODIFIER_LABELS, key) ? MODIFIER_LABELS[key as keyof typeof MODIFIER_LABELS] : undefined;
}

function held(event: ShortcutEvent): boolean[] {
  return [
    event.ctrlKey || event.key === "Control",
    event.altKey || event.key === "Alt",
    event.shiftKey || event.key === "Shift",
    event.metaKey || event.key === "Meta"
  ];
}

function normalizeKey(key: string): string {
  if (key === " ") return "Space";
  if (key === "+") return "Plus";
  return key.length === 1 ? key.toUpperCase() : modifierFor(key) ?? key;
}

function shortcutKey(event: ShortcutEvent): string {
  // Option+G on macOS reports “©”. Use the physical letter only when the
  // layout produces no Latin letter, so e.g. AZERTY still follows its labels.
  if (event.code && /^Key[A-Z]$/.test(event.code) && !/^[A-Za-z]$/.test(event.key)) return event.code.slice(3);
  if (event.altKey && event.code && /^Digit[0-9]$/.test(event.code)) return event.code.slice(5);
  return normalizeKey(event.key);
}

function parseShortcut(shortcut: string) {
  const parts = shortcut.split("+").map(part => normalizeKey(part.trim())).filter(Boolean);
  if (!parts.length) return undefined;
  const keys = parts.filter(part => !modifiers.some(name => name === part));
  if (keys.length > 1) return undefined;
  return { held: modifiers.map(name => parts.includes(name)), key: keys[0] };
}

function format(held: boolean[], key: string | undefined): string {
  const parts: string[] = modifiers.filter((_, index) => held[index]);
  if (key) parts.push(key);
  return parts.join("+");
}

export function formatShortcutFromEvent(event: ShortcutEvent): string {
  return format(held(event), modifierFor(event.key) ? undefined : shortcutKey(event));
}

export function normalizeShortcut(shortcut: string): string | undefined {
  const parsed = parseShortcut(shortcut);
  return parsed && format(parsed.held, parsed.key);
}

export function matchesShortcut(event: KeyboardEvent, shortcut: string): boolean {
  if (event.isComposing || event.keyCode === 229 || event.key === "AltGraph"
    || (event.ctrlKey && event.altKey && event.getModifierState("AltGraph"))) return false;
  const parsed = parseShortcut(shortcut);
  if (!parsed || !held(event).every((down, i) => down === parsed.held[i])) return false;
  if (!parsed.key) return modifierFor(event.key) !== undefined;
  // Also accept a literal character recorded by an earlier version.
  return shortcutKey(event) === parsed.key || normalizeKey(event.key) === parsed.key;
}

export function isShortcutRelease(event: KeyboardEvent, shortcut: string): boolean {
  const parsed = parseShortcut(shortcut);
  if (!parsed) return false;
  const key = normalizeKey(event.key);
  return key === parsed.key || shortcutKey(event) === parsed.key
    || modifiers.some((name, i) => name === key && parsed.held[i]);
}
