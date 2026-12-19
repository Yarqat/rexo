import { largestMessages } from "@/lib/server/attachments";
import { authed, json } from "@/lib/server/http";

/** The 50 largest messages in the person's own folders, and the senders taking the most room among them. */
export const GET = authed(async ({ imap }) => json(await imap((client) => largestMessages(client))));
