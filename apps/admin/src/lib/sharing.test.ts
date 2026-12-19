import { describe, expect, it } from "vitest";
import { checkOptionalAddressList, checkSenderList, describeRights, hasAnyRight, NO_RIGHTS, parseSenderList, senderPolicyLabel, setRight } from "./sharing";

describe("rights", () => {
  it("turns reading on with organising, and organising off without reading", () => {
    const write = setRight(NO_RIGHTS, "write", true);
    expect(write).toMatchObject({ read: true, write: true });
    const noRead = setRight(write, "read", false);
    expect(noRead).toMatchObject({ read: false, write: false });
    expect(setRight(NO_RIGHTS, "sendAs", true)).toEqual({ ...NO_RIGHTS, sendAs: true });
  });

  it("describes a combination in a short line", () => {
    expect(describeRights(NO_RIGHTS)).toBe("No access");
    expect(describeRights({ ...NO_RIGHTS, read: true })).toBe("Read");
    expect(describeRights({ read: true, write: true, sendAs: true, sendOnBehalf: false })).toBe("Read and organise, send as");
    expect(describeRights({ ...NO_RIGHTS, sendOnBehalf: true })).toBe("Send on behalf");
    expect(hasAnyRight(NO_RIGHTS)).toBe(false);
    expect(hasAnyRight({ ...NO_RIGHTS, sendAs: true })).toBe(true);
  });
});

describe("group sender lists", () => {
  it("accepts addresses and @domain entries, without duplicates", () => {
    expect(parseSenderList("Boss@Example.com, @partner.example\n@partner.example")).toEqual(["boss@example.com", "@partner.example"]);
    expect(checkSenderList("boss@example.com @partner.example", true)).toBeNull();
  });

  it("explains what is wrong", () => {
    expect(checkSenderList("", true)).toMatch(/at least one/);
    expect(checkSenderList("", false)).toBeNull();
    expect(checkSenderList("@not a domain", true)).toMatch(/not a full email address|not a valid domain/);
    expect(checkSenderList("@localhost", true)).toMatch(/not a valid domain/);
    expect(checkSenderList("bob", true)).toMatch(/not a full email address/);
    expect(checkOptionalAddressList("")).toBeNull();
    expect(checkOptionalAddressList("hana@example.org nope")).toMatch(/"nope"/);
  });

  it("names each policy in plain words", () => {
    expect(senderPolicyLabel("members")).toBe("Members only");
    expect(senderPolicyLabel("anyone")).toBe("Anyone");
  });
});
