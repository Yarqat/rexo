export type Phase = "v1" | "v2" | "later";

export const phaseLabel: Record<Phase, string> = {
  v1: "First release",
  v2: "Second release",
  later: "Later",
};

export type Feature = { name: string; body: string; phase: Phase };

/** The A to Z index. Every letter is real; none are padded with filler. */
export const az: { letter: string; items: Feature[] }[] = [
  {
    letter: "A",
    items: [
      { name: "Aliases and masked addresses", body: "Create as many aliases as you like, including random ones you hand to shops and newsletters and switch off later.", phase: "v2" },
      { name: "AI drafting, trained per domain", body: "Ask for a reply and edit the draft. Each domain trains its own assistant on its tone, signature, saved answers and example replies. Works with the major AI providers or a model you run yourself. Off until an admin turns it on.", phase: "v1" },
      { name: "Address verification", body: "Connect a checking service such as ZeroBounce to test one address as you type, or a whole list before a send.", phase: "v1" },
      { name: "App passwords", body: "Separate, revocable passwords for each mail app, made in webmail. An organisation can require them, so the mailbox password works only in webmail.", phase: "v1" },
      { name: "Audit log", body: "Every sign-in, role change, password reset, restore and policy change is recorded with who did it.", phase: "v1" },
    ],
  },
  {
    letter: "B",
    items: [
      { name: "Backups, encrypted", body: "Scheduled backups of mail, database, keys and configuration to local disk, S3-compatible storage or SFTP.", phase: "v1" },
      { name: "Bulk import", body: "Add domains, mailboxes and aliases from CSV with a preview and per-row errors before anything changes.", phase: "v1" },
    ],
  },
  {
    letter: "C",
    items: [
      { name: "Calendar", body: "Built into the same app as your mail. Invitations open as events, and CalDAV keeps phones and desktops in sync.", phase: "v1" },
      { name: "Contacts", body: "An address book with groups, vCard and CSV import and export, and CardDAV sync to the contacts app on your phone.", phase: "v1" },
      { name: "Campaigns and newsletters", body: "Send to subscriber lists that opted in, with unsubscribe links, bounce handling and suppression. Campaigns use their own subdomain to protect everyday mail.", phase: "v1" },
      { name: "Catch-all, when you want it", body: "Off by default, with the spam and privacy trade-off explained before you turn it on.", phase: "v1" },
    ],
  },
  {
    letter: "D",
    items: [
      { name: "DNS health centre", body: "Expected and observed values side by side for MX, SPF, DKIM, DMARC and PTR, with copy buttons and plain-English fixes.", phase: "v1" },
      { name: "Domain warm-up", body: "A sending schedule for new domains: a daily cap that rises on its own, slows when a provider pushes back, and shows bounces and complaints beside it.", phase: "v1" },
      { name: "DKIM keys that rotate", body: "Per-domain keys are generated for you and rotated with an overlap so signed mail never breaks.", phase: "v1" },
      { name: "DMARC report reader", body: "Aggregate reports are parsed into a dashboard instead of piling up as XML attachments.", phase: "v1" },
    ],
  },
  {
    letter: "E",
    items: [
      { name: "Export everything", body: "Mailboxes, contacts, calendars and settings leave in standard formats. Nothing is held hostage.", phase: "v1" },
    ],
  },
  {
    letter: "F",
    items: [
      { name: "Filters without the syntax", body: "Build rules in a form. They are saved as Sieve on the server, and filters made in other mail apps keep running.", phase: "v2" },
      { name: "Forwarding that passes SPF", body: "Off until an administrator allows it. Forwarded mail gets a rewritten sender, spam is never passed on, and loops are refused.", phase: "v2" },
    ],
  },
  {
    letter: "G",
    items: [
      { name: "Groups and distribution lists", body: "Team addresses with membership, moderation and a list of who may send to them.", phase: "v1" },
    ],
  },
  {
    letter: "H",
    items: [
      { name: "Health monitoring", body: "Disk, memory, queue age, certificate expiry and backup freshness, with alerts that arrive even when local mail is down.", phase: "v1" },
    ],
  },
  {
    letter: "I",
    items: [
      { name: "IMAP migration", body: "Pull mail from Gmail, Microsoft 365, cPanel or another server with folder mapping, incremental sync and a cutover checklist.", phase: "v1" },
      { name: "Installer", body: "One command checks the server, shows the plan, installs everything and hands you a setup link.", phase: "v1" },
    ],
  },
  {
    letter: "J",
    items: [
      { name: "Junk training", body: "Moving a message into or out of Junk teaches the spam filter. No separate report button to remember.", phase: "v1" },
    ],
  },
  {
    letter: "K",
    items: [
      { name: "Keyboard shortcuts", body: "Triage a full inbox without touching the mouse. Every shortcut can be changed.", phase: "v1" },
    ],
  },
  {
    letter: "L",
    items: [
      { name: "Logs and message trace", body: "Follow one message from arrival to delivery by queue ID and see exactly why it was deferred.", phase: "v1" },
      { name: "LDAP and OIDC sign-in", body: "Administrators sign in with their work accounts through OpenID Connect or your LDAP directory, with an option to require it and a break-glass owner account.", phase: "v2" },
    ],
  },
  {
    letter: "M",
    items: [
      { name: "Multiple organisations", body: "Host separate clients on one server. Each sees only its own domains, users and logs.", phase: "v1" },
      { name: "MTA-STS and TLS reports", body: "Guided setup that hosts the policy file for you and reads the reports that come back.", phase: "v1" },
      { name: "Multi-factor sign-in", body: "Authenticator codes and recovery codes for every administrator from day one.", phase: "v1" },
    ],
  },
  {
    letter: "N",
    items: [
      { name: "No AI unless you switch it on", body: "The drafting assistant is off by default and enabled per domain. Without it, nothing reads or summarises your mail.", phase: "v1" },
      { name: "No telemetry", body: "The server does not phone home. If opt-in reporting ever exists, every field will be listed.", phase: "v1" },
    ],
  },
  {
    letter: "O",
    items: [
      { name: "Outbound relay", body: "Send through a relay you are authorised to use when your provider blocks port 25, for the whole server or one domain.", phase: "v1" },
      { name: "Organisation branding", body: "Each organisation gets its own logo, name, language and time zone on sign-in and webmail.", phase: "v1" },
    ],
  },
  {
    letter: "P",
    items: [
      { name: "Preflight checks", body: "Before installing, Rexo tests port 25, reverse DNS, hostname and conflicting software, and tells you what blocks you.", phase: "v1" },
      { name: "Passkeys", body: "Sign in to the admin panel with a fingerprint, face or security key, and add a passkey as the second step after your password in webmail.", phase: "v2" },
      { name: "Push notifications", body: "New-mail alerts through the installed web app, with standard IMAP IDLE for native clients.", phase: "later" },
    ],
  },
  {
    letter: "Q",
    items: [
      { name: "Queue dashboard", body: "See what is waiting, how long, and why. Retry or cancel with a confirmation, never by accident.", phase: "v1" },
      { name: "Quotas", body: "Per mailbox, per domain and per organisation, with warnings before anything bounces.", phase: "v1" },
      { name: "Quarantine", body: "Held messages can be reviewed and released, by admins or by users where policy allows.", phase: "v1" },
    ],
  },
  {
    letter: "R",
    items: [
      { name: "Roles", body: "Server owner, organisation admin, domain admin, help desk and auditor. Admin rights do not include reading mail.", phase: "v1" },
      { name: "Read and delivery status", body: "Each sent message shows delivered, delayed or bounced for every recipient, with the reason in plain words. Read receipts when the recipient sends one, and an opt-in opened signal that is clearly marked as a best guess.", phase: "v1" },
      { name: "Restore", body: "Rebuild a whole server on a clean VPS, or bring back one mailbox, with a preview of conflicts first.", phase: "v1" },
    ],
  },
  {
    letter: "S",
    items: [
      { name: "Shared mailboxes", body: "A support@ or sales@ inbox several people work from, with send-as rights and no shared password.", phase: "v1" },
      { name: "Search", body: "Sender, subject, body, dates and attachment names, answered by the server so every device finds the same mail.", phase: "v1" },
      { name: "Snooze and send later", body: "Hide a message until Monday, or write now and deliver at nine. Scheduled mail can be cancelled.", phase: "later" },
    ],
  },
  {
    letter: "T",
    items: [
      { name: "TLS certificates, automatic", body: "Issued and renewed for web and mail services together, with expiry shown before it becomes a problem.", phase: "v1" },
      { name: "Templates", body: "Saved replies for the answers you type every week.", phase: "later" },
      { name: "Tracking pixels blocked", body: "Remote images stay unloaded until you ask, so senders cannot see when or where you opened a message.", phase: "v1" },
    ],
  },
  {
    letter: "U",
    items: [
      { name: "Updates you approve", body: "Releases are signed, and the signature and checksum are checked before anything is unpacked. A database backup runs first, and nothing changes until you run the update.", phase: "v1" },
      { name: "Uninstall, cleanly", body: "Removes only what Rexo installed, keeps your mail by default and recommends an export first.", phase: "v1" },
    ],
  },
  {
    letter: "V",
    items: [
      { name: "Vacation replies", body: "Out-of-office messages with dates, one reply per sender every few days, and none to lists or automatic mail.", phase: "v2" },
    ],
  },
  {
    letter: "W",
    items: [
      { name: "Webmail", body: "A first-party, three-pane mail app that works on a phone. Not an old client in a frame.", phase: "v1" },
      { name: "Webhooks and API", body: "A documented REST API for domains, mailboxes and campaigns, sending from your own apps, and signed webhooks with retries, a delivery history and a resend button.", phase: "v2" },
    ],
  },
  {
    letter: "X",
    items: [
      { name: "X-ray a message", body: "Open the raw source and headers of any message, with the SPF, DKIM and DMARC results explained.", phase: "v1" },
    ],
  },
  {
    letter: "Y",
    items: [
      { name: "Your domains, all of them", body: "No built-in limit on domains, mailboxes or organisations. Your server's resources are the only ceiling.", phase: "v1" },
    ],
  },
  {
    letter: "Z",
    items: [
      { name: "Zero per-user fees", body: "The software is free. Adding the fiftieth mailbox costs the same as adding the first: nothing.", phase: "v1" },
    ],
  },
];

