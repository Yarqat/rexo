import { describe, expect, it } from "vitest";
import { addressFromHash } from "@/lib/client/login-hint";

describe("address from the sign-in link's fragment", () => {
  it("reads the address the admin panel puts there", () => {
    expect(addressFromHash("#address=hana%40example.org")).toBe("hana@example.org");
    expect(addressFromHash("address=hana@example.org")).toBe("hana@example.org");
  });

  it("keeps a plus sign as a plus", () => {
    expect(addressFromHash(`#address=${encodeURIComponent("hana+news@example.org")}`)).toBe("hana+news@example.org");
    expect(addressFromHash("#address=hana+news@example.org")).toBe("hana+news@example.org");
  });

  it("finds it among other fragment parts", () => {
    expect(addressFromHash("#x=1&address=omar%40example.org&y=2")).toBe("omar@example.org");
  });

  it("accepts only a valid address", () => {
    expect(addressFromHash("")).toBeNull();
    expect(addressFromHash("#")).toBeNull();
    expect(addressFromHash("#address=")).toBeNull();
    expect(addressFromHash("#address=hana")).toBeNull();
    expect(addressFromHash("#address=hana%40example")).toBeNull();
    expect(addressFromHash("#address=two%20words%40example.org")).toBeNull();
    expect(addressFromHash("#address=%3Cscript%3E%40example.org")).toBeNull();
    expect(addressFromHash(`#address=${"a".repeat(65)}%40example.org`)).toBeNull();
    expect(addressFromHash("#addressee=hana%40example.org")).toBeNull();
  });

  it("ignores a fragment that is not valid percent-encoding", () => {
    expect(addressFromHash("#address=%E0%A4%A")).toBeNull();
  });
});
