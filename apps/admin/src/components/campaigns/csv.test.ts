import { describe, expect, it } from "vitest";
import { batches, detectDelimiter, fieldName, parseCsv, readSubscriberFile, splitTags } from "./csv";

describe("subscriber files", () => {
  it("parses quotes, doubled quotes and line breaks inside quotes", () => {
    expect(parseCsv('a,"b, c","say ""hi"""\r\n"line\nbreak",x,\n', ",")).toEqual([
      ["a", "b, c", 'say "hi"'],
      ["line\nbreak", "x", ""],
    ]);
  });

  it("detects the delimiter spreadsheets use", () => {
    expect(detectDelimiter("email;name\nx;y")).toBe(";");
    expect(detectDelimiter("email\tname")).toBe("\t");
    expect(detectDelimiter("email")).toBe(",");
  });

  it("finds the email and name columns and turns the rest into merge fields", () => {
    const file = readSubscriberFile("﻿E-mail,First Name,Last Name,Company Name,Email\nana@example.com,Ana,Lopez,Example Ltd,dup\nben@example.com,,,,\n");
    expect(file.problem).toBeNull();
    expect(file.rows).toEqual([
      { email: "ana@example.com", name: "Ana Lopez", fields: { last_name: "Lopez", company_name: "Example Ltd" } },
      { email: "ben@example.com" },
    ]);
    expect(file.fieldColumns.map((c) => c.field)).toEqual(["last_name", "company_name"]);
  });

  it("reads a tags column as comma-separated tags, not as a merge field", () => {
    const file = readSubscriberFile('email,Tags,plan\nana@example.com,"vip, customer ,VIP",pro\nben@example.com,,free\n');
    expect(file.tagsColumn).toBe(1);
    expect(file.fieldColumns.map((c) => c.field)).toEqual(["plan"]);
    expect(file.rows).toEqual([
      { email: "ana@example.com", fields: { plan: "pro" }, tags: ["vip", "customer"] },
      { email: "ben@example.com", fields: { plan: "free" } },
    ]);
    expect(splitTags("a; b | c,, " + "x".repeat(60))).toEqual(["a", "b", "c", "x".repeat(50)]);
  });

  it("reads a time zone column instead of making it a merge field", () => {
    const file = readSubscriberFile("email,Time zone,plan\nana@example.com,Europe/Berlin,pro\nben@example.com,,free\n");
    expect(file.timeZoneColumn).toBe(1);
    expect(file.rows).toEqual([
      { email: "ana@example.com", fields: { plan: "pro" }, timeZone: "Europe/Berlin" },
      { email: "ben@example.com", fields: { plan: "free" } },
    ]);
    expect(file.fieldColumns.map((c) => c.field)).toEqual(["plan"]);
  });

  it("explains a file it cannot use", () => {
    expect(readSubscriberFile("").problem).toMatch(/empty/);
    expect(readSubscriberFile("name,phone\nAna,1").problem).toMatch(/email/);
    expect(readSubscriberFile("email\n").problem).toMatch(/no people/);
  });

  it("makes safe field names and batches", () => {
    expect(fieldName(" Company Name ")).toBe("company_name");
    expect(fieldName("2nd phone")).toBe("nd_phone");
    expect(fieldName("!!!")).toBeNull();
    expect(batches([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
  });
});