export const featureCount = az.reduce((n, l) => n + l.items.length, 0);

export const faqs: { q: string; a: string }[] = [
  {
    q: "Can I install Rexo.email today?",
    a: "Yes. On a fresh Linux server, run: curl -fsSL https://rexo.email/install.sh | sudo bash. It checks the server first, shows its plan and asks before changing anything. Rexo.email is new software and this is an early release, so try it on a fresh server first and keep your current mail where it is until you are happy with it. The installation guide in the documentation lists what you need and every option.",
  },
  {
    q: "Is it really free?",
    a: "Yes. The software is open source and has no per-user, per-domain or per-mailbox fees and no licence limits. You still pay for what you rent from others: the server, the domain name, and any optional relay or backup storage.",
  },
  {
    q: "What do I need to run it?",
    a: "A Linux VPS with a static public IPv4 address, a hostname, root access, and outgoing port 25 allowed by your provider. The installer expects at least 2 GB of memory and 8 GB of free disk (20 GB or more recommended, plus room for mail), and 4 GB of memory if you turn on virus scanning. It runs on Debian, Ubuntu, the Red Hat family, Fedora, Amazon Linux 2023, openSUSE, SLES, Arch and Alpine, on x86_64 or arm64.",
  },
  {
    q: "Will my mail land in the inbox?",
    a: "Nobody can promise that, and you should distrust anyone who does. Delivery depends on your IP address's reputation, your DNS records and the receiving provider's rules. Rexo's job is to get every part you control right and show you what is wrong in plain language. If your provider blocks port 25, ask them to open it, or send through a relay you are authorised to use, for the whole server or for one domain. A relay only helps sending: receiving always needs port 25 open inward.",
  },
  {
    q: "Does it include a calendar and contacts?",
    a: "Yes. Calendar and contacts are part of the Rexo workspace alongside mail, and they sync with phone and desktop apps over CalDAV and CardDAV. Both are available now: every mailbox gets a calendar and an address book in webmail, and invitations that arrive by email can be answered from the message.",
  },
  {
    q: "Can I host email for several companies on one server?",
    a: "Yes. Organisations are the isolation boundary. Each one has its own domains, mailboxes, aliases and administrators, and its administrators cannot see anyone else's.",
  },
  {
    q: "Can mail be forwarded, and can people set an out-of-office reply?",
    a: "Yes. Aliases can deliver to addresses on other servers once an administrator allows forwarding for the organisation (it is off by default). Forwarded mail leaves with a rewritten sender address, so the receiving server's SPF check passes and returned mail still reaches the original sender, and mail marked as spam is never forwarded. In webmail, people set an automatic reply with first and last days and build filters that file, mark, star or forward mail; filters they made in other mail apps keep running.",
  },
  {
    q: "Can I send newsletters and marketing email?",
    a: "Yes, to people who opted in. Campaigns keep a consent record for every subscriber, confirm sign-ups by email, add one-click unsubscribe, handle bounces and spam reports, and keep a suppression list that imports cannot override. They send from their own subdomain so a complaint about a newsletter does not damage your everyday mail, and a warm-up schedule raises a new domain's daily volume gradually. Rexo is not for cold email to purchased lists: it has no fake-engagement networks or IP rotation, and it pauses a campaign when bounces or complaints pass safe levels.",
  },
  {
    q: "Can I connect my own apps?",
    a: "Yes. A REST API with tokens manages organisations, domains, mailboxes, aliases and administrators, and your application can send mail through the server over SMTP, signed in as a mailbox. The API reference in the documentation has examples, including signed webhooks that tell your systems when something happens and how to check their signatures. App passwords let an application send mail without knowing a person's own password. Campaigns have an API too.",
  },
  {
    q: "How does the AI drafting work?",
    a: "It is optional and off by default. An administrator connects an AI provider (OpenAI, Anthropic, Google Gemini, xAI, Mistral, Groq, DeepSeek, OpenRouter, Together, Azure OpenAI) or a model you run yourself with Ollama, vLLM or LM Studio, then turns it on for a domain and gives it that domain's tone, sign-off, saved answers and example replies. In webmail, people ask for a draft or have their own text improved, edit it and send it themselves. Nothing is sent automatically, one domain's training is not shared with another, and each organisation has monthly limits. The message being answered goes to the provider you chose; with a self-hosted model it stays on your own network.",
  },
  {
    q: "What does the read status actually tell me?",
    a: "Sent means your server accepted the message. Delivered means the recipient's server accepted it, which is exact; delayed and bounced messages say why in plain words. Read appears when the recipient chooses to return a read receipt or, only if you switched it on for that message, when their mail app loads a small image. Many apps block both, so treat read as a hint and not proof.",
  },
  {
    q: "Can administrators read users' mail?",
    a: "Admin roles do not include permission to open messages. Be aware, though, that whoever controls the physical server has ultimate access to what is stored on it. Rexo says so plainly instead of claiming end-to-end encryption it does not provide.",
  },
  {
    q: "What is it built on?",
    a: "Postfix for transport, Dovecot for mailboxes, Rspamd for spam filtering and DKIM, PostgreSQL for configuration, and Caddy for certificates, all packaged with Docker Compose. Rexo adds the installer, the admin panel, the webmail and the workspace on top.",
  },
  {
    q: "Which licence does it use?",
    a: "AGPL-3.0 is the proposed licence for Rexo's own code. Bundled components keep their own licences.",
  },
];

