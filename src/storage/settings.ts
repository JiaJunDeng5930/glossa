import { mergeStoredSettings } from "../shared/settings";
import type { GlossaSettings } from "../shared/types";

// Read-only snapshot for both the isolated page and the worker. All writes
// still go through the worker's validated, serialized field patches.
export async function readChromeSettings(): Promise<GlossaSettings> {
  if (!globalThis.chrome?.storage?.local) return mergeStoredSettings(undefined);
  const stored = await new Promise<unknown>((resolve, reject) => {
    chrome.storage.local.get("settings", result => {
      const error = chrome.runtime.lastError;
      if (error) reject(new Error(error.message));
      else resolve(result.settings);
    });
  });
  return mergeStoredSettings(stored);
}
