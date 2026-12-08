"use client";

// The canned responses the reply box offers, loaded the first time they're
// wanted (the picker or the "/" list opens) rather than with every ticket
// page, and filled from the ticket on demand. Filled versions are kept for
// the life of the page, so the preview and the insert make one request.

import { useCallback, useRef, useState } from "react";
import { listCannedAction, recordCannedUseAction, renderCannedAction } from "@/app/(app)/canned-responses/actions";
import type { CannedResponseDto, RenderResult } from "@/lib/canned/view";

export type CannedState = {
  list: CannedResponseDto[] | null;
  loading: boolean;
  error: string | null;
  /** Loads the list if it isn't loaded (or `force`s a fresh copy). */
  load: (force?: boolean) => void;
  /** Puts a saved or changed response into the list (new ones go in, archived ones leave). */
  upsert: (response: CannedResponseDto) => void;
  /** The response filled from this ticket (cached). */
  rendered: (id: string) => Promise<RenderResult>;
  recordUse: (id: string) => void;
};

export function useCanned(number: number): CannedState {
  const [list, setList] = useState<CannedResponseDto[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef(false);
  const cache = useRef(new Map<string, Promise<RenderResult>>());

  const load = useCallback(
    (force = false) => {
      if (inFlight.current || (list && !force)) return;
      inFlight.current = true;
      setLoading(true);
      void listCannedAction()
        .then((result) => {
          if (result.ok) {
            setList(result.value);
            setError(null);
          } else setError(result.message);
        })
        .catch(() => setError("Couldn't load canned responses."))
        .finally(() => {
          inFlight.current = false;
          setLoading(false);
        });
    },
    [list],
  );

  const upsert = useCallback((response: CannedResponseDto) => {
    cache.current.delete(response.id);
    setList((current) => {
      // Not loaded yet: leave it, so the first load brings the whole list (this one included).
      if (current === null) return null;
      const rest = current.filter((r) => r.id !== response.id);
      return response.archived ? rest : [...rest, response].sort((a, b) => a.title.localeCompare(b.title));
    });
  }, []);

  const rendered = useCallback(
    (id: string) => {
      let promise = cache.current.get(id);
      if (!promise) {
        promise = renderCannedAction(id, number).then((result) => {
          if (!result.ok) throw new Error(result.message);
          return result.value;
        });
        // A failure isn't kept, so the next try asks again.
        promise.catch(() => cache.current.delete(id));
        cache.current.set(id, promise);
      }
      return promise;
    },
    [number],
  );

  const recordUse = useCallback((id: string) => {
    const now = new Date().toISOString();
    setList((current) => current?.map((r) => (r.id === id ? { ...r, useCount: r.useCount + 1, lastUsedAt: now, myLastUsedAt: now } : r)) ?? null);
    void recordCannedUseAction(id);
  }, []);

  return { list, loading, error, load, upsert, rendered, recordUse };
}
