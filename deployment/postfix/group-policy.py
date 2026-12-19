#!/usr/bin/env python3
"""Rexo.email group policy service for Postfix.

Decides, while the sender is still connected, whether a message may go to a
group address (team@example.org) and whether it must wait for a moderator.
Postfix asks it for every recipient (check_policy_service in main.cf, on
port 25 and on the submission ports); everything that is not a group gets
DUNNO at once and Postfix carries on with its own checks.

    sender not allowed by the group's policy  -> REJECT (5.7.1)
    moderated group, sender is not a moderator -> HOLD (Postfix's hold queue;
                                                  released or deleted later
                                                  through the queue agent)
    otherwise                                  -> DUNNO

The rules come from two read-only views, read as rexo_mail:
mail_group_policies (one row per group), mail_group_senders (the envelope
senders each group accepts) and mail_group_moderators. Internal senders are
taken from mail_sender_logins, the same rows Postfix uses for
reject_sender_login_mismatch, so a sender address that passed the sender
checks really belongs to whoever is sending. Moderators are recognised by
the mailbox they signed in as (sasl_username), never by the envelope sender:
several people may be allowed to send as one address, and mail that did not
sign in (port 25, Dovecot's filters) is never from a moderator.

Listens on 127.0.0.1 only. Speaks the Postfix policy delegation protocol
(name=value lines, a blank line ends a request). Answers DEFER when the
database cannot be reached, so mail is retried rather than wrongly refused
or wrongly let through.
"""

import os
import socketserver
import sys
import threading

BIND = os.environ.get("REXO_GROUP_POLICY_BIND", "127.0.0.1")
PORT = int(os.environ.get("REXO_GROUP_POLICY_PORT", "10041"))
RECIPIENT_DELIMITER = "+"
MAX_REQUEST_BYTES = 64 * 1024

QUERY = """
SELECT p.policy, p.moderated,
  EXISTS (SELECT 1 FROM mail_group_senders s
          WHERE s.address = p.address AND s.sender IN (%(sender)s, %(sender_domain)s)) AS allowed,
  EXISTS (SELECT 1 FROM mail_group_moderators m
          WHERE m.address = p.address AND m.login = %(login)s) AS moderator
FROM mail_group_policies p
WHERE p.address = %(recipient)s
"""

REJECT = "REJECT 5.7.1 You are not allowed to send to this group address"
HOLD = "HOLD Waiting for a moderator of this group"
DEFER = "DEFER_IF_PERMIT 4.3.0 Group rules cannot be checked right now, please try again later"


def log(message):
    sys.stdout.write("group-policy: %s\n" % message)
    sys.stdout.flush()


def base_address(address):
    """Lowercase, without a +extension or trailing dot: team+urgent@example.org. -> team@example.org."""
    address = address.strip().lower()
    local, at, domain = address.rpartition("@")
    if not at:
        return address
    # Postfix ignores a trailing dot in the domain (team@example.org.), so
    # the lookup must too, or the group's rules would not be found.
    domain = domain.rstrip(".")
    if RECIPIENT_DELIMITER in local:
        local = local.split(RECIPIENT_DELIMITER, 1)[0]
    return "%s@%s" % (local, domain)


def decide(row):
    """Turns one mail_group_policies row (or None) into a Postfix action."""
    if row is None:
        return "DUNNO"
    policy, moderated, allowed, moderator = row
    if policy != "anyone" and not allowed and not moderator:
        return REJECT
    if moderated and not moderator:
        return HOLD
    return "DUNNO"


class Database:
    """One connection per handler thread, opened lazily and reopened after an error."""

    def __init__(self):
        self.local = threading.local()

    def connect(self):
        import psycopg2  # Imported here so the protocol code can be tested without it.

        conn = psycopg2.connect(
            host=os.environ.get("REXO_DB_HOST", "postgres"),
            dbname="rexo",
            user="rexo_mail",
            password=os.environ["REXO_DB_MAIL_PASSWORD"],
            connect_timeout=5,
            application_name="rexo-group-policy",
        )
        conn.set_session(readonly=True, autocommit=True)
        return conn

    def lookup(self, recipient, sender, login=""):
        sender_domain = "@" + sender.rpartition("@")[2] if "@" in sender else ""
        params = {"recipient": recipient, "sender": sender, "sender_domain": sender_domain, "login": login}
        for attempt in (1, 2):
            conn = getattr(self.local, "conn", None)
            try:
                if conn is None or conn.closed:
                    conn = self.connect()
                    self.local.conn = conn
                with conn.cursor() as cur:
                    cur.execute(QUERY, params)
                    return cur.fetchone()
            except Exception as exc:  # noqa: BLE001 (any database failure means "try later")
                self.local.conn = None
                try:
                    if conn is not None:
                        conn.close()
                except Exception:  # noqa: BLE001
                    pass
                if attempt == 2:
                    raise
                log("database error, reconnecting: %s" % type(exc).__name__)
        return None


DB = Database()


def answer(request):
    """The action for one policy request (a dict of attributes)."""
    if request.get("request") != "smtpd_access_policy":
        return "DUNNO"
    recipient = base_address(request.get("recipient", ""))
    if "@" not in recipient:
        return "DUNNO"
    sender = request.get("sender", "").strip().lower()
    login = request.get("sasl_username", "").strip().lower()
    try:
        row = DB.lookup(recipient, sender, login)
    except Exception as exc:  # noqa: BLE001
        log("cannot check %s: %s" % (recipient, type(exc).__name__))
        return DEFER
    action = decide(row)
    if action != "DUNNO":
        log("%s from <%s> to <%s>" % (action.split(" ", 1)[0], sender, recipient))
    return action


class Handler(socketserver.StreamRequestHandler):
    timeout = 300  # Postfix keeps policy connections open between requests.

    def handle(self):
        while True:
            request = {}
            size = 0
            while True:
                line = self.rfile.readline(4096)
                if not line:
                    return
                size += len(line)
                if size > MAX_REQUEST_BYTES:
                    return
                line = line.decode("utf-8", "replace").rstrip("\r\n")
                if line == "":
                    break
                name, sep, value = line.partition("=")
                if sep:
                    request[name] = value
            action = answer(request)
            self.wfile.write(("action=%s\n\n" % action).encode("utf-8"))
            self.wfile.flush()


class Server(socketserver.ThreadingTCPServer):
    daemon_threads = True
    allow_reuse_address = True


def main():
    if not os.environ.get("REXO_DB_MAIL_PASSWORD"):
        sys.stderr.write("group-policy: REXO_DB_MAIL_PASSWORD is not set; not starting\n")
        return 78
    server = Server((BIND, PORT), Handler)
    log("listening on %s:%d" % (BIND, PORT))
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
