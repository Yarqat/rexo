import { describe, expect, it } from "vitest";
import {
  abProblem,
  aheadBasis,
  chooseHoursProblem,
  conditionProblem,
  deadlineLine,
  defaultCondition,
  describeCondition,
  describeRule,
  segmentProblem,
  splitSummary,
  testGroupSize,
  valueKind,
  withOp,
} from "./campaign-segments";

describe("segment conditions in the panel", () => {
  it("start each field with a sensible comparison and value", () => {
    expect(defaultCondition("email")).toEqual({ field: "email", op: "is", value: "" });
    expect(defaultCondition("field", ["company", "plan"])).toEqual({ field: "field", op: "is", key: "company", value: "" });
    expect(defaultCondition("source")).toEqual({ field: "source", op: "is", value: "form" });
    expect(defaultCondition("clicked")).toEqual({ field: "clicked", op: "in_last_days", value: "30" });
    expect(defaultCondition("inactive")).toEqual({ field: "inactive", op: "last_campaigns", value: "5" });
  });

  it("know what kind of value each comparison needs", () => {
    expect(valueKind({ field: "name", op: "is_empty" })).toBe("none");
    expect(valueKind({ field: "joined", op: "before" })).toBe("date");
    expect(valueKind({ field: "joined", op: "in_last_days" })).toBe("days");
    expect(valueKind({ field: "check", op: "is_not" })).toBe("check");
    // Switching from a date to "in the last" resets the value to a number of days.
    expect(withOp({ field: "joined", op: "before", value: "2026-01-01" }, "in_last_days")).toEqual({ field: "joined", op: "in_last_days", value: "30" });
    expect(withOp({ field: "name", op: "is", value: "Ana" }, "contains")).toEqual({ field: "name", op: "contains", value: "Ana" });
  });

  it("catch unfinished conditions before asking the server", () => {
    expect(conditionProblem({ field: "email", op: "is", value: " " })).toBe("Enter the text to compare with.");
    expect(conditionProblem({ field: "field", op: "is", key: "", value: "x" })).toBe("Choose the merge field to look at.");
    expect(conditionProblem({ field: "joined", op: "after", value: "" })).toBe("Enter a date.");
    expect(conditionProblem({ field: "opened", op: "in_last_days", value: "0" })).toMatch(/1 to 3650/);
    expect(conditionProblem({ field: "inactive", op: "last_campaigns", value: "99" })).toMatch(/1 to 50/);
    expect(conditionProblem({ field: "name", op: "is_not_empty" })).toBeNull();
    expect(segmentProblem("", [])).toEqual({ name: "Give the segment a name.", conditions: "Add at least one condition." });
    expect(segmentProblem("Fans", [{ field: "email", op: "is", value: "a@b.co" }, { field: "domain", op: "is", value: "" }])).toEqual({
      conditions: "Condition 2: Enter the domain, such as example.com.",
    });
  });

  it("describe conditions in plain words", () => {
    expect(describeCondition({ field: "domain", op: "is", value: "gmail.com" })).toBe("Email domain is gmail.com");
    expect(describeCondition({ field: "field", op: "is_empty", key: "company" })).toBe("company is empty");
    expect(describeCondition({ field: "source", op: "is_not", value: "manual" })).toBe("How they joined is not added by hand");
    expect(describeCondition({ field: "clicked", op: "in_last_days", value: "1" })).toBe("Clicked a campaign in the last 1 day");
    expect(describeCondition({ field: "inactive", op: "last_campaigns", value: "5" })).toBe("No opens or clicks in the last 5 campaigns sent to them");
    expect(
      describeRule("any", [
        { field: "check", op: "is", value: "unchecked" },
        { field: "joined", op: "after", value: "2026-05-01" },
      ]),
    ).toBe("Address check is not checked, or date joined after 2026-05-01");
  });
});

describe("subject-line tests in the panel", () => {
  const input = { variants: [{ subject: "A" }, { subject: "B" }], testPercent: 20, waitHours: 4, winnerBy: "clicks" as const };

  it("size the test group like the server", () => {
    expect(testGroupSize(312, 20, 2, "clicks")).toBe(62);
    expect(testGroupSize(5, 10, 4, "manual")).toBe(4);
    expect(testGroupSize(90, 20, 3, "split")).toBe(90);
    expect(splitSummary(312, input)).toBe("If it were sent now, 62 people would get the test (31 per subject) and the other 250 would get the winner after 4 hours.");
    expect(splitSummary(10, { ...input, variants: [{ subject: "A" }, { subject: "B" }, { subject: "C" }], winnerBy: "manual", chooseHours: null })).toBe(
      "If it were sent now, 3 people would get the test (1 per subject) and the other 7 would get the one you choose.",
    );
    expect(splitSummary(10, { ...input, winnerBy: "manual" })).toBe(
      "If it were sent now, 2 people would get the test (1 per subject) and the other 8 would get the one you choose, or the one that is ahead if you haven't chosen after 24 hours.",
    );
    expect(splitSummary(10, { ...input, winnerBy: "manual", chooseHours: 1 })).toMatch(/after 1 hour\.$/);
    expect(splitSummary(7, { ...input, winnerBy: "split" })).toBe("Everyone gets one of the 2 subjects: 3 or 4 people each.");
  });

  it("ask for the tracking the winner needs", () => {
    expect(abProblem(input, false, false)).toMatch(/Count link clicks/);
    expect(abProblem({ ...input, winnerBy: "opens" }, true, false)).toMatch(/Estimate opens/);
    expect(abProblem(input, true, false)).toBeNull();
    expect(abProblem({ ...input, variants: [{ subject: "A" }, { subject: "" }] }, true, true)).toBe("Write subject B.");
    expect(abProblem({ ...input, variants: [{ subject: "A" }, { subject: "A " }] }, true, true)).toMatch(/same as an earlier one/);
    expect(abProblem({ ...input, variants: [{ subject: "A" }] }, true, true)).toBe("Test 2 to 4 subject lines.");
  });

  it("check the deadline for choosing and say what decides the subject that is ahead", () => {
    expect(chooseHoursProblem(null)).toBeNull();
    expect(chooseHoursProblem(undefined)).toBeNull();
    expect(chooseHoursProblem(1)).toBeNull();
    expect(chooseHoursProblem(168)).toBeNull();
    for (const bad of [0, 169, 2.5, Number.NaN]) expect(chooseHoursProblem(bad)).toMatch(/1 to 168 hours/);
    expect(aheadBasis(true, true)).toMatch(/clicks by people/);
    expect(aheadBasis(false, true)).toMatch(/opens/);
    expect(aheadBasis(false, false)).toMatch(/bounces and spam reports/);
  });

  it("say when Rexo sends the subject that is ahead", () => {
    const now = new Date("2026-12-18T09:00:00Z");
    expect(deadlineLine("B", "2026-12-18T14:00:00Z", now, false, "UTC")).toBe("Rexo will send subject B at 14:00 unless you choose.");
    expect(deadlineLine("A", "2026-12-19T08:30:00Z", now, false, "UTC")).toBe("Rexo will send subject A on 19 December at 08:30 unless you choose.");
    // In the reader's own time zone.
    expect(deadlineLine("B", "2026-12-18T14:00:00Z", now, false, "Europe/Berlin")).toBe("Rexo will send subject B at 15:00 unless you choose.");
    expect(deadlineLine("C", "2026-12-18T14:00:00Z", now, true, "UTC")).toBe(
      "Rexo will send subject C at 14:00 unless you choose. The campaign is paused, so this moves later by the time it stays paused.",
    );
  });
});
