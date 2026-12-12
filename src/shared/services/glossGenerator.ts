import pLimit from "p-limit";

import { normalizeLemma } from "../../core/state";
import { createDiagnosticError, diagnosticPayloadFrom } from "../errors";
import type { ErrorPayload, GlossItem } from "../types";
import { hasVisibleText, type AiClient, type GlossFrameBackendInput, type GlossFrameItem } from "./aiClient";
import type { Dictionary, DictionarySense } from "./dictionary";
import { readableDefinition } from "./dictionarySenses";
import type { JevClient } from "./jevClient";
import { dictionaryLabel } from "./localDictionary";

type GlossValue = Omit<GlossItem, "tokenId">;

export type GlossGenerationItem =
  | { requestItemId: string; value: GlossValue }
  | { requestItemId: string; error: ErrorPayload };

export interface GlossGenerator {
  glossFrame(
    input: GlossFrameBackendInput,
    onItem?: (item: GlossGenerationItem) => void
  ): Promise<{ items: GlossGenerationItem[] }>;
}

// A model may normalize casing, typography or Unicode when echoing a word.
// Reject a different word even if its request ID happens to be correct.
export function matchesGlossTarget(value: GlossValue, surface: string): boolean {
  return hasVisibleText(value.display) && typeof value.targetText === "string"
    && (value.targetText === surface || normalizeLemma(value.targetText.normalize("NFKC")) === normalizeLemma(surface.normalize("NFKC")));
}

