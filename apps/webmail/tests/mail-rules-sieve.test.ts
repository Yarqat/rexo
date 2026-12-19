import { describe, expect, it } from "vitest";
import { HttpError } from "@/lib/server/errors";
import {
  EMPTY_DATA,
  generateScript,
  NO_REPLY_PATTERNS,
  parseScript,
  type ScriptData,
  sieveString,
  toWire,
  validateRules,
  validateVacation,
} from "@/lib/server/mail-rules/sieve";
import type { FilterRule, VacationSettings } from "@/lib/shared/mail-rules";

const VACATION: VacationSettings = {
  enabled: true,
  startDate: "2026-12-20",
  endDate: "2027-01-04",
  startZone: "+0100",
  endZone: "+0100",
  subject: 'Away until 4 January "back soon"',
  message: "Hello,\n\nI am away until 4 January.\nFor urgent matters write to office@example.org.\n\nHana",
  days: 7,
  onlyContacts: false,
};

const RULES: FilterRule[] = [
  {
    id: "news",
    name: "Newsletters",
    enabled: true,
    match: "any",
    conditions: [
      { field: "header", name: "List-Id", match: "contains", value: "news.example.com" },
      { field: "from", match: "is", value: "letters@example.com" },
    ],
    actions: [{ type: "move", folder: "Newsletters/2026" }, { type: "markRead" }, { type: "stop" }],
  },
  {
    id: "big",
    name: "Large files",
    enabled: true,
    match: "all",
    conditions: [
      { field: "size", comparison: "over", kb: 5120 },
      { field: "attachment" },
      { field: "subject", match: "notContains", value: "invoice" },
    ],
    actions: [{ type: "flag" }, { type: "forward", to: "archive@example.net", keepCopy: true }],
  },
  {
    id: "off",
    name: "Paused rule",
    enabled: false,
    match: "all",
    conditions: [{ field: "to", match: "contains", value: "old-list@example.org" }],
    actions: [{ type: "discard" }],
  },
];

const DATA: ScriptData = {
  v: 1,
  rules: RULES,
  vacation: VACATION,
  includes: ["roundcube"],
  contacts: [],
  addresses: ["sales@example.org"],
};

/** Strings closed, brackets and braces balanced, every command ended: enough to catch a broken generator. */
function checkStructure(script: string): void {
  const stack: string[] = [];
  let i = 0;
  while (i < script.length) {
    const c = script[i]!;
    if (c === "#") {
      i = script.indexOf("\n", i);
      if (i === -1) break;
      continue;
    }
    if (c === '"') {
      i += 1;
      while (script[i] !== '"') {
        if (i >= script.length) throw new Error("unclosed string");
        i += script[i] === "\\" ? 2 : 1;
      }
      i += 1;
      continue;
    }
    if ("([{".includes(c)) stack.push(c);
    if (")]}".includes(c)) {
      const open = stack.pop();
      if (`${open}${c}` !== "()" && `${open}${c}` !== "[]" && `${open}${c}` !== "{}") throw new Error(`unbalanced ${c} at ${i}`);
    }
    i += 1;
  }
  expect(stack).toEqual([]);
}

