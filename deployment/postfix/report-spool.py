#!/usr/bin/env python3
"""Rexo.email: store one incoming DMARC or TLS report for the API.

Postfix runs this through the rexo-reports pipe transport (master.cf) as the
unprivileged user rexo-reports, with the message on standard input and the
report kind ("dmarc" or "tlsrpt") as the only argument. The message is
written to the spool directory under a new name; the API collects it through
the mail-ops agent, parses it and deletes it.

Nothing here parses the message: that happens in the API, with strict limits.
This only refuses what is obviously too much:

  * a message over MAX_MESSAGE_BYTES is dropped (and logged), because no
    report needs that much and bouncing it could send mail to a forged
    sender;
  * while the spool already holds MAX_SPOOLED files or MAX_SPOOL_BYTES, the
    message is deferred (exit 75): Postfix keeps it and tries again later,
    so a stopped API never loses reports and never fills the disk.
"""

import os
import secrets
import sys
import time

SPOOL = os.environ.get("REXO_REPORT_SPOOL", "/var/lib/rexo/mail-ops/reports")
KINDS = ("dmarc", "tlsrpt")
MAX_MESSAGE_BYTES = 10 * 1024 * 1024
MAX_SPOOLED = 2000
MAX_SPOOL_BYTES = 512 * 1024 * 1024

EX_OK = 0
EX_USAGE = 64
EX_TEMPFAIL = 75


def log(message):
    # Postfix records a pipe command's standard error in the mail log when
    # it fails; on success it is discarded, which is fine.
    sys.stderr.write("rexo-report-spool: %s\n" % message)


def spool_usage(directory):
    count = 0
    total = 0
    with os.scandir(directory) as entries:
        for entry in entries:
            if entry.is_file(follow_symlinks=False):
                count += 1
                total += entry.stat(follow_symlinks=False).st_size
    return count, total


def main(argv):
    if len(argv) != 2 or argv[1] not in KINDS:
        log("expected one argument: dmarc or tlsrpt")
        return EX_USAGE
    kind = argv[1]
    incoming = os.path.join(SPOOL, "new")
    staging = os.path.join(SPOOL, "tmp")

    try:
        count, total = spool_usage(incoming)
    except OSError as exc:
        log("spool not available: %s" % exc)
        return EX_TEMPFAIL
    if count >= MAX_SPOOLED or total >= MAX_SPOOL_BYTES:
        log("spool is full (%d files); trying again later" % count)
        return EX_TEMPFAIL

    data = sys.stdin.buffer.read(MAX_MESSAGE_BYTES + 1)
    if len(data) > MAX_MESSAGE_BYTES:
        log("a %s report over %d bytes was dropped" % (kind, MAX_MESSAGE_BYTES))
        return EX_OK

    # <milliseconds>-<random>.<kind>: sorts by arrival, never collides, and
    # matches the only pattern the agent accepts as an id.
    name = "%013d-%s.%s" % (int(time.time() * 1000), secrets.token_hex(8), kind)
    temporary = os.path.join(staging, name)
    final = os.path.join(incoming, name)
    try:
        fd = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        with os.fdopen(fd, "wb") as handle:
            handle.write(data)
            handle.flush()
            os.fsync(handle.fileno())
        # Renamed into place only when complete, so the agent never serves
        # half a message.
        os.rename(temporary, final)
    except OSError as exc:
        log("could not store the report: %s" % exc)
        try:
            os.unlink(temporary)
        except OSError:
            pass
        return EX_TEMPFAIL
    return EX_OK


if __name__ == "__main__":
    sys.exit(main(sys.argv))