export function createGlossGenerator(deps: {
  ai: Pick<AiClient, "glossFrame">;
  dictionary: Dictionary;
  jev: Pick<JevClient, "selectSense">;
}): GlossGenerator {
  // All active frames share the same classification budget.
  const classifyLimit = pLimit(4);

  async function generateLlmFrame(input: GlossFrameBackendInput): Promise<GlossGenerationItem[]> {
    const { itemSignals } = input;
    const items = itemSignals ? input.items.filter(item => !itemSignals.get(item.requestItemId)?.aborted) : input.items;
    if (!items.length) return [];
    // A fallback batch can lose its last reader while unrelated Jev jobs in
    // the enclosing frame are still needed.
    const signals = itemSignals ? items.map(item => itemSignals.get(item.requestItemId)) : [];
    const unused = new AbortController();
    const checkDemand = () => {
      if (signals.every(signal => signal?.aborted)) unused.abort();
    };
    for (const signal of signals) signal?.addEventListener("abort", checkDemand);
    try {
      const response = await deps.ai.glossFrame(itemSignals ? {
        ...input, items, signal: input.signal ? AbortSignal.any([input.signal, unused.signal]) : unused.signal
      } : input);
      const requested = new Map(items.map(({ requestItemId, token }) => [requestItemId, token.surface]));
      const received = new Set<string>();
      // Validate before merging: a malformed fallback batch must not invalidate or replace dictionary successes.
      return response.items.map(({ requestItemId, value }) => {
        const surface = requested.get(requestItemId);
        if (surface === undefined || received.has(requestItemId)) {
          throw createDiagnosticError("invalid-response", "LLM gloss frame returned an unknown or duplicate request item ID", { service: "ai" });
        }
        received.add(requestItemId);
        if (!matchesGlossTarget(value, surface)) {
          return { requestItemId, error: {
            reason: "invalid-response", message: "AI returned a blank gloss or a different word", service: "ai"
          } };
        }
        return { requestItemId, value: { targetText: surface, display: value.display.trim() } };
      });
    } catch (error) {
      const payload = diagnosticPayloadFrom(error, {
        reason: "service-error", message: "Gloss generation failed", service: "ai"
      });
      return items.map(({ requestItemId }) => ({ requestItemId, error: payload }));
    } finally {
      for (const signal of signals) signal?.removeEventListener("abort", checkDemand);
    }
  }

  return {
    async glossFrame(input, onItem) {
      if (input.settings.translation.mode === "llm") {
        return { items: await generateLlmFrame(input) };
      }

      const offline = input.settings.translation.mode === "dictionary";
      const signalFor = (item: GlossFrameItem) => input.itemSignals?.get(item.requestItemId) ?? input.signal;
      let refused: ErrorPayload | undefined;
      const publish = (result: GlossGenerationItem): GlossGenerationItem => {
        if (!input.signal?.aborted && !input.itemSignals?.get(result.requestItemId)?.aborted) onItem?.(result);
        return result;
      };

      async function select(item: GlossFrameItem, senses: DictionarySense[]): Promise<GlossGenerationItem> {
        const { requestItemId } = item;
        const signal = signalFor(item);
        try {
          signal?.throwIfAborted();
          if (refused) return publish({ requestItemId, error: refused });
          const selection = await deps.jev.selectSense({
            settings: input.settings.jev,
            sentence: item.sentence,
            word: item.token,
            senses,
            ...(signal ? { signal } : {})
          });
          const selected = senses.find(sense => sense.id === selection.senseId);
          if (!selected) {
            throw createDiagnosticError("invalid-response", "Jev selected an unknown dictionary sense", { service: "jev" });
          }
          return publish({ requestItemId, value: { targetText: item.token.surface, display: selected.definition } });
        } catch (error) {
          const payload = diagnosticPayloadFrom(error, {
            reason: "service-error", message: "Jev sense selection failed", service: "jev"
          });
          if (!signal?.aborted && (payload.reason === "unauthorized" || payload.status === 429)) refused = payload;
          return publish({ requestItemId, error: payload });
        }
      }

      // Start independent lookups together. Only ambiguous hits take a Jev
      // slot. Missing words can share one AI request while Jev is still busy.
      const lookups = await Promise.all(input.items.map(async (item): Promise<
        GlossGenerationItem | { selection: Promise<GlossGenerationItem> } | { fallback: GlossFrameItem }
      > => {
        const { requestItemId, token } = item;
        const signal = signalFor(item);
        try {
          signal?.throwIfAborted();
          const entry = await deps.dictionary.lookup(token, signal);
          signal?.throwIfAborted();
          if (entry.kind === "missing") {
            if (!offline && input.settings.translation.fallbackToLlm) return { fallback: item };
            return publish(missingWord(requestItemId));
          }
          if (!entry.senses.length) {
            return publish({ requestItemId, error: {
              reason: "invalid-response", service: "dictionary", message: "Dictionary entry has no senses"
            } });
          }
          if (offline) return publish({ requestItemId, value: { targetText: token.surface, ...dictionaryLabel(entry.senses, item) } });

          const senses = entry.senses.flatMap(sense => {
            const definition = readableDefinition(sense.definition);
            return definition ? [{ ...sense, definition }] : [];
          });
          const first = senses[0];
          if (!first) return publish(missingWord(requestItemId));
          if (senses.every(sense => sense.definition === first.definition)) {
            return publish({ requestItemId, value: { targetText: token.surface, display: first.definition } });
          }
          return { selection: classifyLimit(() => select(item, senses)) };
        } catch (error) {
          return publish({ requestItemId, error: diagnosticPayloadFrom(error, {
            reason: "service-error", message: "Dictionary lookup failed", service: "dictionary"
          }) });
        }
      }));

      input.signal?.throwIfAborted();
      const selected: Array<GlossGenerationItem | Promise<GlossGenerationItem>> = [];
      const fallbackItems: GlossFrameItem[] = [];
      for (const lookup of lookups) {
        if ("fallback" in lookup) fallbackItems.push(lookup.fallback);
        else selected.push("selection" in lookup ? lookup.selection : lookup);
      }
      const fallback = await generateLlmFrame({ ...input, items: fallbackItems });
      for (const result of fallback) publish(result);
      const values = await Promise.all(selected);
      input.signal?.throwIfAborted();
      return { items: [...values, ...fallback] };
    }
  };
}

function missingWord(requestItemId: string): GlossGenerationItem {
  return { requestItemId, error: {
    reason: "not-found", code: "dictionary-word-not-found", service: "dictionary",
    message: "Dictionary has no entry for the target word"
  } };
}