describe("the managed Sieve script", () => {
  it("round-trips: reading a generated script gives back exactly the same settings", () => {
    const script = generateScript(DATA);
    const parsed = parseScript(script);
    expect(parsed.modified).toBe(false);
    expect(parsed.data).toEqual(DATA);
    // And generating again gives the same bytes, so saving twice changes nothing.
    expect(generateScript(parsed.data!)).toBe(script);
  });

  it("still reads its own script after the server stored it with CRLF line ends", () => {
    const parsed = parseScript(toWire(generateScript(DATA)));
    expect(parsed.data).toEqual(DATA);
    expect(parsed.modified).toBe(false);
  });

  it("writes well-formed Sieve that asks only for the extensions it uses", () => {
    const script = generateScript(DATA);
    checkStructure(script);
    const require = /^require \[(.*)\];$/m.exec(script)?.[1];
    expect(require).toBe('"copy", "date", "envelope", "fileinto", "imap4flags", "include", "mailbox", "mime", "relational", "vacation"');
    const plain = generateScript({ ...EMPTY_DATA, rules: [{ ...RULES[0]!, actions: [{ type: "discard" }] }] });
    expect(plain).not.toMatch(/^require/m);
  });

  it("turns each condition and action into the expected Sieve", () => {
    const script = generateScript(DATA);
    expect(script).toContain('if anyof (header :contains "List-Id" "news.example.com",\n    address :is "from" "letters@example.com") {');
    // Flags come before filing, so the filed copy is already marked read.
    expect(script).toContain('  addflag "\\\\Seen";\n  fileinto :create "Newsletters/2026";\n  stop;');
    expect(script).toContain('size :over 5120K');
    expect(script).toContain('header :mime :anychild :contains "Content-Disposition" "attachment"');
    expect(script).toContain('not header :contains "subject" "invoice"');
    expect(script).toContain('redirect :copy "archive@example.net";');
    expect(script).toContain('include :personal :optional "roundcube";');
  });

  it("leaves paused filters out of the code but keeps them in the settings", () => {
    const script = generateScript(DATA);
    const code = script.split("\n").filter((l) => !l.startsWith("#")).join("\n");
    expect(code).not.toContain("old-list@example.org");
    expect(code).not.toContain("discard;");
    expect(script).not.toContain("# Filter: Paused rule");
    expect(parseScript(script).data?.rules[2]).toMatchObject({ id: "off", enabled: false });
  });

  it("escapes quotes and backslashes in everything a person types", () => {
    expect(sieveString('say "hi" \\ bye')).toBe('"say \\"hi\\" \\\\ bye"');
    const tricky: ScriptData = {
      ...EMPTY_DATA,
      rules: [
        {
          id: "x",
          name: 'Quote " and back\\slash',
          enabled: true,
          match: "all",
          conditions: [{ field: "subject", match: "contains", value: '"; discard; if true { "' }],
          actions: [{ type: "move", folder: 'Odd "folder"' }],
        },
      ],
    };
    const script = generateScript(tricky);
    checkStructure(script);
    expect(script).not.toMatch(/^\s*discard;/m);
    expect(parseScript(script).data).toEqual(tricky);
  });

  it("notices when someone changed the script in another app", () => {
    const script = generateScript(DATA);
    expect(parseScript(script.replace("stop;", "keep;")).modified).toBe(true);
    expect(parseScript(script.replace('"rexo-mail-rules"', "x")).modified).toBe(false);
    // A script webmail did not write at all.
    expect(parseScript('require "fileinto";\nfileinto "Mine";\n')).toEqual({ data: null, modified: true });
    expect(parseScript("")).toEqual({ data: null, modified: false });
    // A damaged settings line is not trusted.
    expect(parseScript(script.replace(/"days":7/, '"days":"seven"')).data).toBeNull();
  });
});

