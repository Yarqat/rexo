"use client";

import { useSearchParams } from "next/navigation";
import { useEffect, useRef } from "react";

/**
 * Hands `?name=value` from the page's address to `apply`: once when the page
 * opens with it, and again whenever it changes while the page stays open.
 * Search uses it to open a list filtered to one item (`?q=`), or with a form
 * or an item already open (`?new=1`, `?open=<id>`). With `consume`, the
 * parameter is then taken out of the address, so a reload does not open the
 * same form again.
 *
 * Only for screens that render after sign-in (never prerendered), which is
 * why no Suspense boundary is needed around useSearchParams here.
 */
export function useUrlParam(name: string, apply: (value: string) => void, options: { consume?: boolean } = {}): void {
  const params = useSearchParams();
  const value = params?.get(name) ?? null;
  const applyRef = useRef(apply);
  const consume = options.consume ?? false;
  useEffect(() => {
    applyRef.current = apply;
  });
  useEffect(() => {
    if (!value) return;
    applyRef.current(value);
    if (consume) {
      const url = new URL(window.location.href);
      url.searchParams.delete(name);
      window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
    }
  }, [name, value, consume]);
}
