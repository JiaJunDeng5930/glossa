import { afterEach, describe, expect, it, vi } from "vitest";

import { createSettingsService } from "../../src/background/settingsService";
import { createExtensionStorage } from "../../src/storage/db";
import { readChromeSettings } from "../../src/storage/settings";

describe("Chrome settings snapshots", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("rejects a stuck read without overwriting saved settings or blocking a subsequent patch", async () => {
    vi.useFakeTimers();
    const reads: Array<(snapshot: unknown) => void> = [];
    const set = vi.fn((_settings: unknown, done: () => void) => done());
    const local = { get: (_key: string, done: (snapshot: unknown) => void) => reads.push(done), set };
    vi.stubGlobal("chrome", { storage: { local }, runtime: {} });
    const service = createSettingsService(createExtensionStorage());
    const timedOut = expect(service.patch({ autoTranslateEnabled: true })).rejects.toMatchObject({ payload: { reason: "timeout" } });
    const next = service.patch({ knownWordList: "cet6" });
    await vi.advanceTimersByTimeAsync(3_000);
    await timedOut;
    expect(set).not.toHaveBeenCalled();
    reads[1]!({ settings: { shortcutKey: "Ctrl", anki: { deck: "Study" } } });
    reads[0]!({ settings: { shortcutKey: "Alt" } });
    await expect(next).resolves.toMatchObject({ autoTranslateEnabled: false, anki: { deck: "Study" }, knownWordList: "cet6" });
    expect(set).toHaveBeenCalledTimes(1);
    expect(set.mock.calls[0]?.[0]).toMatchObject({ settings: { knownWordList: "cet6", anki: { deck: "Study" } } });
    expect(vi.getTimerCount()).toBe(0);
  });

  it("distinguishes a failed read from a new install and an existing default record", async () => {
    vi.useFakeTimers();
    const runtime: { lastError?: { message: string } } = { lastError: { message: "read failed" } };
    let snapshot: unknown = {};
    const local = { get: (_key: string, done: (snapshot: unknown) => void) => done(snapshot) };
    vi.stubGlobal("chrome", { storage: { local }, runtime });
    await expect(readChromeSettings()).rejects.toThrow("read failed");
    delete runtime.lastError;
    snapshot = undefined;
    await expect(readChromeSettings()).rejects.toThrow("Missing settings snapshot");
    snapshot = {};
    expect((await readChromeSettings()).translation.mode).toBe("dictionary");
    snapshot = { settings: {} };
    expect((await readChromeSettings()).translation.mode).toBe("llm");
    expect(vi.getTimerCount()).toBe(0);
  });
});
