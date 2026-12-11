# Rexo.email: remote backups with restic (S3-compatible storage or SFTP).
#
# restic is downloaded from its GitHub release and checked against the
# SHA-256 published with that release before it is installed. To move to a
# newer restic, change RESTIC_VERSION and both checksums together (from the
# release's SHA256SUMS file), and read restic's changelog first.
FROM debian:trixie-20261123-slim

ARG RESTIC_VERSION=0.20.0
ARG RESTIC_SHA256_AMD64=0ccd9fa7885074a24603b051e01bf9bd8b5e45d6a1791e9d9887e9e9372107f7
ARG RESTIC_SHA256_ARM64=1188daded239bccb5952a01d2ad33e77a0d3dc34f9d9fc1e7fdda618d44938ef

# postgresql-client is version 17 on trixie, matching the database server.
# openssh-client is for SFTP repositories; python3 runs the agent.
RUN set -eux; \
    export DEBIAN_FRONTEND=noninteractive; \
    apt-get update; \
    apt-get install -y --no-install-recommends \
        ca-certificates \
        curl \
        bzip2 \
        openssh-client \
        postgresql-client \
        python3; \
    arch="$(dpkg --print-architecture)"; \
    case "$arch" in \
        amd64) sum="$RESTIC_SHA256_AMD64" ;; \
        arm64) sum="$RESTIC_SHA256_ARM64" ;; \
        *) echo "unsupported architecture: $arch" >&2; exit 1 ;; \
    esac; \
    curl -fsSL --proto '=https' -o /tmp/restic.bz2 \
        "https://github.com/restic/restic/releases/download/v${RESTIC_VERSION}/restic_${RESTIC_VERSION}_linux_${arch}.bz2"; \
    echo "${sum}  /tmp/restic.bz2" | sha256sum -c -; \
    bunzip2 /tmp/restic.bz2; \
    install -m 0755 /tmp/restic /usr/local/bin/restic; \
    rm -f /tmp/restic; \
    restic version; \
    apt-get purge -y --auto-remove curl bzip2; \
    rm -rf /var/lib/apt/lists/*

COPY backup-agent.py /usr/local/bin/rexo-backup-agent

RUN set -eux; \
    chmod 755 /usr/local/bin/rexo-backup-agent; \
    mkdir -p /volumes /staging /restore /var/cache/rexo-backup/restic /run/rexo-backup; \
    chmod 700 /staging /run/rexo-backup

# 8027: the agent, on the private network shared with the API only.
EXPOSE 8027

ENTRYPOINT ["/usr/local/bin/rexo-backup-agent"]
