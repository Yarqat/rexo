import fs from "node:fs/promises";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { SMTPServer } from "smtp-server";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { ComposePayload, Settings } from "@/lib/shared/types";
import { buildMessage, DRAFT_HEADER, parseDraftHeader, sendMessage } from "@/lib/server/compose";
import { HttpError } from "@/lib/server/errors";
import { imageProxyUrl, isValidImageSignature } from "@/lib/server/message-view";
import { readHeader } from "@/lib/server/mime";
import { listIdentities, resolveIdentity } from "@/lib/server/sharing";
import type { Identity } from "@/lib/shared/sharing";
import { deleteUpload, getUpload, readUpload, saveUploadBuffer, saveUploadStream } from "@/lib/server/uploads";
import { TEST_SECRET } from "./helpers/redis";

const session = { address: "hana@example.org", password: "correct-password" };
const settings: Settings = { displayName: "Hana Novak", signature: "", theme: "system", density: "comfortable" };

function payload(overrides: Partial<ComposePayload> = {}): ComposePayload {
  return { to: "Lukas Brandt <lukas@example.com>", cc: "", bcc: "", subject: "Thursday planning", format: "text", html: "", text: "Half ten works.", uploads: [], ...overrides };
}

let uploadDir: string;

beforeAll(async () => {
  uploadDir = await fs.mkdtemp(path.join(os.tmpdir(), "rexo-webmail-uploads-test-"));
  process.env.WEBMAIL_UPLOAD_DIR = uploadDir;
  process.env.REXO_SECRET_KEY = TEST_SECRET;
});

afterAll(async () => {
  await fs.rm(uploadDir, { recursive: true, force: true });
});

function headersOf(raw: Buffer): string {
  const text = raw.toString("latin1");
  return text.slice(0, text.indexOf("\r\n\r\n"));
}

