import { withAccount } from "./api";

/**
 * Where the browser loads message assets (attachment previews) from. Normally
 * the URL is used as it is; the development preview swaps in local pictures,
 * because it has no mail server to fetch them from.
 */
let resolver: ((url: string) => string | null) | null = null;

export function setAssetResolver(fn: ((url: string) => string | null) | null): void {
  resolver = fn;
}

export function assetUrl(url: string): string {
  return resolver?.(url) ?? withAccount(url);
}
