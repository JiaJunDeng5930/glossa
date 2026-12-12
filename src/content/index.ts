import { readChromeSettings } from "../storage/settings";
import { loadKnownWords } from "../core/lexicon";
import { glossScanConfigHash } from "../core/cache";
import { trace } from "../shared/diagnostics";
import { diagnosticPayloadFrom } from "../shared/errors";
import { createContentMessage, createGlossPortMessage, validateGlossPortOutbound } from "../shared/messages";
import { glossOutputSettingsChanged, mergeStoredSettings } from "../shared/settings";
import { cardOperationTimeoutMs } from "../shared/cardTimeout";
import type { BackgroundResponseMessage, ContentToBackgroundMessage, ErrorPayload, GlossaSettings, GlossPortOutboundMessage, GlossTokenPayload } from "../shared/types";
import { userMessageForError } from "../shared/userMessages";
import { createGlossOverlay } from "./overlay";
import { glossRefreshKey, scanDocumentTextInChunks, toSerializableSentence, type ScanChunk, type ScannedToken } from "./scanner";
import { createSelectionController, selectionFromRenderedToken, type WordSelection } from "./selection";
import { createTranslationShortcutHandler } from "./translationShortcut";
import { sendRuntimeRequest } from "../shared/runtimeClient";
import { isExcludedBranch } from "./readability";
import { ViewportText } from "./viewport";
import { PageChanges } from "./pageChanges";
import { occurrencesFor } from "./occurrence";
import { createCardOperations } from "./cardOperations";

const SCAN_CHUNK_MAX_TOKENS = 64;
const SCAN_CHUNK_MAX_MS = 16;
const MAX_UNACKED_SCAN_CHUNKS = 4;

interface ChunkAck {
  sentAt: number;
  promise: Promise<void>;
  resolve(): void;
}

interface GlossSession {
  scanId: string;
  pageUrl: string;
  version: number;
  tokenMap: Map<string, ScannedToken>;
  pendingTokenIds: Set<string>;
  pendingChunkAcks: Map<string, ChunkAck>;
  aborted: boolean;
  port: chrome.runtime.Port;
}

type RuntimeMessageListener = Parameters<typeof chrome.runtime.onMessage.addListener>[0];
type TranslationControlHandler = RuntimeMessageListener;

const translationControlOwner = createTranslationControlOwner();
let bootFailureCleanup: (() => void) | undefined;

async function readPageSettings(changed: Promise<undefined>): Promise<GlossaSettings | undefined> {
  // A saved edit is authoritative even if the earlier snapshot never returns.
  // Only wake the worker when a direct read fails or stalls.
  const local = globalThis.chrome?.storage?.local;
  if (local) {
    try {
      return await Promise.race([readChromeSettings(750), changed]);
    } catch (error) {
      if (isExtensionContextInvalidated(error)) throw error;
    }
  }
  const request = createContentMessage("settings.get", {});
  try {
    const response = await Promise.race([runtimeMessage(request, local ? 3_000 : 5_000), changed]);
    if (!response) return;
    if (response.type === "settings.response") return response.payload.settings;
    reportError("settings.get", response.type === "error" ? response.payload : new Error(`Unexpected settings response ${response.type}`), request.requestId);
  } catch (error) {
    if (isExtensionContextInvalidated(error)) throw error;
    reportError("settings.get", error, request.requestId);
  }
}

