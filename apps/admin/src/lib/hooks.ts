"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, toApiError } from "./api/client";
import { DEFAULT_PAGE_SIZE } from "./pagination";
import { useUrlParam } from "./url-params";

export interface QueryState<T> {
  data: T | undefined;
  error: ApiError | undefined;
  /** No answer yet for the current key. */
  loading: boolean;
  /** Fetching again while the previous answer is still on screen. */
  refreshing: boolean;
  reload: () => void;
}

/**
 * Loads something from the API and reloads when `key` changes.
 * Pass `null` as the key to wait (for example until an id is known).
 */
export function useQuery<T>(key: string | null, fetcher: () => Promise<T>): QueryState<T> {
  const [result, setResult] = useState<{ key: string; data?: T; error?: ApiError } | null>(null);
  const [tick, setTick] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const fetcherRef = useRef(fetcher);

  useEffect(() => {
    fetcherRef.current = fetcher;
  });

  useEffect(() => {
    if (key === null) return;
    let live = true;
    fetcherRef.current().then(
      (data) => {
        if (!live) return;
        setResult({ key, data });
        setRefreshing(false);
      },
      (error: unknown) => {
        if (!live) return;
        setResult({ key, error: toApiError(error) });
        setRefreshing(false);
      },
    );
    return () => {
      live = false;
    };
  }, [key, tick]);

  const reload = useCallback(() => {
    setRefreshing(true);
    setTick((t) => t + 1);
  }, []);

  const current = result && result.key === key ? result : null;
  return {
    data: current?.data,
    error: current?.error,
    loading: key !== null && !current,
    refreshing: refreshing && current !== null,
    reload,
  };
}

export function useDebounced<T>(value: T, delayMs = 300): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delayMs);
    return () => clearTimeout(timer);
  }, [value, delayMs]);
  return debounced;
}

export interface ListControls {
  page: number;
  pageSize: number;
  search: string;
  /** The search text after the user pauses typing; send this to the API. */
  q: string;
  setPage: (page: number) => void;
  setSearch: (search: string) => void;
  /** Stable text for use in a query key. */
  key: string;
}

/** Page and search state for a table whose paging and search happen in the API. */
export function useListControls(pageSize = DEFAULT_PAGE_SIZE): ListControls {
  const [page, setPage] = useState(1);
  const [search, setSearchText] = useState("");
  const q = useDebounced(search.trim(), 300);
  const setSearch = useCallback((value: string) => {
    setSearchText(value);
    setPage(1);
  }, []);
  // search: a result opened from the search box arrives as ?q=<its address>.
  useUrlParam("q", (value) => setSearch(value.slice(0, 200)));
  return { page, pageSize, search, q, setPage, setSearch, key: `${page}:${pageSize}:${q}` };
}

export type ActionResult<R> = { ok: true; value: R } | { ok: false; error: ApiError };

export interface ActionState<A extends unknown[], R> {
  /** Never rejects: check `ok`. A failure is also kept in `error` for display. */
  run: (...args: A) => Promise<ActionResult<R>>;
  busy: boolean;
  error: ApiError | undefined;
  reset: () => void;
}

/** Wraps a change (create, update, delete) with busy and error state. */
export function useAction<A extends unknown[], R>(action: (...args: A) => Promise<R>): ActionState<A, R> {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | undefined>(undefined);
  const actionRef = useRef(action);
  const mounted = useRef(true);

  useEffect(() => {
    actionRef.current = action;
  });
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const run = useCallback(async (...args: A): Promise<ActionResult<R>> => {
    setBusy(true);
    setError(undefined);
    try {
      const value = await actionRef.current(...args);
      if (mounted.current) setBusy(false);
      return { ok: true, value };
    } catch (caught) {
      const failure = toApiError(caught);
      if (mounted.current) {
        setError(failure);
        setBusy(false);
      }
      return { ok: false, error: failure };
    }
  }, []);

  const reset = useCallback(() => setError(undefined), []);
  return { run, busy, error, reset };
}

/** A value kept in localStorage. Only use in components that render in the browser. */
export function useStored(key: string, initial: string): [string, (value: string) => void] {
  const [value, setValue] = useState(() => {
    if (typeof window === "undefined") return initial;
    try {
      return window.localStorage.getItem(key) ?? initial;
    } catch {
      return initial;
    }
  });
  const set = useCallback(
    (next: string) => {
      setValue(next);
      try {
        if (next) window.localStorage.setItem(key, next);
        else window.localStorage.removeItem(key);
      } catch {
        // Private browsing can refuse storage; the choice then lasts for this visit only.
      }
    },
    [key],
  );
  return [value, set];
}

/** Runs `callback` every `ms` while `active` and the tab is visible. */
export function useInterval(callback: () => void, ms: number, active: boolean): void {
  const ref = useRef(callback);
  useEffect(() => {
    ref.current = callback;
  });
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") ref.current();
    }, ms);
    return () => clearInterval(timer);
  }, [ms, active]);
}
