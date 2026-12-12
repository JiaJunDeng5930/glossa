import { createDiagnosticError } from "../shared/errors";
import { mergeStoredSettings } from "../shared/settings";
import type { GlossaSettings } from "../shared/types";

// Read-only snapshot for both the isolated page and the worker. All writes
// still go through the worker's validated, serialized field patches.
export async function readChromeSettings(timeoutMs = 2_500): Promise<GlossaSettings> {
  if (!globalThis.chrome?.storage?.local) return mergeStoredSettings(undefined);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const stored = await new Promise<unknown>((resolve, reject) => {
      // A missing snapshot is different from a new installation. In
      // particular, a worker applying a patch must never write defaults here.
      timer = setTimeout(() => reject(createDiagnosticError("timeout", "Settings read timed out", { service: "runtime" })), timeoutMs);
      chrome.storage.local.get("settings", result => {
        const error = globalThis.chrome?.runtime?.lastError;
        if (error || !result) reject(new Error(error?.message ?? "Missing settings snapshot"));
        else resolve(result.settings);
      });
    });
    return mergeStoredSettings(stored);
  } finally {
    clearTimeout(timer);
  }
}
