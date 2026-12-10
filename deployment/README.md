# Rexo.email deployment

Everything that runs on a Rexo server: one Docker Compose project named
`rexo`, the images for Postfix and Dovecot, and the configuration for
PostgreSQL, Rspamd and Caddy.

## How the pieces fit

```text
Internet mail ──25──▶ postfix ──milter──▶ rspamd ──▶ redis
                         │                   └────▶ clamav (optional)
                         └──LMTP 24──▶ dovecot ──▶ /var/vmail (Maildir)

Mail app ──465/587──▶ postfix ──sign-in 12345──▶ dovecot
Mail app ──993/4190─▶ dovecot

Browser ──80/443──▶ caddy ──▶ api:4000 (/api/*)
                          ├─▶ admin:3000 (/admin*)
                          └─▶ webmail:3001 (everything else)

webmail ──143 STARTTLS──▶ dovecot        webmail ──587──▶ postfix
api ──8025──▶ postfix queue agent        api ──▶ postgres, redis, DKIM volume
postfix, dovecot ──▶ postgres (four read-only views, role rexo_mail)
```

- **Receiving.** Postfix accepts mail only for domains in `mail_domains` and
  addresses in `mail_mailboxes` or `mail_aliases`; anything else is refused
  during the SMTP conversation. Rspamd scores the message. Dovecot stores it,
  and files it into Junk when Rspamd added `X-Spam: Yes`.
- **Sending.** A mail app signs in on 587 (STARTTLS) or 465 (TLS). Postfix
  asks Dovecot to check the password, refuses a mailbox whose `can_send` is
  false, and only accepts an envelope sender listed for that login in
  `mail_sender_logins`. Rspamd signs the message with the domain's DKIM key.
- **Mail keeps flowing without the web apps.** Postfix, Dovecot and Rspamd
  depend on PostgreSQL and Redis only, not on the API, admin or webmail.

## Pinned versions

| Service | Image | Software |
| --- | --- | --- |
| postgres | `postgres:17.12-alpine` | PostgreSQL 17.12 |
| redis | `redis:7.4.12-alpine` | Redis 7.4.12 |
| rspamd | `rspamd/rspamd:4.3.2` | Rspamd 4.3.2 |
| clamav | `clamav/clamav:1.5.5-debian` | ClamAV 1.5.5 (amd64 and arm64) |
| caddy | `caddy:2.11.9-alpine` | Caddy 2.11.9 |
| postfix | built on `debian:trixie-20261123-slim` | Postfix 3.10 (Debian package) |
| dovecot | built on `debian:trixie-20261123-slim` | Dovecot 2.4.1 (Debian package), `rspamc` 3.12 |

Dovecot 2.4 was chosen over 2.3 because it is the version in current stable
Debian with security support. Its configuration language is not compatible
with 2.3: `dovecot/dovecot.conf` only works on 2.4.

## Running it

The installer does this; by hand it is:

```sh
cd /opt/rexo/src/deployment
docker compose --env-file /opt/rexo/.env up -d --build
# with virus scanning (REXO_ANTIVIRUS=1):
docker compose --env-file /opt/rexo/.env --profile antivirus up -d --build
```

`--env-file` is required. The Compose file reads every setting from it and
stops with a clear message when a required one is missing.

## Environment variables

All from `/opt/rexo/.env`. No other variables are read.

| Variable | Required | Used by |
| --- | --- | --- |
| `REXO_HOSTNAME` | yes | caddy (site and certificate), postfix (`myhostname`, certificate path), dovecot (`hostname`, certificate path), api, admin, webmail |
| `REXO_VERSION` | no | api, admin, webmail |
| `ACME_EMAIL` | no, may be empty | caddy, api |
| `POSTGRES_PASSWORD` | yes | postgres |
| `REXO_DB_APP_PASSWORD` | yes | postgres (creates `rexo_app`), api (also as `DATABASE_URL`) |
| `REXO_DB_MAIL_PASSWORD` | yes | postgres (creates `rexo_mail`), postfix, dovecot |
| `REDIS_PASSWORD` | yes | redis, rspamd, api and webmail (also as `REDIS_URL`) |
| `REXO_SECRET_KEY` | yes | api, webmail |
| `REXO_BOOTSTRAP_TOKEN` | no | api |
| `REXO_QUEUE_AGENT_TOKEN` | yes, 16 characters or more | postfix (queue agent), api |
| `RSPAMD_CONTROLLER_PASSWORD` | yes | rspamd, dovecot (spam training), api |
| `REXO_ANTIVIRUS` | no, `0` or `1` | rspamd (turns the ClamAV check on), api |

