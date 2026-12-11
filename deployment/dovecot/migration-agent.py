#!/usr/bin/env python3
"""Rexo.email migration agent.

Runs inside the Dovecot container so the API can copy mail from another
provider's IMAP server into a Rexo mailbox with Dovecot's own sync
(`doveadm sync` against the `imapc` driver), and put a mailbox restored from
a remote backup back next to the live mail (`doveadm import`). The API never
gets a shell, the Docker socket or the mail volume.

It listens on port 8028 on the private network it shares only with the API
(the address of the name in REXO_MIGRATION_AGENT_BIND, default
"dovecot-migrate"). Every request except /health needs
`Authorization: Bearer $REXO_MIGRATION_AGENT_TOKEN`.

    GET    /health      no token; says only that the agent runs
    POST   /test        sign in to the old server and list its folders
    POST   /sync        start copying mail (a job)
    POST   /import      import a restored mailbox into a new folder (a job)
    GET    /jobs/<id>   state and progress of a job
    DELETE /jobs/<id>   stop a running job

Safety rules:
- Commands are fixed argument lists, never a shell. Every value from a request
  is checked against a strict pattern first.
- The old server's password is written only to a configuration file readable
  by root (mode 600) for the length of one command, never to a command line,
  and removed afterwards. It is never logged or returned.
- `doveadm sync -1 -R` copies one way, from the old server into Rexo. The old
  server is never changed and nothing is ever deleted there; mail already in
  the Rexo mailbox is kept.
- Only public internet addresses on IMAP ports can be reached, so the agent
  cannot be pointed at the services on Rexo's private networks.

Only the Python standard library is used.
"""

import hashlib
import hmac
import ipaddress
import json
import os
import re
import signal
import socket
import subprocess
import sys
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

DOVEADM = os.environ.get("REXO_DOVEADM_BIN", "/usr/bin/doveadm")
DOVECOT_CONF = os.environ.get("REXO_DOVECOT_CONF", "/etc/dovecot/dovecot.conf")
RUN_DIR = os.environ.get("REXO_MIGRATION_RUN_DIR", "/run/rexo-migrate")
RESTORE_ROOT = os.environ.get("REXO_RESTORE_ROOT", "/var/lib/rexo/restore")
BIND_NAME = os.environ.get("REXO_MIGRATION_AGENT_BIND", "dovecot-migrate")
PORT = int(os.environ.get("REXO_MIGRATION_AGENT_PORT", "8028"))

MIN_TOKEN_LENGTH = 16
MAX_BODY_BYTES = 64 * 1024
MAX_RUNNING_JOBS = 2
# Finished jobs are remembered this long, so the API can collect the result.
KEEP_FINISHED_SECONDS = 24 * 3600
TEST_TIMEOUT_SECONDS = 90
# A full copy of a large mailbox can take many hours; this only stops a
# command that is truly stuck.
SYNC_TIMEOUT_SECONDS = 48 * 3600
PROGRESS_INTERVAL_SECONDS = 20
# doveadm sync exits 2 when it finished but some changes could not be applied
# yet; running it again usually completes them.
SYNC_RERUNS = 2

UUID_RE = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}")
USER_RE = re.compile(r"[a-z0-9._+-]{1,64}@[a-z0-9-]+(\.[a-z0-9-]+)+")
HOST_RE = re.compile(r"(?=.{1,253}$)([A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,63}")
CONTROL_RE = re.compile(r"[\x00-\x1f\x7f]")
# Special-use names doveadm accepts for -x, such as \All or \Junk.
SPECIAL_USE_RE = re.compile(r"\\[A-Za-z]{2,20}")
JOB_PATH = re.compile(r"/jobs/([^/]+)")
TLS_MODES = ("imaps", "starttls")
ALLOWED_LOW_PORTS = (143, 993)

COMMAND_ENV = {"PATH": "/usr/sbin:/usr/bin:/sbin:/bin", "LC_ALL": "C"}


class Invalid(Exception):
    """A request value failed validation. The message is safe to show."""

    def __init__(self, field, message):
        super().__init__(message)
        self.field = field
        self.message = message


# --- validation ----------------------------------------------------------------