describe("buildMessage", () => {
  it("always sends as the signed-in mailbox", async () => {
    // Fields a tampered browser might add must have no effect.
    const hostile = { ...payload(), from: "ceo@example.com", sender: "ceo@example.com", envelope: { from: "ceo@example.com" }, headers: { From: "ceo@example.com" } } as ComposePayload;
    const built = await buildMessage(session, settings, hostile, { draft: false });
    expect(built.from).toBe("hana@example.org");
    expect(readHeader(headersOf(built.wire), "from")).toBe("Hana Novak <hana@example.org>");
    expect(built.wire.toString("latin1")).not.toContain("ceo@example.com");
    expect(readHeader(headersOf(built.wire), "sender")).toBe("");
  });

  it("keeps Bcc out of the message that goes on the wire, and in the copy for Sent", async () => {
    const built = await buildMessage(session, settings, payload({ cc: "mei@example.com", bcc: "secret@example.net" }), { draft: false });
    expect(built.recipients).toEqual(["lukas@example.com", "mei@example.com", "secret@example.net"]);
    expect(built.wire.toString("latin1")).not.toContain("secret@example.net");
    expect(readHeader(headersOf(built.stored), "bcc")).toBe("secret@example.net");
    // Apart from that one header the two copies are the same message.
    const withoutBcc = built.stored.toString("latin1").replace(/^Bcc: .*\r\n/m, "");
    expect(withoutBcc).toBe(built.wire.toString("latin1"));
    expect(readHeader(headersOf(built.wire), "message-id")).toBe(built.messageId);
    expect(built.messageId).toMatch(/^<[A-Za-z0-9_-]+@example\.org>$/);
  });

  it("refuses to send without a recipient or with a mistyped one, naming the field", async () => {
    await expect(buildMessage(session, settings, payload({ to: "" }), { draft: false })).rejects.toMatchObject({ status: 400, fields: { to: "Add at least one recipient." } });
    const err = await buildMessage(session, settings, payload({ cc: "lukas@, mei@example.com" }), { draft: false }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(HttpError);
    expect((err as HttpError).fields?.cc).toContain("lukas@");
  });

  it("cannot be used to inject headers through the subject or recipients", async () => {
    const built = await buildMessage(session, settings, payload({ subject: "Hello\r\nBcc: evil@example.net\r\nX-Injected: yes" }), { draft: false });
    const head = headersOf(built.wire);
    expect(readHeader(head, "x-injected")).toBe("");
    expect(readHeader(head, "bcc")).toBe("");
    expect(built.recipients).toEqual(["lukas@example.com"]);
    await expect(buildMessage(session, settings, payload({ to: "lukas@example.com\r\nBcc: evil@example.net" }), { draft: false })).rejects.toBeInstanceOf(HttpError);
  });

  it("sanitises rich text on the way out and adds a plain-text version", async () => {
    const built = await buildMessage(session, settings, payload({ format: "html", html: '<p>Hi <b>Lukas</b></p><script>alert(1)</script><img src="https://tracker.example/x.gif" onerror="x()">' }), { draft: false });
    const raw = built.wire.toString("utf8");
    expect(raw).toContain("multipart/alternative");
    expect(raw).toContain("<p>Hi <b>Lukas</b></p>");
    expect(raw).toContain("Hi Lukas");
    expect(raw).not.toMatch(/script|tracker\.example|onerror/);
  });

  it("sets the reply headers from valid ids only", async () => {
    const built = await buildMessage(session, settings, payload({ inReplyTo: "abc@example.com", references: ["root@example.com", "bad id\r\nX-Evil: 1", "<abc@example.com>"] }), { draft: false });
    const head = headersOf(built.wire);
    expect(readHeader(head, "in-reply-to")).toBe("<abc@example.com>");
    expect(readHeader(head, "references")).toBe("<root@example.com> <abc@example.com>");
    expect(readHeader(head, "x-evil")).toBe("");
  });

  it("attaches uploaded files, and only the signed-in mailbox's own", async () => {
    const mine = await saveUploadBuffer("hana@example.org", "notes.txt", "text/plain", Buffer.from("remember the keys"));
    const theirs = await saveUploadBuffer("lukas@example.com", "private.txt", "text/plain", Buffer.from("not yours"));

    const built = await buildMessage(session, settings, payload({ uploads: [mine.id] }), { draft: false });
    const raw = built.wire.toString("utf8");
    expect(raw).toContain("multipart/mixed");
    expect(raw).toContain('filename=notes.txt');
    expect(raw).toContain(Buffer.from("remember the keys").toString("base64"));

    await expect(buildMessage(session, settings, payload({ uploads: [theirs.id] }), { draft: false })).rejects.toMatchObject({ code: "attachment_missing" });
    await expect(buildMessage(session, settings, payload({ uploads: ["../../../etc/passwd"] }), { draft: false })).rejects.toMatchObject({ code: "attachment_missing" });
  });

  it("enforces the attachment size limit on the server", async () => {
    process.env.WEBMAIL_MAX_ATTACHMENT_MB = "1";
    const a = await saveUploadBuffer("hana@example.org", "a.bin", "application/octet-stream", Buffer.alloc(700 * 1024));
    const b = await saveUploadBuffer("hana@example.org", "b.bin", "application/octet-stream", Buffer.alloc(700 * 1024));
    await expect(buildMessage(session, settings, payload({ uploads: [a.id] }), { draft: false })).resolves.toBeDefined();
    await expect(buildMessage(session, settings, payload({ uploads: [a.id, b.id] }), { draft: false })).rejects.toMatchObject({ status: 413 });
    delete process.env.WEBMAIL_MAX_ATTACHMENT_MB;
  });

  it("saves an unfinished draft exactly as typed", async () => {
    const built = await buildMessage(session, settings, payload({ to: "lukas@example.com, mei@", bcc: "", subject: "" }), { draft: true });
    expect(built.recipients).toEqual(["lukas@example.com"]);
    const saved = parseDraftHeader(readHeader(headersOf(built.stored), DRAFT_HEADER));
    expect(saved).toEqual({ to: "lukas@example.com, mei@", cc: "", bcc: "", format: "text", from: "" });
    expect(parseDraftHeader("not base64 json")).toBeNull();
  });
});

describe("uploads", () => {
  it("stores a streamed file and stops at the size limit", async () => {
    const stream = (bytes: number) =>
      new ReadableStream<Uint8Array>({
        start(controller) {
          for (let sent = 0; sent < bytes; sent += 64 * 1024) controller.enqueue(new Uint8Array(Math.min(64 * 1024, bytes - sent)));
          controller.close();
        },
      });
    const ok = await saveUploadStream("hana@example.org", "../photo.jpg", "image/jpeg; charset=x", stream(200_000), 1_000_000);
    expect(ok).toMatchObject({ filename: "_photo.jpg", contentType: "image/jpeg", size: 200_000 });
    expect((await readUpload("hana@example.org", ok.id))?.body.length).toBe(200_000);

    const before = (await fs.readdir(uploadDir)).length;
    await expect(saveUploadStream("hana@example.org", "big.bin", null, stream(2_000_000), 1_000_000)).rejects.toMatchObject({ status: 413 });
    // Nothing of the refused file is left on disk.
    expect((await fs.readdir(uploadDir)).length).toBe(before);
  });

  it("keeps uploads private to their mailbox and deletes them on request", async () => {
    const info = await saveUploadBuffer("hana@example.org", "a.txt", "text/plain", Buffer.from("x"));
    expect(await getUpload("lukas@example.com", info.id)).toBeNull();
    await deleteUpload("lukas@example.com", info.id);
    expect(await getUpload("hana@example.org", info.id)).not.toBeNull();
    await deleteUpload("hana@example.org", info.id);
    expect(await getUpload("hana@example.org", info.id)).toBeNull();
    expect(await getUpload("hana@example.org", "../../etc/passwd")).toBeNull();
  });
});

describe("image proxy links", () => {
  it("are valid only for the mailbox and address they were made for", () => {
    const link = new URL(imageProxyUrl("hana@example.org", "https://cdn.example.com/a.png?x=1&y=2"), "https://mail.example.org");
    const u = link.searchParams.get("u")!;
    const s = link.searchParams.get("s")!;
    expect(u).toBe("https://cdn.example.com/a.png?x=1&y=2");
    expect(isValidImageSignature("hana@example.org", u, s)).toBe(true);
    expect(isValidImageSignature("lukas@example.com", u, s)).toBe(false);
    expect(isValidImageSignature("hana@example.org", "http://169.254.169.254/latest/meta-data/", s)).toBe(false);
    expect(isValidImageSignature("hana@example.org", u, "")).toBe(false);
  });
});

/* ------------------------- Sending, against a real SMTP server in this process ------------------------- */

interface Received {
  user: string;
  secure: boolean;
  from: string;
  to: string[];
  data: string;
}

async function startSmtp(options: { hideStartTls?: boolean } = {}) {
  const received: Received[] = [];
  const authAttempts: Array<{ user: string; secure: boolean }> = [];
  const server = new SMTPServer({
    // smtp-server generates a self-signed certificate, like the fallback one inside the mail containers.
    secure: false,
    // A server that neither offers nor accepts STARTTLS, but would take a password in the clear.
    hideSTARTTLS: options.hideStartTls ?? false,
    disabledCommands: options.hideStartTls ? ["STARTTLS"] : [],
    allowInsecureAuth: options.hideStartTls ?? false,
    authMethods: ["PLAIN", "LOGIN"],
    logger: false,
    onAuth(auth, smtpSession, callback) {
      authAttempts.push({ user: auth.username ?? "", secure: smtpSession.secure });
      if (auth.username === session.address && auth.password === session.password) callback(null, { user: auth.username });
      else callback(new Error("Invalid username or password"));
    },
    onRcptTo(address, _session, callback) {
      if (address.address === "nobody@example.com") {
        const err = Object.assign(new Error("5.1.1 <nobody@example.com>: Recipient address rejected: User unknown"), { responseCode: 550 });
        callback(err);
      } else callback();
    },
    onData(stream, smtpSession, callback) {
      const chunks: Buffer[] = [];
      stream.on("data", (c: Buffer) => chunks.push(c));
      stream.on("end", () => {
        received.push({
          user: String(smtpSession.user),
          secure: smtpSession.secure,
          from: smtpSession.envelope.mailFrom ? smtpSession.envelope.mailFrom.address : "",
          to: smtpSession.envelope.rcptTo.map((r) => r.address),
          data: Buffer.concat(chunks).toString("utf8"),
        });
        callback();
      });
    },
  });
  server.on("error", () => {});
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.server.address() as AddressInfo).port;
  return { received, authAttempts, port, stop: () => new Promise<void>((resolve) => server.close(() => resolve())) };
}

