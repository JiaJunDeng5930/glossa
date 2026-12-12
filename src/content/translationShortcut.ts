import { isUserInput } from "./userInput";
import { isEditing } from "./readability";
import { matchesShortcut } from "../shared/shortcut";

export interface TranslationShortcutHandlerOptions {
  shortcut(): string;
  beforeToggle?(): void;
  toggle(): void | Promise<void>;
}

export function createTranslationShortcutHandler(options: TranslationShortcutHandlerOptions): EventListener {
  return (event): void => {
    if (!isUserInput(event) || !(event instanceof KeyboardEvent) || event.isComposing || !matchesShortcut(event, options.shortcut()) || isEditing(event)) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation();
    options.beforeToggle?.();
    if (!event.repeat) {
      void options.toggle();
    }
  };
}
