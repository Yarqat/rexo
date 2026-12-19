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
        python3-psycopg2 \
        libsasl2-modules; \
    rm -rf /var/lib/apt/lists/*

COPY main.cf master.cf /etc/postfix/
COPY entrypoint.sh /usr/local/bin/rexo-postfix-entrypoint
COPY tls-sync.sh /usr/local/bin/rexo-tls-sync
# Sender trust: header_checks table written at start from REXO_HOSTNAME.
COPY auth-results-checks.sh /usr/local/bin/rexo-auth-results-checks
COPY queue-agent.py /usr/local/bin/rexo-queue-agent
# sharing: who may send to groups, and moderation
COPY group-policy.py /usr/local/bin/rexo-group-policy
COPY delivery-agent.py /usr/local/bin/rexo-delivery-agent
# campaigns: delivery reports for sending subdomains go to the API.
COPY campaign-recipients.regexp /etc/postfix/campaign-recipients.regexp
COPY campaign-inbound.py /usr/local/bin/rexo-campaign-inbound

RUN set -eux; \
    chmod 644 /etc/postfix/main.cf /etc/postfix/master.cf; \
    chmod 755 /usr/local/bin/rexo-postfix-entrypoint /usr/local/bin/rexo-tls-sync /usr/local/bin/rexo-auth-results-checks /usr/local/bin/rexo-queue-agent /usr/local/bin/rexo-group-policy /usr/local/bin/rexo-delivery-agent; \
    mkdir -p /etc/rexo/tls /var/log/rexo-postfix; \
    chmod 644 /etc/postfix/campaign-recipients.regexp; \
    chmod 755 /usr/local/bin/rexo-campaign-inbound; \
    useradd --system --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin rexocampaign

# --- mail-ops ---
# libsasl2-modules (above) gives the Postfix SMTP client the PLAIN and LOGIN
# sign-in methods relays ask for. rexo-reports is the unprivileged user the
# report pipe runs as (pipe(8) refuses root and the postfix user).
COPY rexo-mailops/ /etc/postfix/rexo-mailops/
COPY mailops-agent.py /usr/local/bin/rexo-mailops-agent
COPY report-spool.py /usr/local/bin/rexo-report-spool
RUN set -eux; \
    useradd --system --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin rexo-reports; \
    chmod 644 /etc/postfix/rexo-mailops/*; \
    chmod 755 /usr/local/bin/rexo-mailops-agent /usr/local/bin/rexo-report-spool

# 25 server-to-server, 465 and 587 for mail clients, 8025 queue agent and
# 8026 mail-ops agent (both internal), 10587 webmail's own submission
# listener (internal, access controls).
EXPOSE 25 465 587 8025 8026 10587

# --- multi-ip ---
# Sending from several public addresses (outbound-ips.sh, run by the
# entrypoint). iproute2 gives it `ip` for the per-address routes; with one
# address the script changes nothing.
RUN set -eux; \
    export DEBIAN_FRONTEND=noninteractive; \
    apt-get update; \
    apt-get install -y --no-install-recommends iproute2; \
    rm -rf /var/lib/apt/lists/*
COPY outbound-ips.sh /usr/local/bin/rexo-outbound-ips
RUN chmod 755 /usr/local/bin/rexo-outbound-ips

VOLUME ["/var/spool/postfix", "/var/log/rexo-postfix"]

ENTRYPOINT ["/usr/local/bin/rexo-postfix-entrypoint"]