describe("sendMessage", () => {
  let smtp: Awaited<ReturnType<typeof startSmtp>> | null = null;

  async function use(options: { hideStartTls?: boolean; allowSelfSigned?: boolean } = {}) {
    smtp = await startSmtp(options);
    process.env.SMTP_HOST = "127.0.0.1";
    process.env.SMTP_PORT = String(smtp.port);
    process.env.SMTP_TLS_ALLOW_SELF_SIGNED = options.allowSelfSigned === false ? "false" : "true";
    return smtp;
  }

  afterEach(async () => {
    await smtp?.stop();
    smtp = null;
  });

  it("signs in over STARTTLS with the user's own credentials and delivers to every recipient", async () => {
    const server = await use();
    const built = await buildMessage(session, settings, payload({ cc: "mei@example.com", bcc: "secret@example.net" }), { draft: false });
    await sendMessage(session, built);

    expect(server.received).toHaveLength(1);
    const message = server.received[0]!;
    expect(message.user).toBe("hana@example.org");
    expect(message.secure).toBe(true);
    expect(message.from).toBe("hana@example.org");
    expect(message.to).toEqual(["lukas@example.com", "mei@example.com", "secret@example.net"]);
    expect(message.data).toContain("Subject: Thursday planning");
    expect(message.data).toContain("Half ten works.");
    // The blind copy is delivered, but nobody can read that it was.
    expect(message.data).not.toContain("secret@example.net");
  });

  it("refuses to send, and never offers the password, when the server has no STARTTLS", async () => {
    const server = await use({ hideStartTls: true });
    const built = await buildMessage(session, settings, payload(), { draft: false });
    await expect(sendMessage(session, built)).rejects.toBeInstanceOf(HttpError);
    expect(server.authAttempts).toEqual([]);
    expect(server.received).toEqual([]);
  });

  it("refuses a certificate it cannot verify unless the host is the trusted internal one", async () => {
    const server = await use({ allowSelfSigned: false });
    const built = await buildMessage(session, settings, payload(), { draft: false });
    await expect(sendMessage(session, built)).rejects.toMatchObject({ status: 503 });
    expect(server.authAttempts).toEqual([]);
    expect(server.received).toEqual([]);
  });

  it("explains a refused sign-in without leaking the password", async () => {
    await use();
    const built = await buildMessage(session, settings, payload(), { draft: false });
    const err = await sendMessage({ address: session.address, password: "wrong-password-123" }, built).catch((e: unknown) => e);
    expect(err).toMatchObject({ status: 403, code: "send_not_allowed" });
    expect(JSON.stringify(err) + (err as Error).message).not.toContain("wrong-password-123");
  });

  it("passes on the mail server's reason when a recipient is refused", async () => {
    const server = await use();
    const built = await buildMessage(session, settings, payload({ to: "nobody@example.com" }), { draft: false });
    const err = await sendMessage(session, built).catch((e: unknown) => e);
    expect(err).toMatchObject({ status: 400, code: "send_refused" });
    expect((err as Error).message).toContain("User unknown");
    expect(server.received).toEqual([]);
  });

  it("reports an unreachable server as temporarily unavailable", async () => {
    const server = await use();
    await server.stop();
    smtp = null;
    const built = await buildMessage(session, settings, payload(), { draft: false });
    await expect(sendMessage(session, built)).rejects.toMatchObject({ status: 503 });
  });
});

