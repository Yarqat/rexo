import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { REPLY_PALETTE } from "@/components/mail-rules/designer/blocks";
import { EmailDesigner } from "@/components/mail-rules/designer/designer";
import { emptyReplyDesign } from "@/components/mail-rules/designer/email-design";
import { REPLY_STARTERS } from "@/components/mail-rules/designer/starters";
import { VacationForm } from "@/components/mail-rules/vacation-form";
import { DEFAULT_VACATION, type MailRulesState } from "@/lib/shared/mail-rules";

const STATE: MailRulesState = {
  address: "hana@example.org",
  rules: [],
  vacation: { ...DEFAULT_VACATION, enabled: true, message: "Away." },
  forwardingAllowed: false,
  aliases: [],
  active: true,
  modifiedElsewhere: false,
  otherScripts: [],
  contactsCount: 0,
};

const render = (state: MailRulesState) => renderToStaticMarkup(createElement(VacationForm, { state, onSaved: () => {} }));

describe("the automatic reply form", () => {
  it("offers plain text or designed, with plain text chosen for an existing reply", () => {
    const html = render(STATE);
    expect(html).toContain('role="radiogroup"');
    expect(html).toMatch(/role="radio" aria-checked="true"[^>]*>.*?Plain text/);
    expect(html).toMatch(/role="radio" aria-checked="false"[^>]*>.*?Designed/);
    expect(html).toContain("Away.</textarea>");
    expect(html).not.toContain("Open the designer");
  });

  it("shows a preview of the design and the designer button for a designed reply, and no plain message field", () => {
    const html = render({ ...STATE, vacation: { ...STATE.vacation, format: "designed", design: emptyReplyDesign() } });
    expect(html).toMatch(/role="radio" aria-checked="true"[^>]*>.*?Designed/);
    expect(html).toContain("Open the designer");
    expect(html).toContain('title="Preview of the automatic reply"');
    expect(html).toContain("text version made from the design");
    expect(html).not.toContain("<textarea");
  });
});

describe("the designer for automatic replies", () => {
  const designer = renderToStaticMarkup(createElement(EmailDesigner, { kind: "reply", value: emptyReplyDesign(), onChange: () => {}, title: "Design the automatic reply" }));

  it("offers a signature block and no campaign footer, HTML block or merge fields", () => {
    expect(REPLY_PALETTE).toContain("signature");
    expect(REPLY_PALETTE).not.toContain("html");
    expect(REPLY_PALETTE).not.toContain("footer");
    expect(designer).toContain('aria-label="Add signature block"');
    expect(designer).not.toContain('aria-label="Add html block"');
    expect(designer).not.toContain("always included");
    expect(designer).not.toContain("Merge field");
  });

  it("has a phone and desktop preview and layouts made for replies", () => {
    expect(designer).toContain('aria-label="Phone"');
    expect(designer).toContain('aria-label="Desktop"');
    for (const s of REPLY_STARTERS) {
      expect(designer).toContain(s.name);
      expect(s.build(() => Math.random().toString(36).slice(2, 10)).blocks.some((b) => b.type === "footer")).toBe(false);
    }
  });
});
