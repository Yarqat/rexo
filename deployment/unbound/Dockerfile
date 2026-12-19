# Rexo.email: a private recursive DNS resolver (Unbound).
#
# Rspamd's blocklist checks (Spamhaus and the others in its rbl module) only
# answer queries that come from a mail server's own resolver: queries that
# arrive through a large public resolver are refused or answered with an
# error code, and the checks silently do nothing. This resolver asks the
# root and authoritative servers itself, from this server's address, and
# validates DNSSEC. It forwards nothing to any public resolver.
#
# Debian 13 "trixie" ships Unbound 1.22, which unbound.conf is written for.
# The base image is pinned to a dated snapshot tag, like the Postfix and
# Dovecot images; raise it deliberately to pick up newer packages.
FROM debian:trixie-20261123-slim

# dns-root-data: the root servers' addresses and the DNSSEC root key, kept
#   current by Debian, so nothing has to be downloaded at start.
# ldnsutils: `drill`, for the health check and `rexo doctor`.
RUN set -eux; \
    export DEBIAN_FRONTEND=noninteractive; \
    apt-get update; \
    apt-get install -y --no-install-recommends \
        unbound \
        dns-root-data \
        ldnsutils \
        ca-certificates; \
    rm -rf /var/lib/apt/lists/* /etc/unbound/unbound.conf.d

COPY unbound.conf /etc/unbound/unbound.conf
COPY entrypoint.sh /usr/local/bin/rexo-unbound-entrypoint

RUN set -eux; \
    chmod 644 /etc/unbound/unbound.conf; \
    chmod 755 /usr/local/bin/rexo-unbound-entrypoint; \
    mkdir -p /var/lib/unbound; \
    chown unbound:unbound /var/lib/unbound

EXPOSE 53/udp 53/tcp

ENTRYPOINT ["/usr/local/bin/rexo-unbound-entrypoint"]
