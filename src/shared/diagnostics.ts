import { GlossaDiagnosticError, isErrorPayload } from "./errors";

export type TraceComponent = "service-worker" | "content-script" | "options";
export type TraceResult = "ok" | "error" | "timeout" | "ignored";

export interface TraceEvent {
  component: TraceComponent;
  operation: string;
  result: TraceResult;
  requestId?: string | undefined;
  tabId?: number | undefined;
  frameId?: number | undefined;
  documentId?: string | undefined;
  origin?: string | undefined;
  url?: string | undefined;
  error?: unknown;
  details?: Record<string, string | number | boolean | undefined>;
}

export interface SafeTraceEvent {
  ts: string;
  extensionVersion: string;
  component: TraceComponent;
  operation: string;
  result: TraceResult;
  requestId?: string;
  tabId?: number;
  frameId?: number;
  documentId?: string;
  origin?: string;
  url?: string;
  error?: {
    name: string;
    status?: number;
    code?: string;
  };
  details?: Record<string, string | number | boolean | undefined>;
}

const TRACE_PREFIX = "[glossa-trace]";
const FALLBACK_VERSION = "dev";

export function trace(event: TraceEvent): SafeTraceEvent {
  const safeEvent = sanitizeTraceEvent(event);
  if (event.result === "error" || event.result === "timeout") {
    console.warn(TRACE_PREFIX, safeEvent);
  } else {
    console.debug(TRACE_PREFIX, safeEvent);
  }
  return safeEvent;
}

export function sanitizeTraceEvent(event: TraceEvent): SafeTraceEvent {
  const url = event.url ? sanitizeUrl(event.url) : undefined;
  const origin = event.origin ? sanitizeUrl(event.origin) : undefined;
  const error = event.error === undefined ? undefined : sanitizeError(event.error);
  return {
    ts: new Date().toISOString(),
    extensionVersion: extensionVersion(),
    component: event.component,
    operation: event.operation,
    result: event.result,
    ...(event.requestId && diagnosticId.test(event.requestId) ? { requestId: event.requestId } : {}),
    ...(event.tabId === undefined ? {} : { tabId: event.tabId }),
    ...(event.frameId === undefined ? {} : { frameId: event.frameId }),
    ...(event.documentId && diagnosticId.test(event.documentId) ? { documentId: event.documentId } : {}),
    ...(origin ? { origin } : {}),
    ...(url ? { url } : {}),
    ...(error ? { error } : {}),
    ...(event.details ? { details: diagnosticDetails(event.details) } : {})
  };
}

export function sanitizeUrl(input: string): string | undefined {
  try {
    const url = new URL(input);
    return url.protocol === "http:" || url.protocol === "https:" ? url.origin : undefined;
  } catch {
    return undefined;
  }
}

// A service error can echo the whole request, and a file or data URL can
// be the document itself. Log structured diagnostics without raw strings.
const diagnosticId = /^(?:[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}|(?:scan|glossa)-\d+-[\da-f]+)$/i;
const reasons = new Set([
  "boot", "shortcut", "popup", "popup-state", "frame-sync", "frame-visible", "learning-words",
  "visibility", "mutation", "scroll", "resize", "restore", "navigation", "card-created",
  "settings-known-word-list", "settings-gloss-generation", "extension-context-invalidated"
]);

function diagnosticDetails(input: NonNullable<TraceEvent["details"]>): NonNullable<SafeTraceEvent["details"]> {
  const output: NonNullable<SafeTraceEvent["details"]> = {};
  for (const [key, value] of Object.entries(input)) {
    if (typeof value === "number" || typeof value === "boolean") output[key] = value;
    else if (typeof value === "string" && (
      (key === "reason" && reasons.has(value))
      || (key === "scanId" && diagnosticId.test(value))
      || (key === "chunkIdHash" && /^[a-f0-9]{1,8}$/.test(value))
      || (key === "store" && (value === "lexicon" || value === "glossCache"))
      || (key === "trigger" && ["settings-change", "time", "size"].includes(value))
    )) output[key] = value;
  }
  return output;
}

export function sanitizeError(error: unknown): SafeTraceEvent["error"] {
  const payload = error instanceof GlossaDiagnosticError ? error.payload : error;
  if (isErrorPayload(payload)) {
    return {
      name: payload.service ? `${payload.service}:${payload.reason}` : payload.reason,
      ...(payload.status === undefined ? {} : { status: payload.status }),
      ...(payload.code ? { code: payload.code } : {})
    };
  }
  if (error instanceof TypeError) return { name: "TypeError" };
  if (error instanceof SyntaxError) return { name: "SyntaxError" };
  if (error instanceof DOMException) return { name: "DOMException", status: error.code };
  return { name: "Error" };
}

function extensionVersion(): string {
  try {
    return globalThis.chrome?.runtime?.getManifest?.().version ?? FALLBACK_VERSION;
  } catch {
    return FALLBACK_VERSION;
  }
}
