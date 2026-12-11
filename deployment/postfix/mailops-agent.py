#!/usr/bin/env python3
"""Rexo.email mail-ops agent.

A small HTTP service inside the Postfix container for the API's mail-ops
features: collected DMARC and TLS reports, mail held for review, the
outbound relay maps, and a few messages the server sends itself (the daily
held-mail summary). It listens on port 8026 on the private container
network only and needs the same token as the queue agent:
`Authorization: Bearer $REXO_QUEUE_AGENT_TOKEN`.

    GET    /health                 no token needed
    GET    /reports                spooled reports, oldest first
    GET    /reports/<id>           one report message (raw bytes)
    DELETE /reports/<id>           remove it once the API has stored it
    GET    /relay                  {"hash"} of the relay settings in force
    PUT    /relay                  write the relay maps and reload Postfix
    POST   /relay/test             try a relay now and send one test message
    GET    /hold                   messages on hold (postqueue -j, hold only)
    GET    /hold/<id>              one held message (headers and body)
    POST   /hold/<id>/release      postsuper -H <id>: deliver it
    DELETE /hold/<id>              postsuper -d <id> hold
    POST   /send                   hand one message to sendmail

Only the Python standard library is used. Commands run with fixed argument
lists, never through a shell. Every value from a request is checked against
a strict pattern before it reaches a file or a command line, so nothing can
add a line to a Postfix map or an option to a command.
"""

import hashlib
import hmac
import ipaddress
import json
import os
import re
import smtplib
import socket
import ssl
import subprocess
import sys
from email.message import EmailMessage
from email.utils import formatdate, make_msgid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

QUEUE_ID = re.compile(r"[A-F0-9]{6,20}")
REPORT_ID = re.compile(r"[0-9]{13}-[0-9a-f]{16}\.(dmarc|tlsrpt)")
DOMAIN = re.compile(r"(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]([a-z0-9-]{0,61}[a-z0-9])?")
LOCAL_PART = re.compile(r"[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+(\.[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+)*")
USERNAME = re.compile(r"[\x21-\x39\x3b-\x7e]{1,256}")  # printable, no space, no colon
PASSWORD = re.compile(r"[\x21-\x7e]([\x20-\x7e]{0,510}[\x21-\x7e])?")  # printable, no edge spaces

POSTQUEUE = os.environ.get("REXO_POSTQUEUE_BIN", "/usr/sbin/postqueue")
POSTSUPER = os.environ.get("REXO_POSTSUPER_BIN", "/usr/sbin/postsuper")
POSTCAT = os.environ.get("REXO_POSTCAT_BIN", "/usr/sbin/postcat")
POSTFIX = os.environ.get("REXO_POSTFIX_BIN", "/usr/sbin/postfix")
SENDMAIL = os.environ.get("REXO_SENDMAIL_BIN", "/usr/sbin/sendmail")
BIND = os.environ.get("REXO_MAILOPS_BIND", "0.0.0.0")
PORT = int(os.environ.get("REXO_MAILOPS_PORT", "8026"))
STATE = os.environ.get("REXO_MAILOPS_DIR", "/var/lib/rexo/mail-ops")
# Tests only: lets the relay test reach a local fake relay.
ALLOW_PRIVATE_RELAY = os.environ.get("REXO_MAILOPS_ALLOW_PRIVATE_RELAY") == "1"

RELAY_DIR = os.path.join(STATE, "relay")
REPORTS_DIR = os.path.join(STATE, "reports", "new")

COMMAND_TIMEOUT_SECONDS = 30
SMTP_TIMEOUT_SECONDS = 20
MAX_BODY_BYTES = 2 * 1024 * 1024
MAX_HELD_MESSAGE_BYTES = 1024 * 1024
MAX_SEND_BYTES = 512 * 1024
MAX_RELAYS = 5000
MAX_LISTED_REPORTS = 100
MIN_TOKEN_LENGTH = 16

COMMAND_ENV = {"PATH": "/usr/sbin:/usr/bin:/sbin:/bin", "LC_ALL": "C"}


class CommandFailed(Exception):
    """A Postfix command exited with an error or did not finish in time."""


