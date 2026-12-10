import { appendFile, mkdir } from "node:fs/promises";
import path from "node:path";

/**
 * Receives the contact form.
 *
 * Where the message goes:
 *  - If CONTACT_WEBHOOK_URL is set, each message is POSTed there as JSON
 *    (a CRM, a help desk, a spreadsheet hook, your own API).
 *  - Otherwise it is appended to .data/contact.jsonl next to the app, which is
 *    fine for local use and for a single server with a writable disk.
 * If neither works the visitor is told the message was not sent, so nobody
 * believes they reached us when nothing was saved.
 */

const clean = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");

export async function POST(request: Request) {
  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "The form could not be read. Reload the page and try again." }, { status: 400 });
  }

  // Hidden field that people never see; bots fill it in.
  if (clean(body.website, 200)) return Response.json({ ok: true });

  const entry = {
    name: clean(body.name, 120),
    email: clean(body.email, 200).toLowerCase(),
    company: clean(body.company, 160),
    message: clean(body.message, 4000),
    receivedAt: new Date().toISOString(),
  };

  const errors: Record<string, string> = {};
  if (entry.name.length < 2) errors.name = "Enter your name.";
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(entry.email)) errors.email = "Enter an email address like name@example.com.";
  if (entry.message.length < 10) errors.message = "Write a few words so we know how to help.";
  if (Object.keys(errors).length) return Response.json({ error: "Check the highlighted fields.", errors }, { status: 422 });

  try {
    const webhook = process.env.CONTACT_WEBHOOK_URL;
    if (webhook) {
      const res = await fetch(webhook, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(entry),
      });
      if (!res.ok) throw new Error(`Webhook answered ${res.status}`);
    } else {
      const dir = path.join(process.cwd(), ".data");
      await mkdir(dir, { recursive: true });
      await appendFile(path.join(dir, "contact.jsonl"), `${JSON.stringify(entry)}\n`, "utf8");
    }
  } catch (err) {
    console.error("contact: could not save message", err);
    return Response.json(
      { error: "We could not send your message just now. Nothing was sent. Please try again, or email us directly." },
      { status: 503 },
    );
  }

  return Response.json({ ok: true });
}
