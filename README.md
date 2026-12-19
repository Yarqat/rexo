# Rexo.email

> Your mail. Your server. Your control.

Rexo.email is a free, open-source email and workspace server you host yourself: mail, webmail, calendar, contacts and campaigns for as many domains as your server can carry, with no fee per user.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://rexo.email/screens/webmail-inbox-dark.webp">
  <img alt="Rexo webmail: the inbox with a conversation open" src="https://rexo.email/screens/webmail-inbox-light.webp">
</picture>

## Install

Point a host name such as `mail.example.org` at your server (an A record), then run on the server:

```bash
curl -fsSL https://rexo.email/install.sh -o install.sh && sudo bash install.sh
```

The installer checks DNS, ports and memory first, sets everything up, and ends with a one-time link that creates the owner account.

**You need:**

- A Linux server (a VPS is fine) with 2 GB of memory and 8 GB of free disk; 20 GB or more is recommended, plus room for mail. Virus scanning needs 4 GB of memory.
- Debian, Ubuntu, the Red Hat family, Fedora, Amazon Linux 2023, openSUSE, SLES, Arch or Alpine, on x86_64 or arm64.
- A domain you control, and ports 25, 80, 443, 465, 587, 993 and 4190 open. If your provider blocks outgoing port 25, you can send through a relay.

Step-by-step guide: https://rexo.email/self-hosting

## What you get

- **Mail server**: Postfix, Dovecot and Rspamd, with SPF, DKIM, DMARC, MTA-STS and TLS set up for every domain.
- **Webmail**: conversations, search, filters, signatures, a designed automatic reply and AI drafting.
- **Calendar and contacts** that sync with phones and desktop apps over CalDAV and CardDAV.
- **Admin panel**: unlimited organisations, domains, mailboxes, aliases, groups and shared mailboxes; roles for administrators; an audit log.
- **Mailbox controls**: separate switches for webmail, mail apps and sending, an SMTP-only preset for printers and scripts, and a switch to pause incoming mail.
- **Encrypted storage**, optional per organisation: each person's mail is stored encrypted with a key only their password opens, with a recovery key.
- **Several IP addresses**: choose which address each organisation, domain or campaign sends from.
- **Campaigns and workflows** for opted-in lists, with warm-up, bounce handling and unsubscribe links.
- **Moving in** from another provider over IMAP, without losing mail.
- **Backups** every day, on the server and to remote storage, and **updates from the admin panel** with automatic rollback.

Every feature, A to Z: https://rexo.email/features

## Everyday commands

```bash
sudo rexo status                 # what is running
sudo rexo update                 # update to the latest version
sudo rexo backup                 # make a backup now
sudo rexo doctor                 # check DNS, ports and certificates
sudo rexo reset-admin-password   # get back into the admin panel
```

Full reference: https://rexo.email/docs/rexo-command

## Documentation and help

- Documentation: https://rexo.email/docs
- Troubleshooting: https://rexo.email/docs/troubleshooting
- Changelog: https://rexo.email/changelog
- Questions and bug reports: open an issue on this repository.
- Professional setup and support: https://rexo.email/support

## License

Rexo.email is free software under the [GNU Affero General Public License v3.0](LICENSE). If you run a changed version for other people over a network, you must offer them its source.

A product by [Yarqat](https://yarqat.com).
