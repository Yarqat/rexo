import { cookies } from "next/headers";
import { closeImapSession } from "./imap";
import { destroySession, loadSession, SESSION_COOKIE } from "./session";
import { endSession } from "./sign-in";

/** Ends whatever session this browser had before, including a credential issued for it. Call before setting the new cookie. */
export async function replacePreviousSession(): Promise<void> {
  const previous = (await cookies()).get(SESSION_COOKIE)?.value;
  if (!previous) return;
  const session = await loadSession(previous).catch(() => null);
  if (session) {
    await endSession(session);
    return;
  }
  await destroySession(previous);
  await closeImapSession(previous);
}
