import type { ImapFlow } from "imapflow";
import type { ComposePayload } from "@/lib/shared/types";
import { sendMessage, type BuiltMessage } from "../compose";
import { loadCredential } from "../background-credential";
import { createFollowUp } from "../followups";
import { refreshContactIndex } from "../contacts/index";
import { HttpError } from "../errors";
import { addFlags, appendMessage, deleteMessages, folderForRole, withImap } from "../imap";
import { buildOutgoing } from "../outgoing";
import { loadSettings } from "../settings";
import { deleteUpload } from "../uploads";
import type { OutboxJob } from "./store";

type ImapRunner = <R>(fn: (client: ImapFlow) => Promise<R>) => Promise<R>;

function cleanFolder(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 && value.length <= 500 && !/[\u0000-\u001f]/.test(value) ? value : null;
}

function cleanUid(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) && value > 0 && value <= 0xffffffff ? value : null;
}

/**
 * Everything that happens after the mail server has accepted a message: the
 * copy in Sent, the answered/forwarded mark, removing the draft and the
 * uploads. None of it may turn into an error, or the person would send the
 * message a second time. Returns whether the copy reached Sent.
 */
export async function finishSent(imap: ImapRunner, address: string, payload: ComposePayload, built: BuiltMessage): Promise<boolean> {
  let savedToSent = true;
  try {
    await imap(async (client) => {
      const sent = await folderForRole(client, "sent");
      await appendMessage(client, sent, built.stored, ["\\Seen"], built.messageId);
    });
  } catch {
    savedToSent = false;
  }

  await imap(async (client) => {
    const source = payload.source;
    const sourceFolder = cleanFolder(source?.folder);
    const sourceUid = cleanUid(source?.uid);
    if (source && sourceFolder && sourceUid) {
      await addFlags(client, sourceFolder, [sourceUid], [source.kind === "forward" ? "$Forwarded" : "\\Answered"]);
    }
    const draftFolder = cleanFolder(payload.draft?.folder);
    const draftUid = cleanUid(payload.draft?.uid);
    if (draftFolder && draftUid) await deleteMessages(client, draftFolder, [draftUid]);
  }).catch(() => {});
  await Promise.all(built.uploads.map((u) => deleteUpload(address, u.id).catch(() => {})));
  // The people just written to should be suggested next time; this only reads the new Sent copy,
  // and nobody waits for it.
  if (savedToSent) void refreshContactIndex(imap, address).catch(() => {});
  return savedToSent;
}

/** What a held message needs to go out. Separate from the worker so the worker can be tested without a mail server. */
export interface Delivery {
  /** Builds and hands the message to the mail server. Throws when it was not accepted. */
  send(job: OutboxJob): Promise<BuiltMessage>;
  /** The steps after acceptance. Must not throw. */
  finish(job: OutboxJob, built: BuiltMessage): Promise<boolean>;
}

/**
 * The password to send a held message with: the one it was held with, or a
 * newer one webmail has seen since (a message sent later may wait for months,
 * and the password may change or the session's app credential be withdrawn).
 */
export async function passwordFor(job: Pick<OutboxJob, "address" | "password" | "createdAt">): Promise<string> {
  const newer = await loadCredential(job.address).catch(() => null);
  return newer && newer.updatedAt > job.createdAt ? newer.password : job.password;
}

/** IMAP for a held message uses its own pool slot, since the browser session may have ended. */
function jobImap(job: OutboxJob, password: string): ImapRunner {
  return (fn) => withImap({ id: `outbox:${job.address.toLowerCase()}`, address: job.address, password }, fn);
}

export const mailDelivery: Delivery = {
  async send(job) {
    const settings = await loadSettings(job.address);
    // The From address is checked again now: access may have been taken away during the wait.
    const built = await buildOutgoing(job.address, settings, job.payload);
    await sendMessage({ address: job.address, password: await passwordFor(job) }, built);
    return built;
  },
  async finish(job, built) {
    const saved = await finishSent(jobImap(job, await passwordFor(job)), job.address, job.payload, built).catch(() => false);
    if (job.followUpDays) await startFollowUp(job.address, built, String(job.payload.subject ?? ""), job.followUpDays).catch(() => {});
    return saved;
  },
};

/** Starts watching a message that was just sent for a reply (follow-up reminder). Never throws for the caller to see. */
export async function startFollowUp(address: string, built: BuiltMessage, subject: string, days: number, now = Date.now()): Promise<void> {
  const dueAt = now + days * 24 * 60 * 60 * 1000;
  await createFollowUp(address, { messageId: built.messageId, subject, to: built.recipients, sentAt: now, dueAt }, now);
}

/** The sentence shown when a held message could not be sent. */
export function failureMessage(err: unknown): string {
  if (err instanceof HttpError) return err.message;
  return "The message could not be sent because of an unexpected problem. Open it and try again.";
}