Compose derives `DATABASE_URL=postgresql://rexo_app:…@postgres:5432/rexo` and
`REDIS_URL=redis://:…@redis:6379` for the apps. It also sets `NODE_ENV`,
`PORT` and, for the two Next.js apps, `HOSTNAME=0.0.0.0`.

**Characters in secrets.** Passwords and tokens are placed in URLs and
configuration files. Generate them from letters, digits, `-` and `_` only
(for example `openssl rand -hex 32`). The Postfix and Dovecot containers
refuse to start if the database or Rspamd password contains a quote,
backslash, space, `#`, `%` or `$`.

`REXO_ANTIVIRUS=1` does not start ClamAV by itself: the `antivirus` profile
must also be enabled, as shown above.

## Ports

Published on the host: 25, 465, 587 (postfix), 993, 4190 (dovecot), 80, 443
(caddy). Everything else stays on the private network `rexo_internal`:
PostgreSQL 5432, Redis 6379, API 4000, admin 3000, webmail 3001, Dovecot 143
(IMAP with STARTTLS, for webmail), 24 (LMTP), 12345 (sign-in for Postfix),
Rspamd 11332 (milter), 11334 (controller), queue agent 8025, ClamAV 3310.

**IPv6.** The mail ports are published on IPv4 only. Docker passes IPv6
connections to these containers through a proxy that replaces the sender's
address with an internal one, which would make every SPF check wrong. Do not
publish an AAAA record for the mail host name until the Compose network has
been given real IPv6 support and that has been tested.

## Volumes

| Volume | Mounted at | Holds |
| --- | --- | --- |
| `rexo_pgdata` | postgres `/var/lib/postgresql/data` | Database |
| `rexo_redis` | redis `/data` | Sessions, Rspamd statistics |
| `rexo_maildata` | dovecot `/var/vmail` | All mail, owned by `vmail` (5000:5000) |
| `rexo_postfix_spool` | postfix `/var/spool/postfix` | Mail queue |
| `rexo_rspamd` | rspamd `/var/lib/rspamd` | Rspamd state |
| `rexo_dkim` | api `/var/lib/rexo/dkim` (read-write), rspamd (read-only) | DKIM keys and maps |
| `rexo_caddy_data` | caddy `/data`; postfix and dovecot `/caddy` (read-only) | Certificates |
| `rexo_caddy_config` | caddy `/config` | Caddy's saved configuration |
| `rexo_backups` | postgres `/backups` | Backups |
| `rexo_clamav` | clamav `/var/lib/clamav` | Virus signatures (antivirus profile only) |

A mailbox with `maildir = example.org/hana/` has its home directory at
`/var/vmail/example.org/hana/`, its messages in `Maildir/` below that and its
Sieve filters in `sieve/`.

## TLS for mail

Caddy obtains the certificate for `REXO_HOSTNAME` from Let's Encrypt. Postfix
and Dovecot read it from
`/caddy/caddy/certificates/acme-v02.api.letsencrypt.org-directory/<host>/`.

`tls-sync.sh` (the same file in `postfix/` and `dovecot/`) runs in both
containers. At start it links `/etc/rexo/tls/live.crt` and `live.key` to
Caddy's certificate, or to a self-signed fallback in the same directory when
Caddy does not have one yet. It then checks again every hour (every minute
while the fallback is in use) and reloads the service when the certificate
appears or is renewed. The container log says which certificate is in use:
look for lines starting with `rexo-tls:`.

## Database roles

`postgres/init/10-rexo-roles.sh` runs when the data volume is first created.
It creates the database `rexo`, the role `rexo_app` (owner of the database and
its `public` schema) and the role `rexo_mail` (may connect to `rexo` and look
up names in `public`; it can read nothing until the API's migration grants
`SELECT` on the four views).

It is safe to run again, and that is how a changed password is applied:

```sh
docker compose --env-file /opt/rexo/.env exec postgres \
  bash /docker-entrypoint-initdb.d/10-rexo-roles.sh
```

## Queue agent

Inside the Postfix container, `postfix:8025`, private network only. Every
request except `/health` needs `Authorization: Bearer $REXO_QUEUE_AGENT_TOKEN`.

| Request | Does | Success |
| --- | --- | --- |
| `GET /queue` | `postqueue -j` | `200`, JSON array of Postfix queue entries |
| `POST /queue/flush` | `postqueue -f` | `200 {"ok": true}` |
| `POST /queue/<id>/retry` | `postqueue -i <id>` | `200 {"ok": true, "id": "<id>"}` |
| `DELETE /queue/<id>` | `postsuper -d <id>` | `200 {"ok": true, "id": "<id>", "deleted": 1}` |
| `GET /health` | nothing | `200 {"status": "ok"}` |

