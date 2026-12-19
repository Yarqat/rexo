/** Pure helpers for the AI drafting screens, kept apart so they can be tested without a browser. */

import type { AiCatalogItem, AiDomainProvider, AiModelList, AiProvider } from "@/lib/api/ai-types";
import { AI_FIELD_LIMITS } from "@/lib/api/ai-types";

export const MAX_MONTHLY_REQUESTS = 10_000_000;
export const MAX_MONTHLY_TOKENS = 1_000_000_000_000;

/** A limit typed into a form: empty means no limit. */
export function parseLimit(text: string, max: number): { ok: true; value: number | null } | { ok: false; error: string } {
  const trimmed = text.replace(/[\s,]/g, "");
  if (!trimmed) return { ok: true, value: null };
  if (!/^\d+$/.test(trimmed)) return { ok: false, error: "Enter a whole number, or leave it empty for no limit." };
  const value = Number(trimmed);
  if (value > max) return { ok: false, error: `Enter a number up to ${max.toLocaleString("en")}.` };
  return { ok: true, value };
}

export function formatLimit(value: number | null, unit: string): string {
  return value === null ? "No limit" : `${value.toLocaleString("en")} ${unit}`;
}

/** Share of a limit used, 0 to 100, or null when there is no limit. */
export function usagePercent(used: number, limit: number | null): number | null {
  if (limit === null) return null;
  if (limit === 0) return used > 0 ? 100 : 0;
  return Math.min(100, Math.round((used / limit) * 100));
}

export interface ModelOption {
  id: string;
  /** Shown beside the id. */
  note: string;
}

/**
 * Models to offer: the provider's live list first, then documented
 * suggestions it did not list (marked as suggestions), and the current
 * choice if it is in neither, so it is never silently dropped.
 */
export function modelOptions(list: AiModelList | undefined, current: string, catalogSuggestions: string[] = []): ModelOption[] {
  const out: ModelOption[] = [];
  const seen = new Set<string>();
  const add = (id: string, note: string) => {
    if (!id || seen.has(id)) return;
    seen.add(id);
    out.push({ id, note });
  };
  const suggestions = list?.suggestions ?? catalogSuggestions;
  for (const id of suggestions) if (list?.live && list.models.includes(id)) add(id, "suggested");
  for (const id of list?.live ? list.models : []) add(id, "");
  for (const id of suggestions) add(id, "suggestion");
  add(current, "current");
  return out;
}

/** Where a provider belongs, for lists. */
export function providerScope(provider: Pick<AiProvider, "organizationId">, orgName: (id: string) => string | undefined): string {
  if (provider.organizationId === null) return "Every organisation";
  return orgName(provider.organizationId) ?? "One organisation";
}

/** Who the mail content goes to, said plainly, for the privacy notice. */
export function privacyText(provider: Pick<AiDomainProvider, "label" | "selfHosted" | "name"> | null): string {
  if (!provider) return "AI drafting is off, so no mail content is sent anywhere.";
  if (provider.selfHosted) {
    return `Drafts are written by “${provider.name}”, a model run on a server you chose. When someone asks for a draft, the message they are answering and their own text are sent to that server and nowhere else.`;
  }
  return `When someone asks for a draft, the message they are answering and their own text are sent to ${provider.label} (“${provider.name}”) to write it. Their privacy terms apply to that content. Nothing is sent until a person asks, and nothing is ever sent by email without them.`;
}

/** The last `count` calendar months as YYYY-MM, newest first, with readable labels. */
export function monthOptions(now: Date = new Date(), count = 12): { value: string; label: string }[] {
  const out: { value: string; label: string }[] = [];
  for (let i = 0; i < count; i += 1) {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1));
    out.push({
      value: d.toISOString().slice(0, 7),
      label: d.toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" }),
    });
  }
  return out;
}

export interface ProviderForm {
  kind: string;
  name: string;
  apiKey: string;
  baseUrl: string;
}

/** Checks the provider form before it is sent. On an edit an empty key means "keep the current one". */
export function checkProviderForm(form: ProviderForm, info: AiCatalogItem | undefined, editing: boolean): Partial<Record<keyof ProviderForm, string>> {
  const errors: Partial<Record<keyof ProviderForm, string>> = {};
  if (!info) errors.kind = "Choose a provider.";
  if (!form.name.trim()) errors.name = "Enter a name so you can tell providers apart.";
  else if (form.name.trim().length > AI_FIELD_LIMITS.providerName) errors.name = `Use ${AI_FIELD_LIMITS.providerName} characters or fewer.`;
  if (info?.needsKey && !editing && !form.apiKey.trim()) errors.apiKey = `Enter the API key from ${info.label}.`;
  if (info?.needsBaseUrl) {
    const url = form.baseUrl.trim();
    if (!url) errors.baseUrl = "Enter the address of the server.";
    else if (!/^https?:\/\/[^\s/]+/i.test(url)) errors.baseUrl = "Enter a full address starting with https:// or http://.";
  }
  return errors;
}

/** "set, ends in 1234", or what to say when there is no key. */
export function keyLabel(provider: Pick<AiProvider, "keySet" | "keyLast4">): string {
  if (!provider.keySet) return "No key";
  return provider.keyLast4 ? `Set, ends in ${provider.keyLast4}` : "Set";
}
