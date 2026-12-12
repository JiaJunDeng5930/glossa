import { describe, expect, it } from "vitest";

import { formatShortcutFromEvent, isShortcutRelease, matchesShortcut, normalizeShortcut } from "../../src/shared/shortcut";

describe("shortcut formatting and matching", () => {
  it("captures a pure modifier shortcut", () => {
    const event = new KeyboardEvent("keydown", { key: "Alt", altKey: true });

    expect(formatShortcutFromEvent(event)).toBe("Alt");
    expect(matchesShortcut(event, "Alt")).toBe(true);
  });

  it("captures and matches modified character shortcuts", () => {
    const event = new KeyboardEvent("keydown", { key: "k", ctrlKey: true, shiftKey: true });

    expect(formatShortcutFromEvent(event)).toBe("Ctrl+Shift+K");
    expect(matchesShortcut(event, "Ctrl+Shift+K")).toBe(true);
    expect(matchesShortcut(event, "Ctrl+K")).toBe(false);
  });

  it("normalizes equivalent modifier orders for conflict detection", () => {
    expect(normalizeShortcut("Shift+Ctrl+G")).toBe("Ctrl+Shift+G");
    expect(normalizeShortcut("Ctrl+Shift+G")).toBe("Ctrl+Shift+G");
  });

  it("recognizes macOS Option characters, dead keys and shortcuts saved as glyphs", () => {
    for (const [key, code, shortcut] of [["©", "KeyG", "Alt+G"], ["Dead", "KeyE", "Alt+E"], ["¡", "Digit1", "Alt+1"]] as const) {
      const event = new KeyboardEvent("keydown", { key, code, altKey: true });
      expect(formatShortcutFromEvent(event)).toBe(shortcut);
      expect(matchesShortcut(event, shortcut)).toBe(true);
      expect(isShortcutRelease(event, shortcut)).toBe(true);
    }
    const optionG = new KeyboardEvent("keydown", { key: "©", code: "KeyG", altKey: true });
    expect(matchesShortcut(optionG, "Alt+©")).toBe(true);
    expect(matchesShortcut(optionG, "Alt+g")).toBe(true);
  });

  it("requires all held modifiers in either order, and leaves other chords alone", () => {
    const shift = new KeyboardEvent("keydown", { key: "Shift", shiftKey: true });
    expect(matchesShortcut(shift, "Ctrl+Shift")).toBe(false);
    for (const key of ["Control", "Shift"]) {
      const both = new KeyboardEvent("keydown", { key, ctrlKey: true, shiftKey: true });
      expect(matchesShortcut(both, "Ctrl+Shift")).toBe(true);
      expect(matchesShortcut(both, "Shift")).toBe(false);
      expect(matchesShortcut(both, "Ctrl")).toBe(false);
      expect(isShortcutRelease(both, "Ctrl+Shift")).toBe(true);
    }
  });

  it("uses the letter on the keyboard layout and ignores IME and AltGr input", () => {
    const init = { key: "a", code: "KeyQ", altKey: true };
    expect(formatShortcutFromEvent(new KeyboardEvent("keydown", init))).toBe("Alt+A");
    expect(matchesShortcut(new KeyboardEvent("keydown", init), "Alt+Q")).toBe(false);
    expect(matchesShortcut(new KeyboardEvent("keydown", { ...init, isComposing: true }), "Alt+A")).toBe(false);
    const altGr = new KeyboardEvent("keydown", { key: "@", code: "KeyQ", altKey: true, ctrlKey: true, modifierAltGraph: true });
    expect(matchesShortcut(altGr, "Ctrl+Alt+Q")).toBe(false);
  });
});