describe("the automatic reply", () => {
  it("replies within the chosen days, in the person's time zone, once per sender per period", () => {
    const script = generateScript(DATA);
    expect(script).toContain('currentdate :zone "+0100" :value "ge" "date" "2026-12-20"');
    expect(script).toContain('currentdate :zone "+0100" :value "le" "date" "2027-01-04"');
    expect(script).toContain(':days 7 :subject "Away until 4 January \\"back soon\\"" :addresses "sales@example.org"');
    expect(script).toContain('"Hello,\n\nI am away until 4 January.');
  });

  it("never answers no-reply senders, by envelope or by From", () => {
    const script = generateScript(DATA);
    for (const pattern of ["noreply*", "no-reply*", "donotreply*", "mailer-daemon"]) expect(NO_REPLY_PATTERNS).toContain(pattern);
    expect(script).toMatch(/not envelope :localpart :matches "from" \["noreply\*"/);
    expect(script).toMatch(/not address :localpart :matches "from" \["noreply\*"/);
  });

  it("comes before the filters, so a filter that files a message does not stop the reply", () => {
    const script = generateScript(DATA);
    expect(script.indexOf("vacation :days")).toBeLessThan(script.indexOf("# Filter: Newsletters"));
  });

  it("answers only listed people when asked to, and nobody when the list is empty", () => {
    const withList = generateScript({ ...DATA, vacation: { ...VACATION, onlyContacts: true }, contacts: ["ann@example.com", "bo@example.net"] });
    expect(withList).toContain('address :is "from" ["ann@example.com", "bo@example.net"]');
    const empty = generateScript({ ...DATA, vacation: { ...VACATION, onlyContacts: true }, contacts: [] });
    expect(empty).toMatch(/,\n\s+false\) \{/);
    checkStructure(empty);
  });

  it("has no date tests without dates, and no subject when none was given", () => {
    const script = generateScript({ ...DATA, vacation: { ...VACATION, startDate: null, endDate: null, subject: "" }, addresses: [] });
    expect(script).not.toContain("currentdate");
    expect(script).toContain("vacation :days 7\n");
    expect(script).not.toMatch(/"date"/);
  });

  it("is left out entirely while switched off", () => {
    const script = generateScript({ ...DATA, vacation: { ...VACATION, enabled: false } });
    expect(script).not.toContain("vacation :days");
    expect(parseScript(script).data?.vacation.enabled).toBe(false);
  });
});

describe("checking what the browser sends", () => {
  const fields = (fn: () => unknown): Record<string, string> => {
    try {
      fn();
    } catch (err) {
      expect(err).toBeInstanceOf(HttpError);
      return (err as HttpError).fields ?? {};
    }
    throw new Error("expected a validation error");
  };

  it("accepts good filters and fills in missing ids", () => {
    const rules = validateRules([{ ...RULES[0], id: undefined }], { forwardingAllowed: false });
    expect(rules[0]!.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(rules[0]!.conditions).toEqual(RULES[0]!.conditions);
  });

  it("refuses forwarding when the organisation does not allow it, except in a paused filter", () => {
    expect(Object.keys(fields(() => validateRules([RULES[1]], { forwardingAllowed: false })))).toEqual(["rules.0.actions"]);
    expect(validateRules([{ ...RULES[1]!, enabled: false }], { forwardingAllowed: false })).toHaveLength(1);
    expect(validateRules([RULES[1]], { forwardingAllowed: true })).toHaveLength(1);
  });

  it("refuses broken conditions and actions with a message for the right field", () => {
    const base = RULES[0]!;
    expect(fields(() => validateRules([{ ...base, conditions: [] }], { forwardingAllowed: true }))).toHaveProperty(["rules.0.conditions"]);
    expect(fields(() => validateRules([{ ...base, actions: [] }], { forwardingAllowed: true }))).toHaveProperty(["rules.0.actions"]);
    expect(fields(() => validateRules([{ ...base, conditions: [{ field: "header", name: "Bad Name:", match: "is", value: "x" }] }], { forwardingAllowed: true }))).toHaveProperty(["rules.0.conditions.0"]);
    expect(fields(() => validateRules([{ ...base, conditions: [{ field: "subject", match: "is", value: "two\nlines" }] }], { forwardingAllowed: true }))).toHaveProperty(["rules.0.conditions.0"]);
    expect(fields(() => validateRules([{ ...base, conditions: [{ field: "size", comparison: "over", kb: 0 }] }], { forwardingAllowed: true }))).toHaveProperty(["rules.0.conditions.0"]);
    expect(fields(() => validateRules([{ ...base, actions: [{ type: "forward", to: "not an address", keepCopy: true }] }], { forwardingAllowed: true }))).toHaveProperty(["rules.0.actions.0"]);
    expect(fields(() => validateRules([{ ...base, actions: [{ type: "stop" }, { type: "stop" }] }], { forwardingAllowed: true }))).toHaveProperty(["rules.0.actions"]);
    expect(fields(() => validateRules([{ ...base, actions: [{ type: "reject" }] }], { forwardingAllowed: true }))).toHaveProperty(["rules.0.actions.0"]);
  });

  it("limits forwarding to the number of redirects Dovecot allows in one delivery", () => {
    const forward = (n: number): FilterRule => ({ ...RULES[1]!, id: `f${n}`, actions: [{ type: "forward", to: `p${n}@example.net`, keepCopy: true }] });
    expect(validateRules([1, 2, 3, 4].map(forward), { forwardingAllowed: true })).toHaveLength(4);
    expect(fields(() => validateRules([1, 2, 3, 4, 5].map(forward), { forwardingAllowed: true }))).toHaveProperty(["rules"]);
  });

  it("checks the automatic reply", () => {
    expect(validateVacation(VACATION)).toEqual(VACATION);
    expect(fields(() => validateVacation({ ...VACATION, message: "" }))).toHaveProperty(["message"]);
    expect(validateVacation({ ...VACATION, enabled: false, message: "" }).enabled).toBe(false);
    expect(fields(() => validateVacation({ ...VACATION, endDate: "2026-12-01" }))).toHaveProperty(["endDate"]);
    expect(fields(() => validateVacation({ ...VACATION, startDate: "2026-02-30" }))).toHaveProperty(["startDate"]);
    expect(fields(() => validateVacation({ ...VACATION, days: 0 }))).toHaveProperty(["days"]);
    expect(fields(() => validateVacation({ ...VACATION, days: 31 }))).toHaveProperty(["days"]);
    expect(fields(() => validateVacation({ ...VACATION, subject: "a\nb" }))).toHaveProperty(["subject"]);
    // An odd time zone falls back to UTC instead of reaching the script.
    expect(validateVacation({ ...VACATION, startZone: '+01"00' }).startZone).toBe("+0000");
  });
});