async function boot(): Promise<void> {
  let changedDuringBoot: GlossaSettings | undefined;
  let notifyChange: (() => void) | undefined;
  const storageChanges = (globalThis as typeof globalThis & { chrome?: typeof chrome }).chrome?.storage?.onChanged;
  let reconcileSettingsChange: ((nextSettings: GlossaSettings) => Promise<void>) | undefined;
  const onStoredSettingsChanged: Parameters<typeof chrome.storage.onChanged.addListener>[0] = (changes, areaName) => {
    const settingsChange = changes.settings;
    if (areaName !== "local" || !settingsChange) {
      return;
    }
    const nextSettings = mergeStoredSettings(settingsChange.newValue);
    if (!reconcileSettingsChange) {
      changedDuringBoot = nextSettings;
      notifyChange?.();
      return;
    }
    void reconcileSettingsChange(nextSettings).catch((error) => handleRuntimeError("settings.changed", error));
  };
  bootFailureCleanup = () => {
    storageChanges?.removeListener(onStoredSettingsChanged);
    translationControlOwner.close();
  };
  storageChanges?.addListener(onStoredSettingsChanged);
  let initial: GlossaSettings | undefined;
  while (!changedDuringBoot) {
    const changed = new Promise<undefined>(resolve => { notifyChange = () => resolve(undefined); });
    initial = await readPageSettings(changed);
    if (initial || changedDuringBoot || !globalThis.chrome?.storage?.local) break;
    // Do not poll or start translating with guessed settings after both
    // channels failed. A popup check or a saved edit can resume this page.
    await Promise.race([changed, translationControlOwner.waitForRetry()]);
  }
  notifyChange = undefined;
  const latest = changedDuringBoot ?? initial;
  if (!latest) {
    bootFailureCleanup();
    bootFailureCleanup = undefined;
    return;
  }
  let settings: GlossaSettings = latest;
  let knownWords: Promise<Set<string>> | undefined;
  let retryKnownWords = false;
  let learningWords: Promise<ReadonlyMap<string, number>> | undefined;
  const hiddenSentences = new Map<string, string>();
  function invalidateVocabulary(): void {
    if (retryKnownWords) {
      knownWords = undefined;
      retryKnownWords = false;
    }
    learningWords = undefined;
    hiddenSentences.clear();
  }
  const viewport = typeof IntersectionObserver === "undefined" ? undefined
    : new ViewportText(document, () => scheduleScan("visibility"));
  const overlay = createGlossOverlay(document, settings.appearance, () => {
    updateObservation();
    scheduleScan("card-created");
  }, token => {
    const selection = selectionFromRenderedToken(token);
    if (selection) void submitCard(selection).catch(error => handleRuntimeError("word.clicked", error));
  });
  let scanVersion = 0;
  let scanTimer: ReturnType<typeof globalThis.setTimeout> | undefined;
  let lastHref = location.href;
  let pageUrl = urlWithoutHash(lastHref);
  let stopped = false;
  const lifecycleCleanups: Array<() => void> = [];
  let autoTranslateEnabled = settings?.autoTranslateEnabled ?? false;
  let wordClickTimeout = cardOperationTimeoutMs(settings);
  const isTopFrame = window.top === window;
  let translationEnabled = isTopFrame && autoTranslateEnabled;
  let frameStateReceived = false;
  let frameVisible = isTopFrame || typeof IntersectionObserver === "undefined";
  let selectionController: ReturnType<typeof createSelectionController> | undefined;
  let changes: PageChanges | undefined;
  let currentGlossSession: GlossSession | undefined;
  const glossSessions = new Set<GlossSession>();
  const pendingGenerationRefreshKeys = new Set<string>();
  const cardOperations = createCardOperations({
    document, overlay,
    async request(request) {
      const response = await runtimeMessage(request, wordClickTimeout);
      if (response.type === "word.clicked.ok") invalidateVocabulary();
      return response;
    },
    prompt: overlay.duplicateCard.open,
    cancelPrompt: overlay.duplicateCard.cancel,
    onError: (error) => handleRuntimeError("word.clicked", error),
    errorMessage: runtimeFailureMessage
  });

  const stopContentScript = (reason: string): void => {
    if (stopped) {
      return;
    }
    stopped = true;
    cardOperations.cancelAll();
    if (scanTimer) {
      globalThis.clearTimeout(scanTimer);
      scanTimer = undefined;
    }
    closeAllGlossSessions();
    runLifecycleCleanups();
    overlay.setSelectionMode(false);
    overlay.clear();
    viewport?.reset();
    trace({
      component: "content-script",
      operation: "content.stop",
      result: "ignored",
      url: location.href,
      details: { reason }
    });
  };
  bootFailureCleanup = () => stopContentScript("boot-failed");

  const handleRuntimeError = (operation: string, error: unknown, requestId?: string): void => {
    if (isExtensionContextInvalidated(error)) {
      stopContentScript("extension-context-invalidated");
      return;
    }
    reportError(operation, error, requestId);
  };

  const registerLifecycleCleanup = (cleanup: () => void): void => {
    if (stopped) {
      cleanup();
      return;
    }
    lifecycleCleanups.push(cleanup);
  };
  if (storageChanges) {
    registerLifecycleCleanup(() => storageChanges.removeListener(onStoredSettingsChanged));
  }
  registerLifecycleCleanup(() => translationControlOwner.close());

  const runLifecycleCleanups = (): void => {
    for (const cleanup of lifecycleCleanups.splice(0).reverse()) {
      cleanup();
    }
    changes = undefined;
    selectionController = undefined;
  };

  const addLifecycleEventListener = (
    target: EventTarget,
    type: string,
    listener: EventListener,
    options?: boolean | AddEventListenerOptions
  ): void => {
    target.addEventListener(type, listener, options);
    registerLifecycleCleanup(() => target.removeEventListener(type, listener, options));
  };

  const publishFrameState = (): void => {
    if (!isTopFrame || !window.frames.length || stopped) return;
    void runtimeMessage(createContentMessage("translation.state.publish", { enabled: translationEnabled }))
      .catch(error => handleRuntimeError("translation.state.publish", error));
  };

  const synchronizeRouteState = (manualActivation = false): boolean => {
    if (lastHref === location.href) return false;
    lastHref = location.href;
    const routeUrl = urlWithoutHash(lastHref);
    if (routeUrl === pageUrl) {
      return false;
    }
    pageUrl = routeUrl;
    invalidateVocabulary();
    scanVersion += 1;
    closeAllGlossSessions();
    cardOperations.cancelAll();
    overlay.clear();
    viewport?.reset();
    pendingGenerationRefreshKeys.clear();
    // Only the top document owns the route choice. A reader embedded in an
    // iframe can change chapters without resetting the tab's reading state.
    if (isTopFrame) {
      const wasEnabled = translationEnabled;
      translationEnabled = manualActivation || autoTranslateEnabled;
      if (wasEnabled !== translationEnabled) publishFrameState();
    }
    updateObservation();
    return true;
  };

  function readPreset(listId: GlossaSettings["knownWordList"]): Promise<Set<string>> {
    if (knownWords) return knownWords;
    const pending: Promise<Set<string>> = loadKnownWords(listId, async () => {
      if (knownWords !== pending || stopped) return;
      if (!translationEnabled || !frameVisible) {
        knownWords = undefined;
        return;
      }
      const request = createContentMessage("reading.wordList", { listId });
      try {
        const response = await sendRuntimeRequest(request, { timeoutMs: 2_500 });
        if (response.type === "error") throw response.payload;
        return response.payload.text;
      } catch (error) {
        if (knownWords !== pending || stopped) return;
        // Retry a degraded list on the next activation or route, never on
        // every mutation in a busy document.
        if (translationEnabled && frameVisible) retryKnownWords = true;
        else knownWords = undefined;
        handleRuntimeError("reading.wordList", error, request.requestId);
      }
    });
    knownWords = pending;
    return pending;
  }

  function prepareReading(): Promise<ReadonlyMap<string, number>> {
    if (learningWords) return learningWords;
    // Do not hold the page behind a busy database. A late snapshot can
    // reveal extra words, but only on the route that requested it.
    const pending = new Promise<ReadonlyMap<string, number>>(resolve => {
      let delayed = false;
      const timer = globalThis.setTimeout(() => {
        delayed = true;
        resolve(new Map());
      }, 100);
      void sendRuntimeRequest(createContentMessage("reading.prepare", {
        dictionary: settings.translation.mode !== "llm"
      })).then(response => {
        if (response.type === "error") throw response.payload;
        const words = new Map(response.payload.words.map(word => [word.lemma, word.expiresAt]));
        resolve(words);
        if (delayed && learningWords === pending) {
          learningWords = Promise.resolve(words);
          if (words.size) scheduleScan("learning-words");
        }
      }).catch(error => {
        if (learningWords === pending) {
          learningWords = undefined;
          handleRuntimeError("reading.prepare", error);
        }
        resolve(new Map());
      }).finally(() => globalThis.clearTimeout(timer));
    });
    learningWords = pending;
    return pending;
  }

  const scanAndRender = async (reason: string, options: { manualActivation?: boolean } = {}) => {
    if (stopped) {
      return;
    }
    synchronizeRouteState(options.manualActivation === true);
    if (!translationEnabled || !frameVisible) {
      return;
    }
    updateObservation();
    const version = ++scanVersion;
    const scanPageUrl = location.href;
    const scanSettings = settings;
    const [scanKnownWords, learningUntil] = await Promise.all([
      readPreset(scanSettings.knownWordList),
      prepareReading()
    ]);
    if (stopped || !translationEnabled || version !== scanVersion) return;
    const scanConfigHash = glossScanConfigHash(scanSettings);
    const tokenMap = new Map<string, ScannedToken>();
    let session: GlossSession | undefined;
    let chunks = 0;
    let tokens = 0;
    const startedAt = nowMs();

    const stats = await scanDocumentTextInChunks(document, scanKnownWords, {
          viewport,
          learningUntil,
          hiddenSentences,
          includeShortPassages: scanSettings.translation.mode === "dictionary",
          distinguishMeanings: scanSettings.translation.mode === "dictionary",
          scanVersion: version,
          requireRenderableRange: true,
          requireViewportRange: true,
          forceRefreshKeys: pendingGenerationRefreshKeys,
          shouldContinue: () => !stopped && version === scanVersion && session?.aborted !== true,
          onShadowRoot: observeShadowRoot,
          maxTokensPerChunk: SCAN_CHUNK_MAX_TOKENS,
          maxChunkDelayMs: SCAN_CHUNK_MAX_MS
        }, async (chunk) => {
          if (stopped || version !== scanVersion || session?.aborted === true) {
            return false;
          }
          if (!session) {
            session = startGlossSession({
              reason,
              version,
              pageUrl: scanPageUrl,
              scanConfigHash,
              tokenMap
            });
            if (!session) {
              return false;
            }
          }
          for (const token of chunk.tokens) {
            tokenMap.set(token.id, token);
          }
          const sent = await sendGlossChunk(session, chunk, () => version === scanVersion);
          if (sent) {
            chunks += 1;
            tokens += chunk.tokens.length;
          }
          return sent;
        }).catch((error) => {
      if (session && !session.aborted) {
        failGlossSession(session, diagnosticPayloadFrom(error, {
          reason: "runtime",
          message: "Content scan failed",
          service: "runtime"
        }));
      }
      throw error;
    });
    trace({
      component: "content-script",
      operation: "content.scan",
      result: "ok",
      url: location.href,
      details: {
        reason,
        chunks,
        tokens,
        elapsedMs: elapsedMs(startedAt),
        scannedTextNodes: stats.scannedTextNodes,
        rejectedBySubtree: stats.rejectedBySubtree,
        rejectedByVisibility: stats.rejectedByVisibility,
        rejectedByKnownWord: stats.rejectedByKnownWord,
        rejectedByShape: stats.rejectedByShape,
        rejectedByFrequency: stats.rejectedByFrequency
      }
    });

    // Zero-candidate scans stay silent so ordinary reading has no empty-state interruption.
    if (!session) {
      return;
    }
    sendGlossScanEnd(session);
  };

  const closeAllGlossSessions = (): void => {
    for (const session of Array.from(glossSessions)) {
      closeGlossSession(session);
    }
  };

  const closeGlossSession = (session: GlossSession): void => {
    glossSessions.delete(session);
    if (currentGlossSession === session) {
      currentGlossSession = undefined;
    }
    session.aborted = true;
    resolvePendingChunkAcks(session);
    try {
      session.port.disconnect();
    } catch (error) {
      if (isExtensionContextInvalidated(error)) {
        stopContentScript("extension-context-invalidated");
      }
    }
  };

  const startGlossSession = (sessionInput: {
    reason: string;
    version: number;
    pageUrl: string;
    scanConfigHash: string;
    tokenMap: Map<string, ScannedToken>;
  }): GlossSession | undefined => {
    if (stopped) {
      return undefined;
    }
    const runtime = (globalThis as typeof globalThis & { chrome?: typeof chrome }).chrome?.runtime;
    if (!runtime?.connect) {
      reportError("gloss.session", new Error("chrome.runtime.connect is unavailable"));
      return undefined;
    }
    const scanId = createScanId();
    let port: chrome.runtime.Port;
    try {
      port = runtime.connect({ name: "gloss.session" });
    } catch (error) {
      handleRuntimeError("gloss.session.connect", error);
      return undefined;
    }
    const session: GlossSession = {
      scanId,
      pageUrl: sessionInput.pageUrl,
      version: sessionInput.version,
      tokenMap: sessionInput.tokenMap,
      pendingTokenIds: new Set(),
      pendingChunkAcks: new Map(),
      aborted: false,
      port
    };
    glossSessions.add(session);
    currentGlossSession = session;
    port.onDisconnect.addListener(() => {
      if (session.aborted) {
        return;
      }
      const error = readRuntimeLastError();
      failGlossSession(session, diagnosticPayloadFrom(
        error ? new Error(error.message) : new Error("Gloss session disconnected"),
        { reason: "runtime", message: "Gloss session disconnected", service: "runtime" }
      ));
    });
    port.onMessage.addListener((rawMessage: unknown) => {
      handleGlossPortMessage(rawMessage, session, sessionInput.reason);
    });
    try {
      port.postMessage(createGlossPortMessage("gloss.scan.start", {
        scanId,
        pageUrl: sessionInput.pageUrl,
        scanConfigHash: sessionInput.scanConfigHash
      }));
    } catch (error) {
      handleRuntimeError("gloss.scan.start", error);
      closeGlossSession(session);
      return undefined;
    }
    return session;
  };

  const handleGlossPortMessage = (rawMessage: unknown, session: GlossSession, reason: string): void => {
    let message: GlossPortOutboundMessage;
    try {
      message = validateGlossPortOutbound(rawMessage, session.scanId);
    } catch (error) {
      reportError("gloss.session.message", error);
      return;
    }
    if (stopped) {
      return;
    }
    if (message.type === "gloss.chunk.ack") {
      const ack = session.pendingChunkAcks.get(message.payload.chunkId);
      if (ack) {
        session.pendingChunkAcks.delete(message.payload.chunkId);
        ack.resolve();
        trace({
          component: "content-script",
          operation: "content.scan.chunk",
          result: "ok",
          url: location.href,
          details: {
            reason,
            scanId: session.scanId,
            acceptedTokens: message.payload.acceptedTokens,
            ackMs: elapsedMs(ack.sentAt)
          }
        });
      }
      return;
    }
    if (message.type === "gloss.token") {
      applyGlossOutcome(session, message.payload, reason, false);
      return;
    }
    if (message.type === "gloss.done") {
      completeGlossSession(session, reason);
      return;
    }
    failGlossSession(session, message.payload);
  };

  const applyGlossOutcome = (session: GlossSession, outcome: GlossTokenPayload, reason: string, queued: boolean): void => {
    const current = currentGlossSession === session && session.version === scanVersion;
    const token = session.tokenMap.get(outcome.tokenId);
    const render = current
      ? overlay.applyTokenOutcome(token, outcome, token?.scanVersion ?? session.version)
      : overlay.applyStalePendingOutcome(outcome);
    updatePendingTokenState(session, outcome, render);
    if (current && token && outcome.status !== "hidden") {
      cardOperations.replay(token);
    } else if (current && token && render.result === "hidden" && token.sentenceText.length <= 2048) {
      // Keep a bounded page-local record of dictionary misses and known
      // occurrences. An edit, route, settings change or card can reveal them.
      hiddenSentences.set(token.id, token.sentenceText);
      if (hiddenSentences.size > 1024) hiddenSentences.delete(hiddenSentences.keys().next().value!);
    }
    if (current && token?.forceRefresh && (outcome.status === "ready" || outcome.status === "hidden")) {
      pendingGenerationRefreshKeys.delete(glossRefreshKey(token));
    }
    trace({
      component: "content-script",
      operation: "content.token",
      result: render.result === "skipped" ? "ignored" : "ok",
      url: location.href,
      details: {
        reason,
        scanId: session.scanId,
        tokenId: outcome.tokenId,
        status: outcome.status,
        render: render.result,
        skipReason: render.reason,
        stale: !current,
        queued
      }
    });
  };

  const completeGlossSession = (session: GlossSession, reason: string): void => {
    trace({
      component: "content-script",
      operation: "content.scan.done",
      result: "ok",
      url: location.href,
      details: { reason, scanId: session.scanId }
    });
    closeGlossSession(session);
  };

  const failGlossSession = (session: GlossSession, error: ErrorPayload): void => {
    overlay.markStalePendingAsError(session.pendingTokenIds, userMessageForError(error, "ai"));
    closeGlossSession(session);
    reportError("gloss.session.error", error);
  };

  const sendGlossChunk = async (session: GlossSession, chunk: ScanChunk, isCurrent: () => boolean): Promise<boolean> => {
    await waitForChunkCapacity(session);
    if (stopped || session.aborted || !isCurrent()) {
      return false;
    }
    const chunkId = `${session.scanId}:${chunk.chunkIndex}`;
    const ack = createChunkAck();
    session.pendingChunkAcks.set(chunkId, ack);
    try {
      session.port.postMessage(createGlossPortMessage("gloss.scan.chunk", {
        scanId: session.scanId,
        chunkId,
        chunkIndex: chunk.chunkIndex,
        pageUrl: session.pageUrl,
        sentences: chunk.sentences.map(toSerializableSentence)
      }));
    } catch (error) {
      session.pendingChunkAcks.delete(chunkId);
      ack.resolve();
      if (isExtensionContextInvalidated(error)) {
        stopContentScript("extension-context-invalidated");
      } else {
        failGlossSession(session, diagnosticPayloadFrom(error, {
          reason: "runtime",
          message: "Gloss scan chunk failed",
          service: "runtime"
        }));
      }
      return false;
    }
    trace({
      component: "content-script",
      operation: "content.scan.chunk",
      result: "ok",
      url: location.href,
      details: {
        scanId: session.scanId,
        chunkIndex: chunk.chunkIndex,
        tokens: chunk.tokens.length,
        sentences: chunk.sentences.length,
        pendingAcks: session.pendingChunkAcks.size
      }
    });
    return true;
  };

  const sendGlossScanEnd = (session: GlossSession): void => {
    if (session.aborted) {
      return;
    }
    try {
      session.port.postMessage(createGlossPortMessage("gloss.scan.end", {
        scanId: session.scanId
      }));
    } catch (error) {
      if (isExtensionContextInvalidated(error)) {
        stopContentScript("extension-context-invalidated");
      } else {
        failGlossSession(session, diagnosticPayloadFrom(error, {
          reason: "runtime",
          message: "Gloss scan finalization failed",
          service: "runtime"
        }));
      }
    }
  };

  async function waitForChunkCapacity(session: GlossSession): Promise<void> {
    while (!stopped && !session.aborted && session.pendingChunkAcks.size >= MAX_UNACKED_SCAN_CHUNKS) {
      await Promise.race(Array.from(session.pendingChunkAcks.values()).map((ack) => ack.promise));
    }
  }

  function createChunkAck(): ChunkAck {
    let resolveAck: () => void = () => undefined;
    const promise = new Promise<void>((resolve) => {
      resolveAck = resolve;
    });
    return {
      sentAt: nowMs(),
      promise,
      resolve: resolveAck
    };
  }

  function resolvePendingChunkAcks(session: GlossSession): void {
    for (const ack of session.pendingChunkAcks.values()) {
      ack.resolve();
    }
    session.pendingChunkAcks.clear();
  }

  function scheduleScan(reason: string): void {
    if (stopped) {
      return;
    }
    synchronizeRouteState();
    if (!translationEnabled || !frameVisible) {
      return;
    }
    // Coalesce a burst without postponing delivery forever on a live feed.
    if (scanTimer !== undefined) return;
    scanTimer = globalThis.setTimeout(() => {
      scanTimer = undefined;
      void scanAndRender(reason).catch((error) => handleRuntimeError("content.scan", error));
    }, 48);
  }

  const enableTranslation = async (reason: string): Promise<void> => {
    if (stopped) {
      return;
    }
    translationEnabled = true;
    overlay.keepReadingPosition();
    void scanAndRender(reason, { manualActivation: true }).catch(error => handleRuntimeError("content.scan", error));
  };

  const disableTranslation = (reason: string): void => {
    if (stopped) {
      return;
    }
    translationEnabled = false;
    invalidateVocabulary();
    cardOperations.cancelAll();
    if (scanTimer) {
      globalThis.clearTimeout(scanTimer);
      scanTimer = undefined;
    }
    scanVersion += 1;
    closeAllGlossSessions();
    overlay.clear({ preserveChoices: true, keepPosition: true });
    viewport?.reset();
    updateObservation();
    trace({
      component: "content-script",
      operation: "content.translation.disable",
      result: "ok",
      url: location.href,
      details: { reason }
    });
  };

  const setTranslationState = async (enabled: boolean, reason: string): Promise<void> => {
    const routeChanged = synchronizeRouteState();
    if (enabled === translationEnabled) {
      if (routeChanged && enabled) {
        await scanAndRender(reason);
      }
      return;
    }
    if (enabled) {
      await enableTranslation(reason);
    } else {
      disableTranslation(reason);
    }
  };

  const toggleTranslation = async (reason: string): Promise<void> => {
    synchronizeRouteState();
    await setTranslationState(!translationEnabled, reason);
  };

  const onShortcutKeyDown = createTranslationShortcutHandler({
    shortcut: () => settings?.translateShortcutKey ?? "Alt+G",
    beforeToggle: () => selectionController?.releaseHold(),
    async toggle() {
      if (isTopFrame) {
        await toggleTranslation("shortcut");
        publishFrameState();
        return;
      }
      try {
        const response = await runtimeMessage(createContentMessage("translation.state.toggle", {}));
        if (response.type === "error") handleRuntimeError("translation.state.toggle", response.payload);
      } catch (error) {
        handleRuntimeError("translation.state.toggle", error);
      }
    }
  });

  reconcileSettingsChange = async (nextSettings) => {
    const previousSettings = settings;
    const knownWordListChanged = nextSettings.knownWordList !== previousSettings.knownWordList;
    const generationSettingsChanged = glossOutputSettingsChanged(previousSettings, nextSettings);
    if (generationSettingsChanged) {
      for (const key of overlay.refreshKeys()) {
        pendingGenerationRefreshKeys.add(key);
      }
    }
    settings = nextSettings;
    autoTranslateEnabled = nextSettings.autoTranslateEnabled;
    updateObservation();
    wordClickTimeout = cardOperationTimeoutMs(nextSettings);
    if (JSON.stringify(previousSettings.appearance) !== JSON.stringify(nextSettings.appearance)) {
      overlay.setAppearance(nextSettings.appearance);
    }
    if (previousSettings.shortcutKey !== nextSettings.shortcutKey) selectionController?.setShortcut(nextSettings.shortcutKey);
    // The automatic setting becomes the next route default while the user's current-route choice stays stable.
    if (!knownWordListChanged && !generationSettingsChanged) {
      return;
    }
    scanVersion += 1;
    closeAllGlossSessions();
    overlay.clear({ keepPosition: true });
    updateObservation();
    if (knownWordListChanged) knownWords = undefined;
    invalidateVocabulary();
    if (translationEnabled) {
      overlay.keepReadingPosition();
      const reason = knownWordListChanged ? "settings-known-word-list" : "settings-gloss-generation";
      await scanAndRender(reason);
    }
  };
  const handleRuntimeControlMessage: TranslationControlHandler = (message: unknown, _sender, sendResponse) => {
    if (isTranslationStateMessage(message)) {
      const routeChanged = synchronizeRouteState();
      if (routeChanged && translationEnabled) {
        void scanAndRender("popup-state").catch((error) => handleRuntimeError("content.route", error));
      }
      sendResponse({ ok: true, enabled: translationEnabled } satisfies TranslationControlResponse);
      return false;
    }
    if (!isTranslateActivationMessage(message) && !isTranslationToggleMessage(message) && !isTranslationSetMessage(message)) {
      return false;
    }
    if (isTranslationSetMessage(message)) {
      if (isTopFrame && message.childrenOnly === true) {
        sendResponse({ ok: true, enabled: translationEnabled } satisfies TranslationControlResponse);
        return false;
      }
      frameStateReceived = true;
    }
    const action = isTranslationSetMessage(message)
      ? setTranslationState(message.enabled, "frame-sync")
      : isTranslationToggleMessage(message)
        ? toggleTranslation("popup")
        : setTranslationState(true, "popup");
    void action.then(() => {
      sendResponse({ ok: true, enabled: translationEnabled } satisfies TranslationControlResponse);
    }).catch((error) => {
      handleRuntimeError("content.activate", error);
      const payload = diagnosticPayloadFrom(error, {
        reason: "runtime",
        message: "Translation activation failed",
        service: "runtime"
      });
      sendResponse({ ok: false, message: payload.message, error: payload } satisfies TranslationControlResponse);
    });
    return true;
  };
  translationControlOwner.bind(handleRuntimeControlMessage);

  changes = new PageChanges(document, mutations => {
    if (stopped) return;
    const routed = synchronizeRouteState();
    // Manual cards can own a live selection even on an untranslated page.
    if (!translationEnabled && !overlay.hasWords) {
      updateObservation();
      return;
    }
    let changed = routed;
    let textChanged = false;
    let attributesChanged = false;
    for (const mutation of mutations) {
      if (overlay.ownsMutation(mutation) || isTransientUiMutation(mutation)) continue;
      if (mutation.type === "attributes") {
        if (mutation.target instanceof Element && mutation.target.hasAttribute("data-glossa-owned")) continue;
        if (viewport?.changed(mutation) === false) continue;
        attributesChanged = true;
      } else {
        if (isExcludedBranch(mutation.target)) continue;
        if (viewport?.changed(mutation) === false) continue;
        textChanged = true;
      }
      changed = true;
    }
    if (!changed) return;
    if (textChanged) scanVersion++;
    if (attributesChanged) occurrencesFor(document).invalidate();
    overlay.pruneDisconnected();
    cardOperations.prune();
    updateObservation();
    scheduleScan("mutation");
  }, () => scheduleScan("scroll"));

  addLifecycleEventListener(window, "resize", () => {
    occurrencesFor(document).invalidate();
    scheduleScan("resize");
  }, { passive: true });
  const refreshLearningWords = () => {
    invalidateVocabulary();
    scheduleScan("restore");
  };
  addLifecycleEventListener(document, "visibilitychange", () => {
    if (document.visibilityState === "visible") refreshLearningWords();
  });
  addLifecycleEventListener(window, "pageshow", event => {
    if ((event as PageTransitionEvent).persisted) refreshLearningWords();
  });
  const onNavigation = () => { if (synchronizeRouteState()) scheduleScan("navigation"); };
  addLifecycleEventListener(window, "popstate", onNavigation);
  const navigation = (window as Window & { navigation?: EventTarget }).navigation;
  if (navigation) addLifecycleEventListener(navigation, "currententrychange", onNavigation);
  registerLifecycleCleanup(() => changes?.setActive(false));

  function updateObservation(): void {
    // On older engines, an automatic user who paused this route still
    // needs a signal on pushState. Modern Chrome delivers currententrychange.
    const routeFallback = !navigation && autoTranslateEnabled && isTopFrame;
    changes?.setActive(!stopped && (routeFallback || (translationEnabled && frameVisible) || overlay.hasWords));
  }
  function observeShadowRoot(root: ShadowRoot): void {
    changes?.observeShadowRoot(root);
  }
  updateObservation();

  // Client rectangles inside a hidden or offscreen iframe still look visible
  // in its own coordinates. Intersect with the outer viewport before reading.
  if (!frameVisible) {
    const visibility = new IntersectionObserver(entries => {
      const entry = entries.at(-1);
      if (!entry || stopped) return;
      const visible = entry.isIntersecting && entry.intersectionRect.width > 0 && entry.intersectionRect.height > 0;
      if (frameVisible === visible) return;
      frameVisible = visible;
      if (!visible && !overlay.hasWords) viewport?.reset();
      updateObservation();
      if (!visible) scanVersion++;
      else if (!frameStateReceived) void syncVisibleFrame();
      else scheduleScan("frame-visible");
    });
    visibility.observe(document.documentElement);
    registerLifecycleCleanup(() => visibility.disconnect());
  }

  // @behavior glossa.extension_contracts.frame_state_sync.child_apply A child frame adopts frame zero's live state before its first viewport scan.
  let syncingFrame = false;
  async function syncVisibleFrame(): Promise<void> {
    if (syncingFrame || frameStateReceived || stopped) return;
    syncingFrame = true;
    try {
      const response = await runtimeMessage(createContentMessage("translation.state.sync", {}));
      // A tab-wide command can arrive before the snapshot it supersedes.
      if (!stopped && !frameStateReceived && response.type === "translation.state.response") {
        frameStateReceived = true;
        await setTranslationState(response.payload.enabled, "frame-sync");
      }
    } catch (error) {
      handleRuntimeError("translation.state.sync", error);
    } finally {
      syncingFrame = false;
    }
  }
  if (!isTopFrame && frameVisible) void syncVisibleFrame();

  addLifecycleEventListener(document, "keydown", onShortcutKeyDown, true);

  function submitCard(selection: WordSelection): Promise<void> {
    changes?.setActive(true);
    const root = selection.renderToken.textNode.getRootNode();
    if (root instanceof ShadowRoot) observeShadowRoot(root);
    return cardOperations.start(selection, location.href).finally(updateObservation);
  }

  selectionController = createSelectionController({
    document,
    shortcutKey: settings?.shortcutKey ?? "Alt",
    onWordSelected: submitCard,
    onSelectionModeChange(active) {
      overlay.setSelectionMode(active);
    },
    onError(error) {
      handleRuntimeError("word.clicked", error);
    }
  });

  selectionController.attach();
  registerLifecycleCleanup(() => selectionController?.detach());

  bootFailureCleanup = undefined;
  if (translationEnabled && !frameStateReceived) void scanAndRender("boot").catch(error => handleRuntimeError("content.scan", error));

  function updatePendingTokenState(session: GlossSession, outcome: GlossTokenPayload, render: { result: string }): void {
    if (outcome.status === "pending" && render.result !== "skipped") {
      session.pendingTokenIds.add(outcome.tokenId);
      return;
    }
    if (outcome.status === "ready" || outcome.status === "hidden" || outcome.status === "error") {
      session.pendingTokenIds.delete(outcome.tokenId);
    }
  }
}