class BadRequest(Exception):
    """The request body does not describe something this agent will do."""

    def __init__(self, code, message):
        super().__init__(message)
        self.code = code
        self.message = message


def run(argv, stdin=None, max_output=None):
    """Run a command and return (stdout bytes, stderr text)."""
    try:
        done = subprocess.run(
            argv,
            input=stdin,
            stdin=None if stdin is not None else subprocess.DEVNULL,
            capture_output=True,
            timeout=COMMAND_TIMEOUT_SECONDS,
            env=COMMAND_ENV,
            check=False,
        )
    except (OSError, subprocess.TimeoutExpired) as exc:
        raise CommandFailed(str(exc)) from exc
    stderr = done.stderr.decode("utf-8", "replace")
    if done.returncode != 0:
        raise CommandFailed(stderr.strip() or "exit status %d" % done.returncode)
    stdout = done.stdout
    if max_output is not None and len(stdout) > max_output:
        stdout = stdout[:max_output]
    return stdout, stderr


def token_digest(value):
    return hashlib.sha256(value.encode("utf-8", "replace")).digest()


# --- relay ---------------------------------------------------------------------


def check_host(value):
    if not isinstance(value, str):
        raise BadRequest("invalid_relay", "The relay host must be a host name.")
    host = value.strip().lower()
    try:
        address = ipaddress.ip_address(host)
    except ValueError:
        address = None
    if address is not None:
        if address.version != 4:
            raise BadRequest("invalid_relay", "Give the relay as a host name or an IPv4 address.")
        return host
    if not DOMAIN.fullmatch(host):
        raise BadRequest("invalid_relay", "The relay host is not a valid host name.")
    return host


def check_port(value):
    if not isinstance(value, int) or isinstance(value, bool) or not 1 <= value <= 65535:
        raise BadRequest("invalid_relay", "The relay port must be a number from 1 to 65535.")
    return value


def check_tls(value):
    if value not in ("starttls", "tls"):
        raise BadRequest("invalid_relay", 'The TLS mode must be "starttls" or "tls".')
    return value


def check_credentials(item):
    username = item.get("username")
    password = item.get("password")
    if username is None and password is None:
        return None, None
    if not isinstance(username, str) or not USERNAME.fullmatch(username):
        raise BadRequest("invalid_relay", "The relay user name has characters that cannot be used.")
    if not isinstance(password, str) or not PASSWORD.fullmatch(password):
        raise BadRequest("invalid_relay", "The relay password has characters that cannot be used.")
    return username, password


def check_relays(body):
    if not isinstance(body, dict) or not isinstance(body.get("relays"), list):
        raise BadRequest("invalid_relay", 'Send {"relays": [...]}.')
    relays = body["relays"]
    if len(relays) > MAX_RELAYS:
        raise BadRequest("invalid_relay", "Too many relays.")
    seen = set()
    checked = []
    for item in relays:
        if not isinstance(item, dict):
            raise BadRequest("invalid_relay", "Each relay must be an object.")
        match = item.get("match")
        if match != "*":
            if not isinstance(match, str) or not DOMAIN.fullmatch(match):
                raise BadRequest("invalid_relay", "A relay must be for a domain name or for everything (*).")
        if match in seen:
            raise BadRequest("invalid_relay", "Each domain may have only one relay.")
        seen.add(match)
        username, password = check_credentials(item)
        checked.append(
            {
                "match": match,
                "host": check_host(item.get("host")),
                "port": check_port(item.get("port")),
                "tls": check_tls(item.get("tls")),
                "username": username,
                "password": password,
            }
        )
    # Domains first, the server-wide relay last: a regexp table answers with
    # the first line that matches.
    checked.sort(key=lambda r: (r["match"] == "*", r["match"]))
    return checked


def nexthop(relay):
    return "[%s]:%d" % (relay["host"], relay["port"])


