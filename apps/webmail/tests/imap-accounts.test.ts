import { afterEach, describe, expect, it, vi } from "vitest";

/*
 * Each signed-in mailbox has its own IMAP connections, opened with its own
 * credentials, and a connection is never used for another mailbox. ImapFlow
 * is a stand-in that remembers who it signed in as.
 */

const opened = vi.hoisted(() => [] as { user: string; pass: string; closed: boolean }[]);
vi.mock("imapflow", () => ({
  ImapFlow: class {
    readonly auth: { user: string; pass: string; closed: boolean };
    usable = false;
    constructor(options: { auth: { user: string; pass: string } }) {
      this.auth = { ...options.auth, closed: false };
      opened.push(this.auth);
    }
    on() {}
    async connect() {
      this.usable = true;
    }
    async logout() {
      this.usable = false;
      this.auth.closed = true;
    }
    close() {
      this.usable = false;
      this.auth.closed = true;
    }
  },
}));

const { closeImapSession, withImap } = await import("@/lib/server/imap");

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const hana = { id: "A".repeat(43), address: "hana@example.org", password: "hana-pw" };
const lukas = { id: "B".repeat(43), address: "lukas@example.org", password: "lukas-pw" };

afterEach(async () => {
  await closeImapSession(hana.id);
  await closeImapSession(lukas.id);
  opened.length = 0;
});

describe("IMAP connections with several mailboxes signed in", () => {
  it("are opened with each mailbox's own credentials and never shared", async () => {
    const seen: string[] = [];
    await Promise.all(
      Array.from({ length: 30 }, (_, i) => {
        const session = i % 2 === 0 ? hana : lukas;
        return withImap(session, async (client) => {
          const auth = (client as unknown as { auth: { user: string; pass: string } }).auth;
          if (auth.user !== session.address || auth.pass !== session.password) seen.push(`${session.address} used ${auth.user}`);
          await sleep(2);
        });
      }),
    );
    expect(seen).toEqual([]);
    expect(new Set(opened.map((o) => `${o.user}:${o.pass}`))).toEqual(new Set(["hana@example.org:hana-pw", "lukas@example.org:lukas-pw"]));
  });

  it("signing out of one mailbox closes only that mailbox's connections", async () => {
    await withImap(hana, async () => {});
    await withImap(lukas, async () => {});
    await closeImapSession(hana.id);
    expect(opened.find((o) => o.user === hana.address)?.closed).toBe(true);
    expect(opened.find((o) => o.user === lukas.address)?.closed).toBe(false);
    // Lukas's next request reuses his open connection; nothing new is opened as Hana.
    await withImap(lukas, async () => {});
    expect(opened.filter((o) => o.user === hana.address)).toHaveLength(1);
  });
});
