import { describe, expect, it } from "vitest";
import type { AiCatalogItem } from "@/lib/api/ai-types";
import { checkProviderForm, formatLimit, keyLabel, modelOptions, monthOptions, parseLimit, privacyText, providerScope, usagePercent } from "./logic";

const anthropic: AiCatalogItem = {
  kind: "anthropic",
  label: "Anthropic (Claude)",
  needsBaseUrl: false,
  needsKey: true,
  listsModels: true,
  selfHosted: false,
  suggestions: ["claude-opus-5-5", "claude-sonnet-5-5"],
  docsUrl: "https://platform.claude.com/settings/keys",
  baseUrlHelp: null,
  modelHelp: null,
};
const selfHosted: AiCatalogItem = { ...anthropic, kind: "openai_compatible", label: "Self-hosted", needsBaseUrl: true, needsKey: false, selfHosted: true, suggestions: [] };

describe("AI drafting helpers", () => {
  it("reads limits, with empty meaning no limit", () => {
    expect(parseLimit("", 100)).toEqual({ ok: true, value: null });
    expect(parseLimit("1,000", 5000)).toEqual({ ok: true, value: 1000 });
    expect(parseLimit("12.5", 100).ok).toBe(false);
    expect(parseLimit("-3", 100).ok).toBe(false);
    expect(parseLimit("101", 100)).toEqual({ ok: false, error: "Enter a number up to 100." });
    expect(formatLimit(null, "requests")).toBe("No limit");
    expect(formatLimit(2000000, "tokens")).toBe("2,000,000 tokens");
  });

  it("works out how much of a limit is used", () => {
    expect(usagePercent(50, 200)).toBe(25);
    expect(usagePercent(500, 200)).toBe(100);
    expect(usagePercent(10, null)).toBeNull();
    expect(usagePercent(0, 0)).toBe(0);
    expect(usagePercent(1, 0)).toBe(100);
  });

  it("offers live models first, then documented suggestions, and keeps the current choice", () => {
    const list = { live: true, models: ["claude-haiku-5-5", "claude-opus-5-5"], suggestions: ["claude-opus-5-5", "claude-sonnet-5-5"], message: null };
    expect(modelOptions(list, "my-custom")).toEqual([
      { id: "claude-opus-5-5", note: "suggested" },
      { id: "claude-haiku-5-5", note: "" },
      { id: "claude-sonnet-5-5", note: "suggestion" },
      { id: "my-custom", note: "current" },
    ]);
    expect(modelOptions(undefined, "", ["llama3.1:8b"])).toEqual([{ id: "llama3.1:8b", note: "suggestion" }]);
    expect(modelOptions({ live: false, models: [], suggestions: [], message: "down" }, "claude-opus-5-5")).toEqual([{ id: "claude-opus-5-5", note: "current" }]);
  });

  it("says where a provider belongs and where mail content goes", () => {
    expect(providerScope({ organizationId: null }, () => undefined)).toBe("Every organisation");
    expect(providerScope({ organizationId: "o1" }, (id) => (id === "o1" ? "Example Trading Ltd" : undefined))).toBe("Example Trading Ltd");
    expect(privacyText(null)).toMatch(/off/);
    expect(privacyText({ label: "Anthropic (Claude)", name: "Company Claude", selfHosted: false })).toContain("sent to Anthropic (Claude)");
    expect(privacyText({ label: "Self-hosted", name: "Office Ollama", selfHosted: true })).toContain("nowhere else");
  });

  it("lists the last twelve months, newest first", () => {
    const months = monthOptions(new Date("2026-02-15T12:00:00Z"));
    expect(months).toHaveLength(12);
    expect(months[0]).toEqual({ value: "2026-02", label: "February 2026" });
    expect(months[1]?.value).toBe("2026-01");
    expect(months[2]?.value).toBe("2025-12");
  });

  it("checks the provider form", () => {
    expect(checkProviderForm({ kind: "anthropic", name: "", apiKey: "", baseUrl: "" }, anthropic, false)).toEqual({
      name: "Enter a name so you can tell providers apart.",
      apiKey: "Enter the API key from Anthropic (Claude).",
    });
    // Editing: an empty key keeps the one already saved.
    expect(checkProviderForm({ kind: "anthropic", name: "Claude", apiKey: "", baseUrl: "" }, anthropic, true)).toEqual({});
    expect(checkProviderForm({ kind: "openai_compatible", name: "Office", apiKey: "", baseUrl: "ollama:11434" }, selfHosted, false).baseUrl).toMatch(/https:\/\//);
    expect(checkProviderForm({ kind: "openai_compatible", name: "Office", apiKey: "", baseUrl: "http://192.168.1.10:11434/v1" }, selfHosted, false)).toEqual({});
    expect(checkProviderForm({ kind: "", name: "x", apiKey: "", baseUrl: "" }, undefined, false).kind).toBeTruthy();
  });

  it("describes a key without showing it", () => {
    expect(keyLabel({ keySet: true, keyLast4: "1234" })).toBe("Set, ends in 1234");
    expect(keyLabel({ keySet: true, keyLast4: null })).toBe("Set");
    expect(keyLabel({ keySet: false, keyLast4: null })).toBe("No key");
  });
});