def text(value, field, max_len, min_len=1):
    if not isinstance(value, str):
        raise Invalid(field, "This must be text.")
    if len(value) < min_len or len(value) > max_len:
        raise Invalid(field, "This must be between %d and %d characters." % (min_len, max_len))
    if CONTROL_RE.search(value):
        raise Invalid(field, "This contains characters that are not allowed.")
    return value


def job_id(value):
    if not isinstance(value, str) or not UUID_RE.fullmatch(value):
        raise Invalid("id", "The job id must be a lowercase UUID.")
    return value


def mailbox_user(value):
    if not isinstance(value, str) or not USER_RE.fullmatch(value) or len(value) > 320:
        raise Invalid("user", "The Rexo mailbox must be a lowercase email address.")
    return value


def folder_name(value, field):
    value = text(value, field, 200)
    if value.startswith("-") or value.strip() != value:
        raise Invalid(field, "A folder name cannot start with a dash or space.")
    return value


def target_folder(value, field):
    value = folder_name(value, field)
    if "*" in value or "%" in value:
        raise Invalid(field, "A folder to copy into cannot contain * or %.")
    return value


def exclude_mask(value, field):
    if isinstance(value, str) and SPECIAL_USE_RE.fullmatch(value):
        return value
    return folder_name(value, field)


def is_public_address(address):
    try:
        ip = ipaddress.ip_address(address.split("%", 1)[0])
    except ValueError:
        return False
    if ip.version == 6 and ip.ipv4_mapped:
        ip = ip.ipv4_mapped
    return ip.is_global and not ip.is_multicast


def resolve_host(host, port):
    """Every address the name resolves to. Raises OSError when it does not resolve."""
    infos = socket.getaddrinfo(host, port, proto=socket.IPPROTO_TCP)
    return sorted({info[4][0] for info in infos})


def source_settings(raw):
    """Validates the old server's details and returns them as a dict."""
    if not isinstance(raw, dict):
        raise Invalid("source", "The old server's details are missing.")
    host = raw.get("host")
    if not isinstance(host, str) or not HOST_RE.fullmatch(host):
        raise Invalid("source.host", "Enter the old server's name, for example imap.example.com.")
    host = host.lower()
    port = raw.get("port")
    if not isinstance(port, int) or isinstance(port, bool) or not (port in ALLOWED_LOW_PORTS or 1024 <= port <= 65535):
        raise Invalid("source.port", "The port must be 993, 143, or a number from 1024 to 65535.")
    tls = raw.get("tls")
    if tls not in TLS_MODES:
        raise Invalid("source.tls", "The connection must be encrypted: imaps or starttls.")
    username = text(raw.get("username"), "source.username", 320)
    password = text(raw.get("password"), "source.password", 1024)
    prefix = raw.get("listPrefix", "")
    if prefix:
        prefix = folder_name(prefix, "source.listPrefix")
        if "*" in prefix or "%" in prefix:
            raise Invalid("source.listPrefix", "The folder prefix cannot contain * or %.")
    try:
        addresses = resolve_host(host, port)
    except OSError:
        raise Invalid("source.host", "The old server's name could not be found. Check it for typing mistakes.")
    if not addresses or not all(is_public_address(a) for a in addresses):
        raise Invalid("source.host", "This name points to a private or local address, which cannot be used.")
    return {"host": host, "port": port, "tls": tls, "username": username, "password": password, "listPrefix": prefix}


def exclusions(raw):
    if raw is None:
        return []
    if not isinstance(raw, list) or len(raw) > 50:
        raise Invalid("exclude", "Give at most 50 folders to skip.")
    return [exclude_mask(v, "exclude.%d" % i) for i, v in enumerate(raw)]


def mappings(raw):
    if raw is None:
        return []
    if not isinstance(raw, list) or len(raw) > 50:
        raise Invalid("map", "Give at most 50 folder mappings.")
    out = []
    for i, item in enumerate(raw):
        if not isinstance(item, dict):
            raise Invalid("map.%d" % i, "Each mapping needs a from and a to folder.")
        src = folder_name(item.get("from"), "map.%d.from" % i)
        dst = target_folder(item.get("to"), "map.%d.to" % i)
        if "*" in src or "%" in src:
            raise Invalid("map.%d.from" % i, "A folder to map cannot contain * or %.")
        if src == dst:
            raise Invalid("map.%d.to" % i, "A folder cannot be mapped onto itself.")
        out.append({"from": src, "to": dst})
    return out