Errors use the API's shape, `{"error": {"code", "message"}}`: `401` without
a valid token, `400 invalid_queue_id` unless the id matches `^[A-F0-9]{6,20}$`,
`404 message_not_found` when nothing was deleted, `405` for the wrong method,
`502 postfix_command_failed` when Postfix reports an error.

## Limits in force

| Limit | Value | Where |
| --- | --- | --- |
| Message size | 25 MB | `postfix/main.cf` |
| Recipients per message | 100 | `postfix/main.cf` |
| Per client address, per minute | 60 connections, 120 messages, 300 recipients, 60 sign-ins | `postfix/main.cf` |
| Per signed-in mailbox | burst of 100, then 200 an hour | `rspamd/local.d/ratelimit.conf` |
| Spam score | 6 adds `X-Spam: Yes` (filed into Junk), 15 refuses | `rspamd/local.d/actions.conf` |

Webmail reaches Postfix from a single address, so the per-address limits
apply to all webmail users together.

## Checking the configuration

Run these after any change, on a machine with Docker.

```sh
cd /opt/rexo/src/deployment
C="docker compose --env-file /opt/rexo/.env"

# Compose file: prints the fully resolved project or an error.
$C config --quiet && echo "compose ok"

# The two copies of the certificate script must be identical.
cmp postfix/tls-sync.sh dovecot/tls-sync.sh && echo "tls-sync ok"

# Postfix: no output from `check` means no problems. `postconf -n` lists the
# settings in force and warns about unknown ones.
$C exec postfix postfix check
$C exec postfix postconf -n
$C exec postfix postconf -M

# One lookup per table. Each should print a value for data that exists.
$C exec postfix postmap -q example.org pgsql:/etc/postfix/pgsql/domains.cf
$C exec postfix postmap -q hana@example.org pgsql:/etc/postfix/pgsql/mailboxes.cf
$C exec postfix postmap -q sales@example.org pgsql:/etc/postfix/pgsql/aliases.cf
$C exec postfix postmap -q hana@example.org pgsql:/etc/postfix/pgsql/sender-logins.cf

# Dovecot: prints the settings in force, or the line with the error.
$C exec dovecot doveconf -n
# What Dovecot knows about a mailbox (home directory, quota).
$C exec dovecot doveadm user hana@example.org
# Compile the administrator Sieve scripts.
$C exec dovecot sievec /etc/dovecot/sieve/spam-to-junk.sieve

# Rspamd: "syntax OK" or the error.
$C exec rspamd rspamadm configtest
# The settings Rspamd ended up with for DKIM signing.
$C exec rspamd rspamadm configdump dkim_signing

# Caddy.
$C exec caddy caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile

# Which certificate each mail service presents.
openssl s_client -connect "$REXO_HOSTNAME:993" -servername "$REXO_HOSTNAME" </dev/null | openssl x509 -noout -subject -issuer -dates
openssl s_client -connect "$REXO_HOSTNAME:587" -starttls smtp -servername "$REXO_HOSTNAME" </dev/null | openssl x509 -noout -subject -issuer -dates
```

A server must also pass an open-relay test from outside: connect to port 25
from another network and try to send from and to addresses on domains this
server does not host. It must answer `554 5.7.1 … Relay access denied`.

## Things to know

- **DKIM key permissions.** The API writes keys with mode 640. Rspamd runs as
  uid 11333 and is given the extra groups 0 and 1000 in `compose.yaml` so it
  can read keys written by root or by the `node` user. If the API runs as a
  different user, change `group_add` to that user's group.
- **Blocklist lookups.** Rspamd resolves DNS through Docker's resolver, which
  forwards to the host's. If the host uses a large public resolver, most DNS
  blocklists refuse the queries and those checks silently do nothing.
- **Sieve `redirect` and `vacation`.** Dovecot has no outgoing mail path
  configured yet, so these two actions fail and are logged. Filing into
  folders, flags and `discard` work.
- **Quota.** A message for a full mailbox is accepted by Postfix and then
  bounced by Dovecot. It is not refused during the SMTP conversation.
- **From header.** Postfix checks the envelope sender against the login.
  The visible From header is not checked; a message whose From domain differs
  from its envelope sender's domain is sent without a DKIM signature.
- **Filter outage.** While Rspamd is unreachable, Postfix answers with a
  temporary error (`milter_default_action = tempfail`) and senders retry.