def relay_files(relays):
    """The two map files for these (already checked) relays, as text."""
    head = "# Written by the Rexo mail-ops agent from the admin panel's relay settings. Do not edit.\n"
    transport = [head]
    passwords = [head]
    for relay in relays:
        service = "rexo-relay-tls" if relay["tls"] == "tls" else "rexo-relay"
        if relay["match"] == "*":
            # Every other sender, including the empty sender of bounces.
            transport.append("/./ %s:%s\n" % (service, nexthop(relay)))
            key = nexthop(relay)
        else:
            # Domain names hold only a-z, 0-9, "-" and ".", so escaping the dots
            # is all a POSIX regular expression needs.
            transport.append("/@%s$/ %s:%s\n" % (relay["match"].replace(".", "\\."), service, nexthop(relay)))
            # Keyed by sending domain, never by host, so one organisation's
            # password is never used for another organisation's mail.
            key = "@" + relay["match"]
        if relay["username"] is not None:
            passwords.append("%s %s:%s\n" % (key, relay["username"], relay["password"]))
    return "".join(transport), "".join(passwords)


def canonical_hash(relays):
    text = json.dumps(relays, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def write_private(path, text):
    """Write a root-only file in one step: temporary name, then rename."""
    temporary = path + ".tmp"
    fd = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            handle.write(text)
            handle.flush()
            os.fsync(handle.fileno())
        os.chmod(temporary, 0o600)
        os.rename(temporary, path)
    except OSError:
        try:
            os.unlink(temporary)
        except OSError:
            pass
        raise


def ensure_relay_dir():
    os.makedirs(RELAY_DIR, mode=0o700, exist_ok=True)
    os.chmod(RELAY_DIR, 0o700)


def applied_hash():
    try:
        with open(os.path.join(RELAY_DIR, "applied.sha256"), encoding="ascii") as handle:
            return handle.read().strip() or None
    except OSError:
        return None


def apply_relays(body):
    relays = check_relays(body)
    transport, passwords = relay_files(relays)
    ensure_relay_dir()
    # Passwords before the transport map: a new route never points at a
    # relay whose password is not there yet.
    write_private(os.path.join(RELAY_DIR, "sasl_passwd"), passwords)
    write_private(os.path.join(RELAY_DIR, "transport.regexp"), transport)
    digest = canonical_hash(relays)
    write_private(os.path.join(RELAY_DIR, "applied.sha256"), digest + "\n")
    run([POSTFIX, "reload"])
    return digest


def is_public(address):
    try:
        ip = ipaddress.ip_address(address)
    except ValueError:
        return False
    return ip.is_global


def check_address(value, what):
    if not isinstance(value, str) or len(value) > 254 or "@" not in value:
        raise BadRequest("invalid_address", "The %s address is not valid." % what)
    local, _, domain = value.rpartition("@")
    # Never starting with "-", so no address can ever look like a command option.
    if local.startswith("-") or not LOCAL_PART.fullmatch(local) or len(local) > 64 or not DOMAIN.fullmatch(domain.lower()):
        raise BadRequest("invalid_address", "The %s address is not valid." % what)
    return "%s@%s" % (local, domain.lower())


def test_relay(body):
    """Connect, start TLS, sign in and send one message. Returns a result dict."""
    if not isinstance(body, dict):
        raise BadRequest("invalid_relay", "Send the relay settings as an object.")
    host = check_host(body.get("host"))
    port = check_port(body.get("port"))
    tls = check_tls(body.get("tls"))
    username, password = check_credentials(body)
    sender = check_address(body.get("from"), "sender")
    recipient = check_address(body.get("to"), "recipient")

    def result(ok, stage, message):
        return {"ok": ok, "stage": stage, "message": message}

    try:
        infos = socket.getaddrinfo(host, port, socket.AF_INET, socket.SOCK_STREAM)
    except socket.gaierror:
        return result(False, "connect", "The relay host %s could not be found in DNS." % host)
    addresses = sorted({info[4][0] for info in infos})
    if not addresses:
        return result(False, "connect", "The relay host %s has no IPv4 address." % host)
    if not ALLOW_PRIVATE_RELAY and not all(is_public(a) for a in addresses):
        return result(False, "connect", "The relay host %s points to a private address, which is not allowed." % host)

    context = ssl.create_default_context()
    stage = "connect"
    try:
        if tls == "tls":
            stage = "tls"
            client = smtplib.SMTP_SSL(host, port, timeout=SMTP_TIMEOUT_SECONDS, context=context)
        else:
            client = smtplib.SMTP(host, port, timeout=SMTP_TIMEOUT_SECONDS)
        with client:
            client.ehlo()
            if tls == "starttls":
                stage = "tls"
                if not client.has_extn("starttls"):
                    return result(False, "tls", "The relay does not offer STARTTLS on port %d." % port)
                client.starttls(context=context)
                client.ehlo()
            if username is not None:
                stage = "auth"
                client.login(username, password)
            stage = "send"
            message = EmailMessage()
            message["From"] = sender
            message["To"] = recipient
            message["Subject"] = "Relay test from your Rexo mail server"
            message["Date"] = formatdate(localtime=False)
            message["Message-ID"] = make_msgid(domain=sender.rpartition("@")[2])
            message.set_content(
                "This message was sent through the relay %s:%d to check that your mail server can use it.\n"
                "If you can read this, the relay accepted and delivered it. You do not need to reply.\n" % (host, port)
            )
            client.send_message(message, from_addr=sender, to_addrs=[recipient])
    except smtplib.SMTPAuthenticationError as exc:
        return result(False, "auth", "The relay refused the user name or password (%d %s)." % (exc.smtp_code, smtp_text(exc)))
    except smtplib.SMTPNotSupportedError:
        return result(False, "auth", "The relay does not accept a user name and password on this port.")
    except smtplib.SMTPSenderRefused as exc:
        return result(False, "send", "The relay does not accept mail from %s (%d %s). Use a sender address the relay allows." % (sender, exc.smtp_code, smtp_text(exc)))
    except smtplib.SMTPRecipientsRefused as exc:
        detail = next(iter(exc.recipients.values()), (0, b""))
        return result(False, "send", "The relay refused the recipient %s (%d %s)." % (recipient, detail[0], decode(detail[1])))
    except smtplib.SMTPResponseException as exc:
        return result(False, stage, "The relay answered %d %s." % (exc.smtp_code, smtp_text(exc)))
    except ssl.SSLCertVerificationError as exc:
        return result(False, "tls", "The relay's certificate is not valid for %s (%s)." % (host, exc.verify_message or "not trusted"))
    except ssl.SSLError as exc:
        return result(False, "tls", "A secure connection to the relay could not be made (%s)." % (exc.reason or exc))
    except (socket.timeout, TimeoutError):
        return result(False, stage, "The relay did not answer in time. Check the host, the port and that this server may connect out on port %d." % port)
    except ConnectionRefusedError:
        return result(False, "connect", "The relay refused the connection on port %d." % port)
    except (OSError, smtplib.SMTPException) as exc:
        return result(False, stage, "The relay could not be used: %s" % exc)
    return result(True, "done", "The relay accepted the test message for %s." % recipient)


def decode(value):
    if isinstance(value, bytes):
        return value.decode("utf-8", "replace")
    return str(value)


def smtp_text(exc):
    return decode(exc.smtp_error).replace("\r", " ").replace("\n", " ").strip()


# --- sending -------------------------------------------------------------------


def send_message(body):
    if not isinstance(body, dict):
        raise BadRequest("invalid_message", "Send the message as an object.")
    sender = check_address(body.get("from"), "sender")
    recipients = body.get("to")
    if not isinstance(recipients, list) or not 1 <= len(recipients) <= 100:
        raise BadRequest("invalid_message", "Give between 1 and 100 recipients.")
    recipients = [check_address(r, "recipient") for r in recipients]
    text = body.get("message")
    if not isinstance(text, str) or not text or len(text.encode("utf-8")) > MAX_SEND_BYTES:
        raise BadRequest("invalid_message", "The message is missing or too large.")
    if "\x00" in text or not re.match(r"[A-Za-z0-9-]+:", text) or "\n\n" not in text.replace("\r\n", "\n"):
        raise BadRequest("invalid_message", "The message must start with its headers, then a blank line.")
    # -i: a line with a single dot does not end the message. "--" ends the
    # options, so no address can be taken for one (they are checked anyway).
    run([SENDMAIL, "-i", "-f", sender, "--"] + recipients, stdin=text.encode("utf-8"))


# --- reports -------------------------------------------------------------------


def list_reports():
    try:
        names = sorted(n for n in os.listdir(REPORTS_DIR) if REPORT_ID.fullmatch(n))
    except FileNotFoundError:
        return []
    items = []
    for name in names[:MAX_LISTED_REPORTS]:
        try:
            size = os.stat(os.path.join(REPORTS_DIR, name)).st_size
        except OSError:
            continue
        items.append({"id": name, "kind": name.rsplit(".", 1)[1], "size": size, "receivedAt": int(name[:13])})
    return items


# --- HTTP ----------------------------------------------------------------------


class Handler(BaseHTTPRequestHandler):
    server_version = "rexo-mailops-agent"
    sys_version = ""
    timeout = 30
    expected_digest = b""

    def log_message(self, format, *args):  # noqa: A002 (name fixed by the base class)
        # Request line and status only; headers and bodies (tokens,
        # passwords, messages) are never logged.
        sys.stdout.write("mailops-agent: %s %s\n" % (self.address_string(), format % args))
        sys.stdout.flush()

    def send_bytes(self, status, body, content_type):
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("Connection", "close")
        self.end_headers()
        self.wfile.write(body)

    def send_json(self, status, payload):
        self.send_bytes(status, json.dumps(payload).encode("utf-8"), "application/json; charset=utf-8")

    def send_error_json(self, status, code, message):
        self.send_json(status, {"error": {"code": code, "message": message}})

    def authorized(self):
        scheme, _, presented = self.headers.get("Authorization", "").partition(" ")
        if scheme != "Bearer":
            presented = ""
        return hmac.compare_digest(token_digest(presented.strip()), self.expected_digest)

    def read_body(self):
        """The request body (bytes), or None when it is too large or malformed."""
        try:
            length = int(self.headers.get("Content-Length", "0") or "0")
        except ValueError:
            return None
        if length < 0 or length > MAX_BODY_BYTES:
            return None
        return self.rfile.read(length) if length else b""

    def read_json(self, raw):
        try:
            return json.loads(raw.decode("utf-8")) if raw else None
        except (UnicodeDecodeError, ValueError) as exc:
            raise BadRequest("invalid_json", "The request body is not valid JSON.") from exc

    def route(self, method):
        self.close_connection = True
        path = self.path.split("?", 1)[0]
        if method == "GET" and path == "/health":
            self.send_json(200, {"status": "ok"})
            return
        if not self.authorized():
            self.send_error_json(401, "unauthorized", "A valid agent token is required.")
            return
        raw = self.read_body()
        if raw is None:
            self.send_error_json(413, "body_too_large", "The request body is too large.")
            return
        try:
            if self.dispatch(method, path, raw) is False:
                self.send_error_json(404, "not_found", "No such endpoint.")
        except BadRequest as exc:
            self.send_error_json(400, exc.code, exc.message)
        except CommandFailed as exc:
            self.send_error_json(502, "postfix_command_failed", "Postfix did not complete the request: %s" % exc)
        except OSError as exc:
            self.send_error_json(500, "agent_error", "The agent could not complete the request: %s" % exc.strerror)

    def dispatch(self, method, path, raw):
        if path == "/reports" and method == "GET":
            self.send_json(200, list_reports())
            return True
        match = re.fullmatch(r"/reports/([^/]+)", path)
        if match:
            name = match.group(1)
            if not REPORT_ID.fullmatch(name):
                raise BadRequest("invalid_report_id", "That is not a report id.")
            full = os.path.join(REPORTS_DIR, name)
            if method == "GET":
                try:
                    with open(full, "rb") as handle:
                        data = handle.read()
                except FileNotFoundError:
                    self.send_error_json(404, "report_not_found", "That report is no longer in the spool.")
                    return True
                self.send_bytes(200, data, "message/rfc822")
                return True
            if method == "DELETE":
                try:
                    os.unlink(full)
                except FileNotFoundError:
                    pass
                self.send_json(200, {"ok": True, "id": name})
                return True
            return self.method_not_allowed("GET, DELETE")

        if path == "/relay":
            if method == "GET":
                self.send_json(200, {"hash": applied_hash()})
                return True
            if method == "PUT":
                digest = apply_relays(self.read_json(raw))
                self.send_json(200, {"ok": True, "hash": digest})
                return True
            return self.method_not_allowed("GET, PUT")
        if path == "/relay/test":
            if method != "POST":
                return self.method_not_allowed("POST")
            self.send_json(200, test_relay(self.read_json(raw)))
            return True

        if path == "/send":
            if method != "POST":
                return self.method_not_allowed("POST")
            send_message(self.read_json(raw))
            self.send_json(200, {"ok": True})
            return True

        if path == "/hold":
            if method != "GET":
                return self.method_not_allowed("GET")
            stdout, _ = run([POSTQUEUE, "-j"])
            held = []
            for line in stdout.decode("utf-8", "replace").splitlines():
                line = line.strip()
                if not line:
                    continue
                try:
                    entry = json.loads(line)
                except ValueError as exc:
                    raise CommandFailed("unreadable line in the queue listing") from exc
                if isinstance(entry, dict) and entry.get("queue_name") == "hold":
                    held.append(entry)
            self.send_json(200, held)
            return True
        match = re.fullmatch(r"/hold/([^/]+)(/release)?", path)
        if match:
            queue_id = match.group(1)
            if not QUEUE_ID.fullmatch(queue_id):
                raise BadRequest("invalid_queue_id", "A queue id is 6 to 20 characters, digits 0-9 and letters A-F only.")
            if match.group(2):
                if method != "POST":
                    return self.method_not_allowed("POST")
                _, stderr = run([POSTSUPER, "-H", queue_id])
                count = re.search(r"Released from hold: (\d+) message", stderr)
                if not count or int(count.group(1)) == 0:
                    self.send_error_json(404, "message_not_found", "That message is no longer on hold.")
                    return True
                self.send_json(200, {"ok": True, "id": queue_id})
                return True
            if method == "GET":
                try:
                    stdout, _ = run([POSTCAT, "-bh", "-q", queue_id], max_output=MAX_HELD_MESSAGE_BYTES)
                except CommandFailed:
                    self.send_error_json(404, "message_not_found", "That message is no longer on hold.")
                    return True
                self.send_bytes(200, stdout, "message/rfc822")
                return True
            if method == "DELETE":
                _, stderr = run([POSTSUPER, "-d", queue_id, "hold"])
                count = re.search(r"Deleted: (\d+) message", stderr)
                if not count or int(count.group(1)) == 0:
                    self.send_error_json(404, "message_not_found", "That message is no longer on hold.")
                    return True
                self.send_json(200, {"ok": True, "id": queue_id})
                return True
            return self.method_not_allowed("GET, DELETE")
        return False

    def method_not_allowed(self, allowed):
        body = json.dumps({"error": {"code": "method_not_allowed", "message": "Use %s for this endpoint." % allowed}}).encode("utf-8")
        self.send_response(405)
        self.send_header("Allow", allowed)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Connection", "close")
        self.end_headers()
        self.wfile.write(body)
        return True

    def do_GET(self):  # noqa: N802 (name fixed by the base class)
        self.route("GET")

    def do_POST(self):  # noqa: N802
        self.route("POST")

    def do_PUT(self):  # noqa: N802
        self.route("PUT")

    def do_DELETE(self):  # noqa: N802
        self.route("DELETE")

    def do_PATCH(self):  # noqa: N802
        self.route("PATCH")


def main():
    token = os.environ.get("REXO_QUEUE_AGENT_TOKEN", "")
    if len(token) < MIN_TOKEN_LENGTH:
        sys.stderr.write(
            "mailops-agent: REXO_QUEUE_AGENT_TOKEN is missing or shorter than %d characters; not starting\n"
            % MIN_TOKEN_LENGTH
        )
        return 78
    Handler.expected_digest = token_digest(token)
    os.umask(0o077)
    server = ThreadingHTTPServer((BIND, PORT), Handler)
    server.daemon_threads = True
    sys.stdout.write("mailops-agent: listening on %s:%d\n" % (BIND, server.server_address[1]))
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
