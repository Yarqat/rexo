#!/usr/bin/env python3
"""Rexo.email Postfix queue agent.

A very small HTTP service that lets the API look at and manage the Postfix
mail queue without giving it a shell or the Docker socket. It listens on
port 8025 on the private container network only.

Every request must carry `Authorization: Bearer $REXO_QUEUE_AGENT_TOKEN`.

    GET    /queue             JSON array, one object per `postqueue -j` line
    POST   /queue/flush       postqueue -f
    POST   /queue/<id>/retry  postqueue -i <id>
    DELETE /queue/<id>        postsuper -d <id>
    GET    /health            no token needed; says only that the agent runs

    Added for group moderation (sharing):
    GET    /held                messages in the hold queue, each with its
                                sender, original recipients, From and Subject
    POST   /queue/<id>/release  postsuper -H <id> (deliver a held message)

Only the Python standard library is used. Commands are run with a fixed
argument list and never through a shell, and a queue id is accepted only if
it matches the pattern below, so nothing from a request can become a command
or an option.
"""

import email.header
import hashlib
import hmac
import json
import os
import re
import subprocess
import sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

# Postfix short queue ids: upper-case hexadecimal.
QUEUE_ID = re.compile(r"[A-F0-9]{6,20}")
ITEM_PATH = re.compile(r"/queue/([^/]+)")
RETRY_PATH = re.compile(r"/queue/([^/]+)/retry")
RELEASE_PATH = re.compile(r"/queue/([^/]+)/release")

POSTQUEUE = os.environ.get("REXO_POSTQUEUE_BIN", "/usr/sbin/postqueue")
POSTSUPER = os.environ.get("REXO_POSTSUPER_BIN", "/usr/sbin/postsuper")
POSTCAT = os.environ.get("REXO_POSTCAT_BIN", "/usr/sbin/postcat")
# The most held messages GET /held reads; each one costs a postcat run.
MAX_HELD = 500
BIND = os.environ.get("REXO_QUEUE_AGENT_BIND", "0.0.0.0")
PORT = int(os.environ.get("REXO_QUEUE_AGENT_PORT", "8025"))

COMMAND_TIMEOUT_SECONDS = 30
MAX_BODY_BYTES = 4096
MIN_TOKEN_LENGTH = 16

# A fixed, minimal environment for the Postfix commands.
COMMAND_ENV = {"PATH": "/usr/sbin:/usr/bin:/sbin:/bin", "LC_ALL": "C"}


class CommandFailed(Exception):
    """A Postfix command exited with an error or did not finish in time."""


def run(argv):
    """Run a Postfix command and return (stdout, stderr) as text."""
    try:
        done = subprocess.run(
            argv,
            stdin=subprocess.DEVNULL,
            capture_output=True,
            timeout=COMMAND_TIMEOUT_SECONDS,
            env=COMMAND_ENV,
            check=False,
        )
    except (OSError, subprocess.TimeoutExpired) as exc:
        raise CommandFailed(str(exc)) from exc
    stdout = done.stdout.decode("utf-8", "replace")
    stderr = done.stderr.decode("utf-8", "replace")
    if done.returncode != 0:
        raise CommandFailed(stderr.strip() or "exit status %d" % done.returncode)
    return stdout, stderr


def decode_header_value(value):
    """Turns =?utf-8?...?= encoded words into text; leaves anything odd as it was."""
    try:
        return str(email.header.make_header(email.header.decode_header(value)))
    except Exception:  # noqa: BLE001 (a broken header is shown as written)
        return value


def parse_postcat(text):
    """Original recipients from the envelope, From and Subject from the headers of `postcat -e -h` output."""
    originals = []
    headers = {}
    in_headers = False
    current = None
    for line in text.splitlines():
        if line.startswith("*** "):
            in_headers = "HEADER" in line or "MESSAGE CONTENTS" in line
            current = None
            continue
        if not in_headers:
            key, sep, value = line.partition(":")
            if sep and key.strip() == "original_recipient":
                address = value.strip().lower()
                if address and address not in originals:
                    originals.append(address)
            continue
        if line == "":
            in_headers = False
            current = None
            continue
        if line[:1] in (" ", "\t") and current is not None:
            headers[current] += " " + line.strip()
            continue
        key, sep, value = line.partition(":")
        name = key.strip().lower()
        if sep and name in ("from", "subject") and name not in headers:
            headers[name] = value.strip()
            current = name
        else:
            current = None
    return {
        "original_recipients": originals,
        "from": decode_header_value(headers.get("from", ""))[:998],
        "subject": decode_header_value(headers.get("subject", ""))[:998],
    }


