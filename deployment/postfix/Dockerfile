# Rexo.email: Postfix (SMTP in and out) with the queue agent.
#
# Debian 13 "trixie" ships Postfix 3.10, which main.cf and master.cf are
# written for. The base image is pinned to a dated snapshot tag; raise it
# deliberately to pick up newer packages.
FROM debian:trixie-20261123-slim

# "No configuration" stops the package from generating its own main.cf.
# The image's configuration is copied in below instead.
RUN set -eux; \
    export DEBIAN_FRONTEND=noninteractive; \
    echo "postfix postfix/main_mailer_type select No configuration" | debconf-set-selections; \
    apt-get update; \
    apt-get install -y --no-install-recommends \
        postfix \
        postfix-pgsql \
        ca-certificates \
        openssl \
        python3 \
        # sharing: the group policy service reads the mail views with it
        python3-psycopg2; \
    rm -rf /var/lib/apt/lists/*

COPY main.cf master.cf /etc/postfix/
COPY entrypoint.sh /usr/local/bin/rexo-postfix-entrypoint
COPY tls-sync.sh /usr/local/bin/rexo-tls-sync
COPY queue-agent.py /usr/local/bin/rexo-queue-agent
# sharing: who may send to groups, and moderation
COPY group-policy.py /usr/local/bin/rexo-group-policy
COPY delivery-agent.py /usr/local/bin/rexo-delivery-agent

RUN set -eux; \
    chmod 644 /etc/postfix/main.cf /etc/postfix/master.cf; \
    chmod 755 /usr/local/bin/rexo-postfix-entrypoint /usr/local/bin/rexo-tls-sync /usr/local/bin/rexo-queue-agent /usr/local/bin/rexo-group-policy /usr/local/bin/rexo-delivery-agent; \
    mkdir -p /etc/rexo/tls /var/log/rexo-postfix

# 25 server-to-server, 465 and 587 for mail clients, 8025 queue agent (internal).
EXPOSE 25 465 587 8025

VOLUME ["/var/spool/postfix", "/var/log/rexo-postfix"]

ENTRYPOINT ["/usr/local/bin/rexo-postfix-entrypoint"]