/* --------------------- Sending from another address (shared mailboxes, delegation) --------------------- */

describe("sending from another address", () => {
  let smtp: Awaited<ReturnType<typeof startSmtp>> | null = null;

  async function use() {
    smtp = await startSmtp();
    process.env.SMTP_HOST = "127.0.0.1";
    process.env.SMTP_PORT = String(smtp.port);
    process.env.SMTP_TLS_ALLOW_SELF_SIGNED = "true";
    return smtp;
  }

  afterEach(async () => {
    await smtp?.stop();
    smtp = null;
  });

  // What the API answers for hana: her own address, an alias, a shared mailbox she
  // may send as, and a colleague's mailbox she may send on behalf of.
  const identities = async (): Promise<Identity[]> => [
    { address: "hana@example.org", displayName: "", kind: "own" },
    { address: "sales@example.org", displayName: "", kind: "alias" },
    { address: "support@example.org", displayName: "Example Support", kind: "send_as" },
    { address: "boss@example.org", displayName: "Bea Boss", kind: "on_behalf" },
  ];

  it("sends as a shared mailbox: its address in From and as the envelope sender, no Sender header", async () => {
    const server = await use();
    const identity = await resolveIdentity(session.address, "Support@Example.org", identities);
    expect(identity).toEqual({ address: "support@example.org", displayName: "Example Support", onBehalf: false });
    const built = await buildMessage(session, settings, payload(), { draft: false, identity });
    expect(readHeader(headersOf(built.wire), "from")).toBe("Example Support <support@example.org>");
    expect(readHeader(headersOf(built.wire), "sender")).toBe("");

    await sendMessage(session, built);
    // Signed in as hana; Postfix accepts the envelope sender only because mail_sender_logins lists it for her.
    expect(server.received[0]).toMatchObject({ user: "hana@example.org", from: "support@example.org" });
  });

  it("sends on behalf: the mailbox in From, the person in Sender, the mailbox as envelope sender", async () => {
    const server = await use();
    const identity = await resolveIdentity(session.address, "boss@example.org", identities);
    expect(identity.onBehalf).toBe(true);
    const built = await buildMessage(session, settings, payload(), { draft: false, identity });
    const head = headersOf(built.wire);
    expect(readHeader(head, "from")).toBe("Bea Boss <boss@example.org>");
    expect(readHeader(head, "sender")).toBe("Hana Novak <hana@example.org>");

    await sendMessage(session, built);
    expect(server.received[0]).toMatchObject({ user: "hana@example.org", from: "boss@example.org" });
    expect(server.received[0]!.data).toContain("Sender: Hana Novak <hana@example.org>");
  });

  it("keeps the person's own name on an alias", async () => {
    const identity = await resolveIdentity(session.address, "sales@example.org", identities);
    const built = await buildMessage(session, settings, payload(), { draft: false, identity });
    expect(readHeader(headersOf(built.wire), "from")).toBe("Hana Novak <sales@example.org>");
    expect(built.from).toBe("sales@example.org");
  });

  it("refuses an address the API does not list, whatever the browser sent", async () => {
    await expect(resolveIdentity(session.address, "ceo@example.org", identities)).rejects.toMatchObject({ status: 403, code: "from_not_allowed", fields: { from: expect.any(String) } });
    // "own" is never a way to name somebody else.
    const sneaky = async (): Promise<Identity[]> => [{ address: "ceo@example.org", displayName: "", kind: "own" }];
    await expect(resolveIdentity(session.address, "ceo@example.org", sneaky)).rejects.toMatchObject({ status: 403 });
  });

  it("sends from the person's own address without asking the API, and says so when it cannot check another", async () => {
    const down = async (): Promise<Identity[]> => {
      throw new Error("API down");
    };
    await expect(resolveIdentity(session.address, "", down)).resolves.toEqual({ address: "hana@example.org", displayName: "", onBehalf: false });
    await expect(resolveIdentity(session.address, "HANA@example.org", down)).resolves.toMatchObject({ address: "hana@example.org", onBehalf: false });
    await expect(resolveIdentity(session.address, "support@example.org", down)).rejects.toMatchObject({ status: 503, code: "identities_unavailable" });
  });

  it("offers the own address first, once, and only that when the API is away", async () => {
    const list = await listIdentities(session.address, async () => [...(await identities()), { address: "support@example.org", displayName: "Again", kind: "send_as" }]);
    expect(list.map((i) => `${i.kind}:${i.address}`)).toEqual(["own:hana@example.org", "alias:sales@example.org", "send_as:support@example.org", "on_behalf:boss@example.org"]);
    expect(await listIdentities(session.address, async () => Promise.reject(new Error("down")))).toEqual([{ address: "hana@example.org", displayName: "", kind: "own" }]);
  });

  it("remembers the chosen address in a draft without sending as it", async () => {
    const built = await buildMessage(session, settings, payload({ from: "support@example.org" }), { draft: true });
    expect(readHeader(headersOf(built.stored), "from")).toBe("Hana Novak <hana@example.org>");
    expect(parseDraftHeader(readHeader(headersOf(built.stored), DRAFT_HEADER))?.from).toBe("support@example.org");
  });
});