def restore_path(value):
    """The folder (a job UUID) the backup agent restored a mailbox into."""
    value = job_id(value)
    path = os.path.join(RESTORE_ROOT, value, "Maildir")
    if not os.path.isdir(path):
        raise Invalid("path", "There is no restored mailbox in that folder.")
    return path


# --- configuration and commands --------------------------------------------------


def config_value(value):
    """A double-quoted Dovecot setting value with no variable expansion."""
    escaped = value.replace("\\", "\\\\").replace('"', '\\"').replace("%{", "%%{")
    return '"%s"' % escaped


def render_config(source):
    lines = [
        "# Written by the Rexo migration agent for one command; removed afterwards.",
        "!include %s" % DOVECOT_CONF,
        "imapc_host = %s" % config_value(source["host"]),
        "imapc_port = %d" % source["port"],
        "imapc_ssl = %s" % source["tls"],
        "imapc_user = %s" % config_value(source["username"]),
        "imapc_password = %s" % config_value(source["password"]),
    ]
    if source.get("listPrefix"):
        lines.append("imapc_list_prefix = %s" % config_value(source["listPrefix"]))
    return "\n".join(lines) + "\n"


class SourceConfig:
    """A private configuration file holding the old server's details for one command."""

    def __init__(self, source):
        self.source = source
        self.path = None

    def __enter__(self):
        os.makedirs(RUN_DIR, mode=0o700, exist_ok=True)
        fd, self.path = tempfile.mkstemp(prefix="imapc-", suffix=".conf", dir=RUN_DIR)
        try:
            os.fchmod(fd, 0o600)
            os.write(fd, render_config(self.source).encode("utf-8"))
        finally:
            os.close(fd)
        return self.path

    def __exit__(self, *exc):
        if self.path:
            try:
                os.unlink(self.path)
            except OSError:
                pass


def test_argv(conf, user):
    return [DOVEADM, "-c", conf, "-f", "tab", "-o", "mail_driver=imapc", "-o", "mail_path=",
            "mailbox", "status", "-u", user, "messages", "*"]


def sync_argv(conf, user, exclude):
    argv = [DOVEADM, "-c", conf, "sync", "-1", "-R", "-l", "60", "-u", user]
    for mask in exclude:
        argv += ["-x", mask]
    argv.append("imapc:")
    return argv


def local_status_argv(user):
    return [DOVEADM, "-f", "tab", "mailbox", "status", "-u", user, "messages", "*"]


def import_argv(user, path, folder):
    return [DOVEADM, "import", "-u", user, "-s", "maildir:%s" % path, folder, "all"]


def parse_status(output):
    """`doveadm -f tab mailbox status ... messages` output as [(name, count)]."""
    rows = []
    lines = [line for line in output.splitlines() if line.strip()]
    for line in lines[1:] if lines and lines[0].lower().startswith("mailbox") else lines:
        name, _, count = line.rpartition("\t")
        if name and count.strip().isdigit():
            rows.append((name, int(count.strip())))
    return rows


def mask_matches(name, mask):
    """Dovecot's mailbox masks: * and ? are wildcards, everything else is literal."""
    regex = "".join(".*" if c == "*" else "." if c == "?" else re.escape(c) for c in mask)
    return re.fullmatch(regex, name, re.DOTALL) is not None


def excluded(name, masks):
    return any(not SPECIAL_USE_RE.fullmatch(m) and mask_matches(name, m) for m in masks)


def scrub(textvalue, secrets):
    for secret in secrets:
        if secret and len(secret) >= 3:
            textvalue = textvalue.replace(secret, "[redacted]")
    return textvalue


def run(argv, timeout, secrets=()):
    """Runs a command and returns (status, output). Output never holds a secret."""
    try:
        done = subprocess.run(argv, stdin=subprocess.DEVNULL, capture_output=True, timeout=timeout,
                              env=COMMAND_ENV, check=False)
    except subprocess.TimeoutExpired:
        return 124, "The command did not finish in time."
    except OSError as exc:
        return 127, str(exc)
    out = (done.stdout + b"\n" + done.stderr).decode("utf-8", "replace")
    return done.returncode, scrub(out, secrets)


