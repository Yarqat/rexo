import { describe, expect, it } from "vitest";
import {
  formatExcludeText,
  formatMapText,
  formatTime,
  parseExcludeText,
  parseMapText,
  parseTime,
  progressPercent,
  progressText,
  storageChoice,
  STORAGE_CHOICES,
} from "./migration-backup";

describe("folder rules as text", () => {
  it("round-trips skip lists and mappings", () => {
    expect(parseExcludeText(" \\All \n\n[Gmail]/Important\n")).toEqual(["\\All", "[Gmail]/Important"]);
    expect(formatExcludeText(["a", "b"])).toBe("a\nb");
    const text = "[Gmail]/Sent Mail -> Sent\n\nDeleted Items->Trash";
    expect(parseMapText(text)).toEqual({ mappings: [{ from: "[Gmail]/Sent Mail", to: "Sent" }, { from: "Deleted Items", to: "Trash" }], badLine: null });
    expect(formatMapText([{ from: "A", to: "B" }])).toBe("A -> B");
  });

  it("names the first line that is not a mapping", () => {
    expect(parseMapText("A -> B\nnot a mapping\nC ->").badLine).toBe(2);
    expect(parseMapText("-> B").badLine).toBe(1);
  });
});

describe("progress", () => {
  it("describes a running copy and a finished one", () => {
    expect(progressText({ status: "running", copiedMessages: 1200, sourceMessages: 5000, totalCopied: 0 })).toBe("1,200 copied so far, of about 5,000 at the old provider");
    expect(progressText({ status: "running", copiedMessages: 3, sourceMessages: null, totalCopied: 0 })).toBe("3 copied so far");
    expect(progressText({ status: "synced", copiedMessages: 0, sourceMessages: 5, totalCopied: 0 })).toBe("Nothing copied yet");
    expect(progressText({ status: "finished", copiedMessages: 2, sourceMessages: 5, totalCopied: 4321 })).toBe("4,321 copied in total");
    expect(progressPercent({ copiedMessages: 50, sourceMessages: 100 })).toBe(50);
    expect(progressPercent({ copiedMessages: 500, sourceMessages: 100 })).toBe(99);
    expect(progressPercent({ copiedMessages: 5, sourceMessages: null })).toBeNull();
  });
});

describe("storage choices and times", () => {
  it("builds the address for services that have one per region", () => {
    expect(storageChoice("aws").endpointFor?.("eu-west-1")).toBe("s3.eu-west-1.amazonaws.com");
    expect(storageChoice("b2").endpointFor?.("us-west-004")).toBe("s3.us-west-004.backblazeb2.com");
    expect(storageChoice("wasabi").endpointFor?.("eu-central-1")).toBe("s3.eu-central-1.wasabisys.com");
    expect(storageChoice("r2").endpointFor).toBeNull();
    expect(storageChoice("nope").id).toBe("aws");
    expect(STORAGE_CHOICES.map((c) => c.id)).toEqual(["aws", "b2", "wasabi", "r2", "minio", "s3", "sftp"]);
  });

  it("reads and writes times", () => {
    expect(formatTime(2, 5)).toBe("02:05");
    expect(parseTime("23:59")).toEqual({ hour: 23, minute: 59 });
    expect(parseTime("24:00")).toBeNull();
    expect(parseTime("2:3")).toBeNull();
  });
});
