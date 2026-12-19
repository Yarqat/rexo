# Rexo.email: calendars and contacts (CalDAV and CardDAV) with Radicale.
#
# Passwords are not stored here: Radicale asks Dovecot, so people sign in to
# their calendars and address books with their mailbox address and password.
# The base image and every version below are pinned; raise them deliberately.
FROM python:3.13.18-alpine3.25

# Logs go straight to the container output, and nothing tries to write
# bytecode next to the installed packages (the root filesystem is read-only
# at run time).
ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1

# An unprivileged owner for the stored calendars and contacts. 10001 is the
# API's user; 10002 keeps the two apart.
RUN set -eux; \
    addgroup -S -g 10002 radicale; \
    adduser -S -D -H -u 10002 -G radicale -h /var/lib/radicale -s /sbin/nologin radicale

# cheroot is the HTTP/1.1 server Radicale's documentation recommends for
# production; the built-in one answers HTTP/1.0, closes the connection after
# every request and warns at start that it is for testing only.
RUN pip install --no-cache-dir "radicale[cheroot]==3.9.3" "cheroot==11.1.2"

COPY config /etc/radicale/config

# The storage folder is created here, owned by radicale, so the named volume
# mounted over it starts with the same owner and mode.
RUN set -eux; \
    chmod 644 /etc/radicale/config; \
    mkdir -p /var/lib/radicale/collections; \
    chown -R radicale:radicale /var/lib/radicale; \
    chmod 700 /var/lib/radicale/collections

USER radicale

EXPOSE 5232

VOLUME ["/var/lib/radicale/collections"]

ENTRYPOINT ["radicale", "--config", "/etc/radicale/config"]