def friendly_error(output):
    """A plain sentence for the most common ways signing in to the old server fails."""
    low = output.lower()
    if "authenticationfailed" in low or "authentication failed" in low or "invalid credentials" in low or "login failed" in low:
        return "The old server refused the user name or password. Many providers need an app password here."
    if "certificate" in low or "ssl" in low and "verify" in low:
        return "The old server's security certificate could not be checked. Check the server name and the encryption setting."
    if "connection refused" in low or "timed out" in low or "timeout" in low or "no route" in low:
        return "The old server could not be reached on that port. Check the server name, port and encryption setting."
    lines = [l.strip() for l in output.splitlines() if l.strip()]
    return ("The copy stopped with an error: %s" % lines[-1][:300]) if lines else "The copy stopped with an error."


# --- jobs ------------------------------------------------------------------------


class Job:
    def __init__(self, ident, kind, user):
        self.id = ident
        self.kind = kind
        self.user = user
        self.state = "running"
        self.started_at = time.time()
        self.finished_at = None
        self.detail = ""
        self.partial = False
        self.source_messages = None
        self.copied_messages = 0
        self.process = None
        self.cancelled = False
        self.lock = threading.Lock()

    def public(self):
        return {
            "id": self.id,
            "kind": self.kind,
            "state": self.state,
            "startedAt": int(self.started_at),
            "finishedAt": int(self.finished_at) if self.finished_at else None,
            "detail": self.detail,
            "partial": self.partial,
            "sourceMessages": self.source_messages,
            "copiedMessages": self.copied_messages,
        }

    def finish(self, state, detail=""):
        with self.lock:
            if self.state == "running":
                self.state = "cancelled" if self.cancelled else state
                self.detail = detail if not self.cancelled else "Stopped on request."
                self.finished_at = time.time()


JOBS = {}
JOBS_LOCK = threading.Lock()


def running_jobs():
    return [j for j in JOBS.values() if j.state == "running"]


def forget_old_jobs():
    now = time.time()
    for ident in [i for i, j in JOBS.items() if j.finished_at and now - j.finished_at > KEEP_FINISHED_SECONDS]:
        del JOBS[ident]


def start_job(ident, kind, user, target):
    """Registers and starts a job. Returns (job, created). Same id again: the existing job."""
    with JOBS_LOCK:
        forget_old_jobs()
        existing = JOBS.get(ident)
        if existing and (existing.state == "running" or kind == existing.kind):
            return existing, False
        if any(j.user == user for j in running_jobs()):
            raise Busy("Another copy for this mailbox is already running.")
        if len(running_jobs()) >= MAX_RUNNING_JOBS:
            raise Busy("The server is already copying mail for other mailboxes. Try again in a while.")
        job = Job(ident, kind, user)
        JOBS[ident] = job
    thread = threading.Thread(target=target, args=(job,), daemon=True)
    thread.start()
    return job, True


class Busy(Exception):
    pass


