# Rexo.email: Dovecot (IMAP, LMTP delivery, sign-in for Postfix, Sieve).
#
# Debian 13 "trixie" ships Dovecot 2.4.1, which dovecot.conf is written for.
# The 2.4 configuration language is not compatible with 2.3, so do not move
# this image to another Debian release without rewriting the configuration.
# The base image is pinned to a dated snapshot tag; raise it deliberately.
FROM debian:trixie-20261123-slim

# The owner of every mailbox on the mail volume. The ids are part of the
# contract with the rest of Rexo and must be created before any package
# could claim them.
RUN set -eux; \
    groupadd --gid 5000 vmail; \
    useradd --uid 5000 --gid 5000 --home-dir /var/vmail --no-create-home --shell /usr/sbin/nologin vmail

# rspamd is installed only for its `rspamc` client, which the spam-training
# program uses to talk to the Rspamd container. The daemon is never started.
# The packaged example configuration is removed; ours replaces it as a whole.
RUN set -eux; \
    export DEBIAN_FRONTEND=noninteractive; \
    apt-get update; \
    apt-get install -y --no-install-recommends \
        dovecot-core \
        dovecot-imapd \
        dovecot-lmtpd \
        dovecot-pgsql \
        dovecot-sieve \
        dovecot-managesieved \
        rspamd \
        ca-certificates \
        openssl \
        # sharing: psql for the ACL sync loop (reads the mail_acl view)
        postgresql-client \
        # migration-backup-release: the migration agent
        python3; \
    rm -rf /var/lib/apt/lists/*; \
    rm -rf /etc/dovecot/conf.d /etc/dovecot/dovecot.conf

COPY dovecot.conf /etc/dovecot/dovecot.conf
# Settings added by individual features; dovecot.conf includes each file by name.
COPY conf.d/ /etc/dovecot/conf.d/
COPY sieve/ /etc/dovecot/sieve/
COPY sieve-pipe/ /usr/local/lib/rexo/sieve-pipe/
COPY entrypoint.sh /usr/local/bin/rexo-dovecot-entrypoint
COPY tls-sync.sh /usr/local/bin/rexo-tls-sync
# sharing: writes dovecot-acl files from the mail_acl view
COPY sharing-sync.sh /usr/local/bin/rexo-sharing-sync
# --- migration-backup-release: the agent that copies mail in from other
# providers and imports mailboxes restored from remote backups.
COPY migration-agent.py /usr/local/bin/rexo-migration-agent

RUN set -eux; \
    chmod 644 /etc/dovecot/dovecot.conf /etc/dovecot/sieve/*.sieve /etc/dovecot/conf.d/*.conf; \
    chmod 755 /etc/dovecot/conf.d; \
    chmod 755 /etc/dovecot/sieve /usr/local/lib/rexo/sieve-pipe /usr/local/lib/rexo/sieve-pipe/rspamd-learn; \
    chmod 755 /usr/local/bin/rexo-dovecot-entrypoint /usr/local/bin/rexo-tls-sync /usr/local/bin/rexo-sharing-sync /usr/local/bin/rexo-migration-agent; \
    mkdir -p /var/lib/rexo/restore; \
    mkdir -p /etc/rexo/tls /var/vmail; \
    chown vmail:vmail /var/vmail; \
    chmod 770 /var/vmail

# 143 IMAP (internal, STARTTLS), 993 IMAPS, 24 LMTP, 12345 sign-in for
# Postfix, 4190 ManageSieve, 4191 ManageSieve for webmail (internal),
# 8028 migration agent (API only; 8026 is the mail-ops agent in the Postfix
# container). Only 993 and 4190 are published by Compose.
EXPOSE 143 993 24 12345 4190 4191 8028

VOLUME ["/var/vmail"]

ENTRYPOINT ["/usr/local/bin/rexo-dovecot-entrypoint"]
