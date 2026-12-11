# Rexo.email: PostSRSd, the sender rewriting (SRS) daemon Postfix asks when
# it forwards mail to another server.
#
# Debian 13 "trixie" itself ships PostSRSd 1.10, which has no socketmap
# interface. The 2.x series is taken from trixie-backports and pinned to an
# exact package version; raise it deliberately (Debian keeps only the newest
# backport, so an old pin stops building once a newer one is published).
FROM debian:trixie-20261123-slim

ARG POSTSRSD_VERSION=2.4.1-1~bpo13+1

RUN set -eux; \
    export DEBIAN_FRONTEND=noninteractive; \
    printf '%s\n' \
        'Types: deb' \
        'URIs: http://deb.debian.org/debian' \
        'Suites: trixie-backports' \
        'Components: main' \
        'Signed-By: /usr/share/keyrings/debian-archive-keyring.gpg' \
        > /etc/apt/sources.list.d/backports.sources; \
    apt-get update; \
    apt-get install -y --no-install-recommends -t trixie-backports "postsrsd=${POSTSRSD_VERSION}"; \
    rm -rf /var/lib/apt/lists/*; \
    # The package generates a secret of its own on install. Ours comes from
    # the installer (REXO_SRS_SECRET) and is written at start instead.
    rm -f /etc/postsrsd.secret /etc/postsrsd.conf; \
    mkdir -p /var/lib/postsrsd; \
    postsrsd -v

COPY entrypoint.sh /usr/local/bin/rexo-postsrsd-entrypoint
RUN chmod 755 /usr/local/bin/rexo-postsrsd-entrypoint

# Socketmap for Postfix. Compose keeps it on the private rexo_srs network,
# which only Postfix shares.
EXPOSE 10003

ENTRYPOINT ["/usr/local/bin/rexo-postsrsd-entrypoint"]