function runtimeMessage(message: ContentToBackgroundMessage, timeoutMs = 5_000): Promise<BackgroundResponseMessage> {
  return sendRuntimeRequest(message, { timeoutMs });
}

function isExtensionContextInvalidated(error: unknown): boolean {
  return error instanceof Error && /Extension context invalidated/i.test(error.message);
}

function createScanId(): string {
  return globalThis.crypto?.randomUUID?.() ?? `scan-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function readRuntimeLastError(): chrome.runtime.LastError | undefined {
  try {
    return chrome.runtime.lastError;
  } catch {
    return undefined;
  }
}

function handleBootError(error: unknown): void {
  bootFailureCleanup?.();
  bootFailureCleanup = undefined;
  translationControlOwner.close();
  if (isExtensionContextInvalidated(error)) {
    return;
  }
  reportError("boot failed", error);
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", () => void boot().catch(handleBootError), { once: true });
} else {
  void boot().catch(handleBootError);
}

function reportError(operation: string, error: unknown, requestId?: string): void {
  trace({
    component: "content-script",
    operation,
    ...(requestId ? { requestId } : {}),
    result: "error",
    url: location.href,
    error
  });
}

function runtimeFailureMessage(error: unknown): string {
  return userMessageForError(diagnosticPayloadFrom(error, {
    reason: isMessageTimeout(error) ? "timeout" : "runtime",
    message: "Runtime request failed",
    service: "runtime"
  }), "runtime");
}

function isMessageTimeout(error: unknown): boolean {
  return error instanceof Error && /^Message timeout for /.test(error.message);
}

function urlWithoutHash(value: string): string {
  try {
    const url = new URL(value);
    url.hash = "";
    return url.toString();
  } catch {
    return value;
  }
}

function nowMs(): number {
  return globalThis.performance?.now?.() ?? Date.now();
}

function elapsedMs(startedAt: number): number {
  return Math.round(nowMs() - startedAt);
}

function isTransientUiMutation(mutation: MutationRecord): boolean {
  const isUi = (node: Node) => { const element = node instanceof Element ? node : node.parentElement; return !!element?.closest("#glossa-overlay"); };
  if (isUi(mutation.target)) return true;
  const changed = [...mutation.addedNodes, ...mutation.removedNodes];
  return changed.length > 0 && changed.every(isUi);
}

function isTranslateActivationMessage(value: unknown): value is { type: "glossa.activateTranslation" } {
  return typeof value === "object"
    && value !== null
    && "type" in value
    && value.type === "glossa.activateTranslation";
}

function isTranslationStateMessage(value: unknown): value is { type: "glossa.getTranslationState" } {
  return typeof value === "object"
    && value !== null
    && "type" in value
    && value.type === "glossa.getTranslationState";
}

function isTranslationToggleMessage(value: unknown): value is { type: "glossa.toggleTranslationState" } {
  return typeof value === "object"
    && value !== null
    && "type" in value
    && value.type === "glossa.toggleTranslationState";
}

function isTranslationSetMessage(value: unknown): value is { type: "glossa.setTranslationState"; enabled: boolean; childrenOnly?: boolean } {
  return typeof value === "object"
    && value !== null
    && "type" in value
    && value.type === "glossa.setTranslationState"
    && "enabled" in value
    && typeof value.enabled === "boolean";
}

type TranslationControlResponse = { ok: true; enabled: boolean } | { ok: false; message: string; error?: ErrorPayload };

function createTranslationControlOwner(): {
  waitForRetry(): Promise<void>;
  bind(handler: TranslationControlHandler): void;
  close(): void;
} {
  const runtime = (globalThis as typeof globalThis & { chrome?: typeof chrome }).chrome?.runtime;
  let handler: TranslationControlHandler | undefined;
  let retry: (() => void) | undefined;
  let closed = false;
  const onMessage: RuntimeMessageListener = (message, sender, sendResponse) => {
    if (!isTranslationControlMessage(message)) {
      return false;
    }
    if (handler) {
      return handler(message, sender, sendResponse);
    }
    if (closed) {
      return false;
    }
    if (retry) {
      const error = { reason: "runtime", service: "runtime", message: "Settings unavailable" } satisfies ErrorPayload;
      sendResponse({ ok: false, message: error.message, error } satisfies TranslationControlResponse);
      if (isTranslationStateMessage(message)) {
        retry();
        retry = undefined;
      }
      return false;
    }
    if (isTranslationStateMessage(message)) {
      sendResponse({ ok: true, phase: "booting" } satisfies TranslationBootingResponse);
    } else {
      sendResponse({
        ok: false,
        phase: "booting",
        message: "Translation state is still starting"
      } satisfies TranslationBootingResponse);
    }
    return false;
  };
  runtime?.onMessage?.addListener(onMessage);
  return {
    waitForRetry() {
      return new Promise(resolve => { retry = resolve; });
    },
    bind(nextHandler) {
      if (!closed) {
        retry = undefined;
        handler = nextHandler;
      }
    },
    close() {
      if (closed) {
        return;
      }
      closed = true;
      retry = undefined;
      handler = undefined;
      runtime?.onMessage?.removeListener(onMessage);
    }
  };
}

type TranslationBootingResponse =
  | { ok: true; phase: "booting" }
  | { ok: false; phase: "booting"; message: string };

function isTranslationControlMessage(value: unknown): boolean {
  return isTranslationStateMessage(value)
    || isTranslateActivationMessage(value)
    || isTranslationToggleMessage(value)
    || isTranslationSetMessage(value);
}