def popen_tracked(job, argv, secrets):
    """Runs a long command for a job so it can be stopped. Returns (status, output)."""
    with job.lock:
        if job.cancelled:
            return 130, ""
        try:
            job.process = subprocess.Popen(argv, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                                           stderr=subprocess.STDOUT, env=COMMAND_ENV, start_new_session=True)
        except OSError as exc:
            return 127, str(exc)
    try:
        out, _ = job.process.communicate(timeout=SYNC_TIMEOUT_SECONDS)
    except subprocess.TimeoutExpired:
        stop_process(job.process)
        out, _ = job.process.communicate()
        return 124, "The copy did not finish within %d hours." % (SYNC_TIMEOUT_SECONDS // 3600)
    finally:
        with job.lock:
            status = job.process.returncode
            job.process = None
    return status, scrub(out.decode("utf-8", "replace"), secrets)


def stop_process(process):
    try:
        os.killpg(process.pid, signal.SIGTERM)
    except (OSError, ProcessLookupError):
        return
    try:
        process.wait(timeout=15)
    except subprocess.TimeoutExpired:
        try:
            os.killpg(process.pid, signal.SIGKILL)
        except (OSError, ProcessLookupError):
            pass


def local_total(user):
    status, out = run(local_status_argv(user), 60)
    if status != 0:
        return None
    return sum(count for _, count in parse_status(out))


def apply_mappings(user, maps):
    """Moves mail out of folders named like the old provider's into Rexo's own.

    The old folder is kept (empty and unsubscribed): deleting it would make the
    next catch-up copy everything in it again. `sync -1` keeps the moves, so
    each message is copied and moved once.
    """
    problems = []
    for item in maps:
        status, out = run([DOVEADM, "mailbox", "list", "-u", user, item["from"]], 60)
        if status != 0 or item["from"] not in [l.strip() for l in out.splitlines()]:
            continue
        run([DOVEADM, "mailbox", "create", "-u", user, "-s", item["to"]], 60)
        status, out = run([DOVEADM, "move", "-u", user, item["to"], "mailbox", item["from"], "all"], 3600)
        if status != 0:
            problems.append(item["from"])
            continue
        run([DOVEADM, "mailbox", "unsubscribe", "-u", user, item["from"]], 60)
    return problems


def sync_worker(job, source, exclude, maps):
    secrets = (source["password"],)
    stop_progress = threading.Event()
    try:
        baseline = local_total(job.user) or 0
        with SourceConfig(source) as conf:
            status, out = run(test_argv(conf, job.user), TEST_TIMEOUT_SECONDS, secrets)
            if status == 0:
                job.source_messages = sum(c for n, c in parse_status(out) if not excluded(n, exclude))

            def progress():
                while not stop_progress.wait(PROGRESS_INTERVAL_SECONDS):
                    total = local_total(job.user)
                    if total is not None:
                        job.copied_messages = max(0, total - baseline)

            threading.Thread(target=progress, daemon=True).start()
            status, out = 2, ""
            for _ in range(1 + SYNC_RERUNS):
                status, out = popen_tracked(job, sync_argv(conf, job.user, exclude), secrets)
                if status != 2 or job.cancelled:
                    break
        stop_progress.set()
        total = local_total(job.user)
        if total is not None:
            job.copied_messages = max(0, total - baseline)
        if job.cancelled:
            job.finish("cancelled")
            return
        if status not in (0, 2):
            job.finish("failed", friendly_error(out))
            return
        job.partial = status == 2
        problems = apply_mappings(job.user, maps)
        detail = ""
        if job.partial:
            detail = "Most mail was copied, but some changes could not be applied yet. Running the copy again usually finishes them."
        if problems:
            detail = (detail + " " if detail else "") + "Mail in these folders could not be moved into place: %s." % ", ".join(problems)
        job.finish("finished", detail)
    except Exception as exc:  # noqa: BLE001 (a job must always end in a state)
        stop_progress.set()
        job.finish("failed", "The copy stopped unexpectedly: %s" % scrub(str(exc), secrets)[:300])


def import_worker(job, path, folder):
    try:
        status, out = popen_tracked(job, import_argv(job.user, path, folder), ())
        if job.cancelled:
            job.finish("cancelled")
        elif status != 0:
            job.finish("failed", "The restored mail could not be imported: %s" % out.strip()[-300:])
        else:
            job.finish("finished", "Restored mail is in the folder \"%s\"." % folder)
    except Exception as exc:  # noqa: BLE001
        job.finish("failed", "The import stopped unexpectedly: %s" % str(exc)[:300])


def cancel_job(job):
    with job.lock:
        if job.state != "running":
            return
        job.cancelled = True
        process = job.process
    if process is not None:
        stop_process(process)


# --- HTTP --------------------------------------------------------------------------


def token_digest(value):
    return hashlib.sha256(value.encode("utf-8", "replace")).digest()


class Handler(BaseHTTPRequestHandler):
    server_version = "rexo-migration-agent"
    sys_version = ""
    timeout = 30
    expected_digest = b""

    def log_message(self, format, *args):  # noqa: A002
        # Request line and status only; bodies (which hold passwords) and
        # headers (which hold the token) are never logged.
        sys.stdout.write("migration-agent: %s %s\n" % (self.address_string(), format % args))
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

    def error(self, status, code, message, field=None):
        payload = {"error": {"code": code, "message": message}}
        if field:
            payload["error"]["fields"] = {field: message}
        self.send_json(status, payload)

    def authorized(self):
        scheme, _, presented = self.headers.get("Authorization", "").partition(" ")
        if scheme != "Bearer":
            presented = ""
        return hmac.compare_digest(token_digest(presented.strip()), self.expected_digest)

    def read_json(self):
        try:
            length = int(self.headers.get("Content-Length", "0") or "0")
        except ValueError:
            length = -1
        if length < 0 or length > MAX_BODY_BYTES:
            raise Invalid("body", "The request body is too large.")
        raw = self.rfile.read(length) if length else b""
        if not raw:
            return {}
        try:
            data = json.loads(raw.decode("utf-8"))
        except (ValueError, UnicodeDecodeError):
            raise Invalid("body", "The request body is not valid JSON.")
        if not isinstance(data, dict):
            raise Invalid("body", "The request body must be a JSON object.")
        return data

    def route(self, method):
        self.close_connection = True
        path = self.path.split("?", 1)[0]
        if method == "GET" and path == "/health":
            self.send_json(200, {"status": "ok"})
            return
        if not self.authorized():
            self.error(401, "unauthorized", "A valid migration agent token is required.")
            return
        try:
            if path == "/test" and method == "POST":
                return self.handle_test(self.read_json())
            if path == "/sync" and method == "POST":
                return self.handle_sync(self.read_json())
            if path == "/import" and method == "POST":
                return self.handle_import(self.read_json())
            match = JOB_PATH.fullmatch(path)
            if match and method in ("GET", "DELETE"):
                ident = job_id(match.group(1))
                job = JOBS.get(ident)
                if job is None:
                    self.error(404, "job_not_found", "There is no job with that id.")
                    return
                if method == "DELETE":
                    cancel_job(job)
                self.send_json(200, job.public())
                return
        except Invalid as exc:
            self.error(400, "invalid_request", exc.message, exc.field)
            return
        except Busy as exc:
            self.error(429, "busy", str(exc))
            return
        self.error(404, "not_found", "No such endpoint.")

    def handle_test(self, data):
        user = mailbox_user(data.get("user"))
        source = source_settings(data.get("source"))
        with SourceConfig(source) as conf:
            status, out = run(test_argv(conf, user), TEST_TIMEOUT_SECONDS, (source["password"],))
        if status != 0:
            self.send_json(200, {"ok": False, "message": friendly_error(out)})
            return
        folders = [{"name": n, "messages": c} for n, c in parse_status(out)]
        self.send_json(200, {"ok": True, "folders": folders})

    def handle_sync(self, data):
        ident = job_id(data.get("id"))
        user = mailbox_user(data.get("user"))
        source = source_settings(data.get("source"))
        exclude = exclusions(data.get("exclude"))
        maps = mappings(data.get("map"))
        job, created = start_job(ident, "sync", user, lambda j: sync_worker(j, source, exclude, maps))
        self.send_json(202 if created else 200, job.public())

    def handle_import(self, data):
        ident = job_id(data.get("id"))
        user = mailbox_user(data.get("user"))
        path = restore_path(data.get("path"))
        folder = target_folder(data.get("folder"), "folder")
        job, created = start_job(ident, "import", user, lambda j: import_worker(j, path, folder))
        self.send_json(202 if created else 200, job.public())

    def do_GET(self):  # noqa: N802
        self.route("GET")

    def do_POST(self):  # noqa: N802
        self.route("POST")

    def do_DELETE(self):  # noqa: N802
        self.route("DELETE")

    def do_PUT(self):  # noqa: N802
        self.route("PUT")


def bind_address(name):
    """The container's own address on the API's private network, found by its alias."""
    for _ in range(30):
        try:
            return socket.gethostbyname(name)
        except OSError:
            time.sleep(2)
    raise OSError("the name %s did not resolve" % name)


def main():
    token = os.environ.get("REXO_MIGRATION_AGENT_TOKEN", "")
    if len(token) < MIN_TOKEN_LENGTH:
        sys.stderr.write("migration-agent: REXO_MIGRATION_AGENT_TOKEN is missing or shorter than %d characters; not starting\n"
                         % MIN_TOKEN_LENGTH)
        return 78
    Handler.expected_digest = token_digest(token)
    try:
        address = bind_address(BIND_NAME)
    except OSError as exc:
        sys.stderr.write("migration-agent: %s; not starting\n" % exc)
        return 78
    server = ThreadingHTTPServer((address, PORT), Handler)
    server.daemon_threads = True
    sys.stdout.write("migration-agent: listening on %s:%d\n" % (address, PORT))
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