def held_details(queue_id):
    stdout, _ = run([POSTCAT, "-e", "-h", "-q", queue_id])
    return parse_postcat(stdout)


def token_digest(value):
    return hashlib.sha256(value.encode("utf-8", "replace")).digest()


class Handler(BaseHTTPRequestHandler):
    server_version = "rexo-queue-agent"
    sys_version = ""
    # Drop clients that connect and then send nothing.
    timeout = 15

    expected_digest = b""

    # --- helpers ------------------------------------------------------------

    def log_message(self, format, *args):  # noqa: A002 (name fixed by the base class)
        # Request line and status only. Headers are never logged, so the
        # token cannot end up in the log.
        sys.stdout.write("queue-agent: %s %s\n" % (self.address_string(), format % args))
        sys.stdout.flush()

    def send_json(self, status, payload):
        body = json.dumps(payload).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("Connection", "close")
        self.end_headers()
        self.wfile.write(body)

    def send_error_json(self, status, code, message):
        self.send_json(status, {"error": {"code": code, "message": message}})

    def authorized(self):
        header = self.headers.get("Authorization", "")
        scheme, _, presented = header.partition(" ")
        if scheme != "Bearer":
            presented = ""
        # Both sides are hashed first so the comparison always runs over the
        # same number of bytes, then compared in constant time.
        return hmac.compare_digest(token_digest(presented.strip()), self.expected_digest)

    def discard_body(self):
        """Read and ignore a small request body. Returns False if it is too big."""
        try:
            length = int(self.headers.get("Content-Length", "0") or "0")
        except ValueError:
            return False
        if length < 0 or length > MAX_BODY_BYTES:
            return False
        if length:
            self.rfile.read(length)
        return True

    def route(self, method):
        self.close_connection = True
        path = self.path.split("?", 1)[0]

        if method == "GET" and path == "/health":
            self.send_json(200, {"status": "ok"})
            return

        if not self.authorized():
            self.send_error_json(401, "unauthorized", "A valid queue agent token is required.")
            return

        if not self.discard_body():
            self.send_error_json(413, "body_too_large", "This endpoint does not take a request body.")
            return

        try:
            if path == "/queue":
                if method != "GET":
                    self.method_not_allowed("GET")
                    return
                self.list_queue()
                return

            if path == "/queue/flush":
                if method != "POST":
                    self.method_not_allowed("POST")
                    return
                run([POSTQUEUE, "-f"])
                self.send_json(200, {"ok": True})
                return

            match = RETRY_PATH.fullmatch(path)
            if match:
                if method != "POST":
                    self.method_not_allowed("POST")
                    return
                queue_id = self.valid_queue_id(match.group(1))
                if queue_id is None:
                    return
                run([POSTQUEUE, "-i", queue_id])
                self.send_json(200, {"ok": True, "id": queue_id})
                return

            if path == "/held":
                if method != "GET":
                    self.method_not_allowed("GET")
                    return
                self.list_held()
                return

            match = RELEASE_PATH.fullmatch(path)
            if match:
                if method != "POST":
                    self.method_not_allowed("POST")
                    return
                queue_id = self.valid_queue_id(match.group(1))
                if queue_id is None:
                    return
                self.release_message(queue_id)
                return

            match = ITEM_PATH.fullmatch(path)
            if match:
                if method != "DELETE":
                    self.method_not_allowed("DELETE")
                    return
                queue_id = self.valid_queue_id(match.group(1))
                if queue_id is None:
                    return
                self.delete_message(queue_id)
                return
        except CommandFailed as exc:
            self.send_error_json(502, "postfix_command_failed", "Postfix did not complete the request: %s" % exc)
            return

        self.send_error_json(404, "not_found", "No such endpoint.")

    def method_not_allowed(self, allowed):
        body = json.dumps(
            {"error": {"code": "method_not_allowed", "message": "Use %s for this endpoint." % allowed}}
        ).encode("utf-8")
        self.send_response(405)
        self.send_header("Allow", allowed)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Connection", "close")
        self.end_headers()
        self.wfile.write(body)

    def valid_queue_id(self, candidate):
        if QUEUE_ID.fullmatch(candidate):
            return candidate
        self.send_error_json(
            400, "invalid_queue_id", "A queue id is 6 to 20 characters, digits 0-9 and letters A-F only."
        )
        return None

    # --- actions ------------------------------------------------------------

    def list_queue(self):
        stdout, _ = run([POSTQUEUE, "-j"])
        entries = []
        for line in stdout.splitlines():
            line = line.strip()
            if not line:
                continue
            try:
                entries.append(json.loads(line))
            except ValueError as exc:
                raise CommandFailed("unreadable line in the queue listing") from exc
        self.send_json(200, entries)

    def list_held(self):
        stdout, _ = run([POSTQUEUE, "-j"])
        held = []
        for line in stdout.splitlines():
            line = line.strip()
            if not line:
                continue
            try:
                entry = json.loads(line)
            except ValueError as exc:
                raise CommandFailed("unreadable line in the queue listing") from exc
            if entry.get("queue_name") != "hold":
                continue
            queue_id = str(entry.get("queue_id", ""))
            if not QUEUE_ID.fullmatch(queue_id):
                continue
            if len(held) >= MAX_HELD:
                break
            try:
                details = held_details(queue_id)
            except CommandFailed:
                # Released or deleted while we were looking: leave it out.
                continue
            held.append(
                {
                    "queue_id": queue_id,
                    "arrival_time": entry.get("arrival_time"),
                    "message_size": entry.get("message_size"),
                    "sender": entry.get("sender", ""),
                    "recipients": [r.get("address", "") for r in entry.get("recipients", []) if isinstance(r, dict)],
                    **details,
                }
            )
        self.send_json(200, held)

    def release_message(self, queue_id):
        # postsuper reports on standard error, e.g. "postsuper: Released from hold: 1 message".
        _, stderr = run([POSTSUPER, "-H", queue_id])
        found = re.search(r"Released from hold: (\d+) message", stderr)
        released = int(found.group(1)) if found else 0
        if released == 0:
            self.send_error_json(404, "message_not_found", "There is no held message with that id.")
            return
        self.send_json(200, {"ok": True, "id": queue_id, "released": released})

    def delete_message(self, queue_id):
        # postsuper reports on standard error, e.g. "postsuper: Deleted: 1 message".
        _, stderr = run([POSTSUPER, "-d", queue_id])
        found = re.search(r"Deleted: (\d+) message", stderr)
        deleted = int(found.group(1)) if found else 0
        if deleted == 0:
            self.send_error_json(404, "message_not_found", "There is no message with that id in the queue.")
            return
        self.send_json(200, {"ok": True, "id": queue_id, "deleted": deleted})

    # --- HTTP methods -------------------------------------------------------

    def do_GET(self):  # noqa: N802 (name fixed by the base class)
        self.route("GET")

    def do_POST(self):  # noqa: N802
        self.route("POST")

    def do_DELETE(self):  # noqa: N802
        self.route("DELETE")

    def do_PUT(self):  # noqa: N802
        self.route("PUT")

    def do_PATCH(self):  # noqa: N802
        self.route("PATCH")


def main():
    token = os.environ.get("REXO_QUEUE_AGENT_TOKEN", "")
    if len(token) < MIN_TOKEN_LENGTH:
        sys.stderr.write(
            "queue-agent: REXO_QUEUE_AGENT_TOKEN is missing or shorter than %d characters; not starting\n"
            % MIN_TOKEN_LENGTH
        )
        return 78
    Handler.expected_digest = token_digest(token)

    server = ThreadingHTTPServer((BIND, PORT), Handler)
    server.daemon_threads = True
    sys.stdout.write("queue-agent: listening on %s:%d\n" % (BIND, PORT))
    sys.stdout.flush()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
