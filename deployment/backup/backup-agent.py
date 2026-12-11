#!/usr/bin/env python3
"""Rexo.email backup agent.

Runs in its own container next to the rest of Rexo and makes encrypted,
deduplicated backups with restic to S3-compatible storage or an SFTP server.
The volumes it saves are mounted read-only under /volumes/<name>; the
database is saved with pg_dump. The API tells it what to do over HTTP on a
private network that only the two of them share; it never gets a shell.

    GET    /health          no token; says only that the agent runs
    POST   /jobs            start a job: backup, check, init or restore
    GET    /jobs/<id>       state and result of a job
    POST   /snapshots       list the snapshots in the repository
    POST   /ssh-key         make a new key pair for an SFTP server
    DELETE /restore/<id>    delete a folder a restore job wrote

Every request except /health needs
`Authorization: Bearer $REXO_BACKUP_AGENT_TOKEN`.

Safety rules:
- Fixed restic commands, never a shell. The repository address is built here
  from checked parts (s3 over https, or sftp), so a request can never name a
  local path or another kind of backend.
- The repository password and storage keys travel to restic through its
  environment, never its command line, and are never logged or returned.
- Volumes are mounted read-only. Restores of a single mailbox go into
  /restore/<job id>, a scratch volume the Dovecot container imports from.

Only the Python standard library is used.
"""

import hashlib
import hmac
import json
import os
import re
import shutil
import socket
import subprocess
import sys
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

RESTIC = os.environ.get("REXO_RESTIC_BIN", "/usr/local/bin/restic")
PG_DUMP = os.environ.get("REXO_PG_DUMP_BIN", "/usr/bin/pg_dump")
SSH_KEYGEN = os.environ.get("REXO_SSH_KEYGEN_BIN", "/usr/bin/ssh-keygen")
VOLUMES_DIR = os.environ.get("REXO_BACKUP_VOLUMES_DIR", "/volumes")
STAGING_DIR = os.environ.get("REXO_BACKUP_STAGING_DIR", "/staging")
RESTORE_DIR = os.environ.get("REXO_RESTORE_DIR", "/restore")
CACHE_DIR = os.environ.get("REXO_RESTIC_CACHE_DIR", "/var/cache/rexo-backup/restic")
WORK_DIR = os.environ.get("REXO_BACKUP_WORK_DIR", "/run/rexo-backup")
BIND_NAME = os.environ.get("REXO_BACKUP_AGENT_BIND", "backup-agent")
PORT = int(os.environ.get("REXO_BACKUP_AGENT_PORT", "8027"))
DB_HOST = os.environ.get("REXO_BACKUP_DB_HOST", "postgres")

MIN_TOKEN_LENGTH = 16
MAX_BODY_BYTES = 64 * 1024
KEEP_FINISHED_SECONDS = 24 * 3600
LONG_TIMEOUT_SECONDS = 24 * 3600
SHORT_TIMEOUT_SECONDS = 180
# restic's exit status when the repository does not exist (restic 0.17 and later).
RESTIC_NO_REPOSITORY = 10
# Every snapshot this agent makes carries this tag; forget and list use it.
TAG = "rexo"

UUID_RE = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}")
ENDPOINT_RE = re.compile(r"(?=.{1,253}(:|$))([A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,63}(:[0-9]{1,5})?")
HOST_RE = re.compile(r"(?=.{1,253}$)([A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,63}")
BUCKET_RE = re.compile(r"[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]")
PREFIX_RE = re.compile(r"[A-Za-z0-9._-]+(/[A-Za-z0-9._-]+)*")
REGION_RE = re.compile(r"[a-z0-9-]{1,40}")
SFTP_USER_RE = re.compile(r"[A-Za-z_][A-Za-z0-9_.-]{0,31}")
SFTP_PATH_RE = re.compile(r"/?[A-Za-z0-9._~-]+(/[A-Za-z0-9._~-]+)*")
SNAPSHOT_RE = re.compile(r"[0-9a-f]{8,64}")
# A mailbox's folder below /var/vmail: <domain id>/<mailbox id>/, or the
# older <domain>/<local part>/ for mailboxes made before folders used ids.
MAILDIR_RE = re.compile(r"[a-z0-9][a-z0-9.-]{0,252}/[a-z0-9][a-z0-9._+-]{0,63}/")
CONTROL_RE = re.compile(r"[\x00-\x1f\x7f]")
KNOWN_HOSTS_RE = re.compile(r"[A-Za-z0-9.:\[\],@/+=_ -]+")
JOB_PATH = re.compile(r"/jobs/([^/]+)")
RESTORE_PATH = re.compile(r"/restore/([^/]+)")

BASE_ENV = {"PATH": "/usr/local/bin:/usr/bin:/bin", "LC_ALL": "C", "HOME": "/root"}


class Invalid(Exception):
    def __init__(self, field, message):
        super().__init__(message)
        self.field = field
        self.message = message


def secret_text(value, field, max_len=4096):
    if not isinstance(value, str) or not value or len(value) > max_len:
        raise Invalid(field, "This is missing or too long.")
    if CONTROL_RE.search(value.replace("\n", "")):
        raise Invalid(field, "This contains characters that are not allowed.")
    return value


def pattern(value, regex, field, message):
    if not isinstance(value, str) or not regex.fullmatch(value) or ".." in value:
        raise Invalid(field, message)
    return value


def job_id(value):
    return pattern(value, UUID_RE, "id", "The job id must be a lowercase UUID.")


def whole(value, field, low, high):
    if not isinstance(value, int) or isinstance(value, bool) or not low <= value <= high:
        raise Invalid(field, "This must be a whole number from %d to %d." % (low, high))
    return value


class Repository:
    """Where restic stores the backups, built only from checked parts."""

    def __init__(self, raw):
        if not isinstance(raw, dict):
            raise Invalid("repository", "The storage details are missing.")
        self.kind = raw.get("type")
        self.password = secret_text(raw.get("password"), "repository.password", 1024)
        if self.kind == "s3":
            self.endpoint = pattern(raw.get("endpoint"), ENDPOINT_RE, "repository.endpoint",
                                    "The storage address must be a host name such as s3.eu-central-1.amazonaws.com.")
            self.bucket = pattern(raw.get("bucket"), BUCKET_RE, "repository.bucket",
                                  "Bucket names use lowercase letters, digits, dots and dashes.")
            prefix = raw.get("prefix") or ""
            if prefix:
                pattern(prefix, PREFIX_RE, "repository.prefix", "The folder in the bucket may use letters, digits, . _ - and /.")
            self.prefix = prefix
            region = raw.get("region") or "us-east-1"
            self.region = pattern(region, REGION_RE, "repository.region", "The region is not valid.")
            self.access_key = secret_text(raw.get("accessKeyId"), "repository.accessKeyId", 256)
            self.secret_key = secret_text(raw.get("secretAccessKey"), "repository.secretAccessKey", 256)
            self.url = "s3:https://%s/%s%s" % (self.endpoint, self.bucket, "/" + prefix if prefix else "")
        elif self.kind == "sftp":
            self.host = pattern(raw.get("host"), HOST_RE, "repository.host", "Enter the backup server's name.")
            self.port = whole(raw.get("port", 22), "repository.port", 1, 65535)
            self.user = pattern(raw.get("user"), SFTP_USER_RE, "repository.user", "The user name is not valid.")
            self.path = pattern(raw.get("path"), SFTP_PATH_RE, "repository.path",
                                "The folder may use letters, digits, . _ ~ - and /.")
            key = secret_text(raw.get("privateKey"), "repository.privateKey", 8192)
            if not key.startswith("-----BEGIN OPENSSH PRIVATE KEY-----"):
                raise Invalid("repository.privateKey", "The SSH key is not an OpenSSH private key.")
            self.private_key = key if key.endswith("\n") else key + "\n"
            known = raw.get("knownHosts") or ""
            for line in known.splitlines():
                if line and not KNOWN_HOSTS_RE.fullmatch(line):
                    raise Invalid("repository.knownHosts", "The saved server fingerprint is not valid.")
            self.known_hosts = known
            self.url = "sftp:%s@%s:%s" % (self.user, self.host, self.path)
        else:
            raise Invalid("repository.type", "Choose S3-compatible storage or SFTP.")
        self.workdir = None

    def secrets(self):
        values = [self.password]
        if self.kind == "s3":
            values += [self.secret_key]
        return values

    def __enter__(self):
        os.makedirs(WORK_DIR, mode=0o700, exist_ok=True)
        self.workdir = tempfile.mkdtemp(prefix="repo-", dir=WORK_DIR)
        if self.kind == "sftp":
            with open(os.open(os.path.join(self.workdir, "key"), os.O_WRONLY | os.O_CREAT, 0o600), "w") as f:
                f.write(self.private_key)
            with open(os.path.join(self.workdir, "known_hosts"), "w") as f:
                f.write(self.known_hosts)
        return self

    def __exit__(self, *exc):
        if self.workdir:
            shutil.rmtree(self.workdir, ignore_errors=True)

    def env(self):
        env = dict(BASE_ENV)
        env["RESTIC_REPOSITORY"] = self.url
        env["RESTIC_PASSWORD"] = self.password
        env["RESTIC_CACHE_DIR"] = CACHE_DIR
        if self.kind == "s3":
            env["AWS_ACCESS_KEY_ID"] = self.access_key
            env["AWS_SECRET_ACCESS_KEY"] = self.secret_key
            env["AWS_DEFAULT_REGION"] = self.region
        return env

    def options(self):
        if self.kind != "sftp":
            return []
        strict = "yes" if self.known_hosts.strip() else "accept-new"
        command = ("ssh -i %s -p %d -o BatchMode=yes -o StrictHostKeyChecking=%s -o UserKnownHostsFile=%s %s@%s -s sftp"
                   % (os.path.join(self.workdir, "key"), self.port, strict,
                      os.path.join(self.workdir, "known_hosts"), self.user, self.host))
        return ["-o", "sftp.command=%s" % command]

    def learned_known_hosts(self):
        if self.kind != "sftp" or not self.workdir:
            return None
        try:
            with open(os.path.join(self.workdir, "known_hosts")) as f:
                return f.read()
        except OSError:
            return None

    def restic(self, *args):
        return [RESTIC, "--retry-lock", "2m", *self.options(), *args]


def scrub(value, secrets):
    for secret in secrets:
        if secret and len(secret) >= 4:
            value = value.replace(secret, "[redacted]")
    return value


def run(argv, env, timeout, secrets=()):
    try:
        done = subprocess.run(argv, stdin=subprocess.DEVNULL, capture_output=True, timeout=timeout, env=env, check=False)
    except subprocess.TimeoutExpired:
        return 124, "", "The command did not finish in time."
    except OSError as exc:
        return 127, "", str(exc)
    return (done.returncode, scrub(done.stdout.decode("utf-8", "replace"), secrets),
            scrub(done.stderr.decode("utf-8", "replace"), secrets))


def last_line(text):
    lines = [l.strip() for l in text.splitlines() if l.strip()]
    return lines[-1][:400] if lines else ""


def explain(status, err):
    low = err.lower()
    if "wrong password" in low or "no key found" in low:
        return "The repository password does not open this repository."
    if "access denied" in low or "accessdenied" in low or "signaturedoesnotmatch" in low or "invalidaccesskeyid" in low:
        return "The storage refused the access keys. Check the key ID, the secret and that the key may use this bucket."
    if "nosuchbucket" in low or "bucket does not exist" in low:
        return "The bucket does not exist. Create it at your storage provider first."
    if "host key verification failed" in low:
        return "The backup server's fingerprint has changed since the last backup. If you replaced the server on purpose, save the backup settings again to trust the new one."
    if "permission denied" in low:
        return "The backup server refused the SSH key. Add the public key shown in the panel to the server's authorized_keys."
    if "no such host" in low or "connection refused" in low or "i/o timeout" in low or "timeout" in low:
        return "The storage could not be reached. Check the address and that this server can reach it."
    return ("restic stopped with an error: %s" % last_line(err)) if last_line(err) else "restic stopped with status %d." % status


# --- jobs ------------------------------------------------------------------------


class Job:
    def __init__(self, ident, kind):
        self.id = ident
        self.kind = kind
        self.state = "running"
        self.started_at = time.time()
        self.finished_at = None
        self.result = {}
        self.detail = ""

    def public(self):
        return {"id": self.id, "kind": self.kind, "state": self.state, "startedAt": int(self.started_at),
                "finishedAt": int(self.finished_at) if self.finished_at else None,
                "result": self.result, "detail": self.detail}

    def finish(self, state, detail="", **result):
        self.result.update(result)
        self.detail = detail
        self.state = state
        self.finished_at = time.time()


JOBS = {}
JOBS_LOCK = threading.Lock()


class Busy(Exception):
    pass


def start_job(ident, kind, target):
    with JOBS_LOCK:
        now = time.time()
        for old in [i for i, j in JOBS.items() if j.finished_at and now - j.finished_at > KEEP_FINISHED_SECONDS]:
            del JOBS[old]
        existing = JOBS.get(ident)
        if existing:
            return existing, False
        # One restic command at a time: they would wait for each other's lock anyway.
        if any(j.state == "running" for j in JOBS.values()):
            raise Busy("Another backup task is running. It will be tried again shortly.")
        job = Job(ident, kind)
        JOBS[ident] = job
    threading.Thread(target=target, args=(job,), daemon=True).start()
    return job, True


def ensure_repository(repo, job, initialize):
    """0 ready, otherwise finishes the job with the reason and returns 1."""
    status, _, err = run(repo.restic("cat", "config"), repo.env(), SHORT_TIMEOUT_SECONDS, repo.secrets())
    if status == 0:
        job.result["existing"] = True
        return 0
    if status == RESTIC_NO_REPOSITORY and initialize:
        status, _, err = run(repo.restic("init"), repo.env(), SHORT_TIMEOUT_SECONDS, repo.secrets())
        if status == 0:
            job.result["existing"] = False
            job.result["created"] = True
            return 0
    if status == RESTIC_NO_REPOSITORY:
        job.finish("failed", "There is no backup repository at this address yet.")
        return 1
    job.finish("failed", explain(status, err))
    return 1


def volume_names():
    try:
        return sorted(n for n in os.listdir(VOLUMES_DIR) if os.path.isdir(os.path.join(VOLUMES_DIR, n)))
    except OSError:
        return []


def dump_database(job, hostname, secret_key):
    """A consistent copy of the database (pg_dump runs in one snapshot transaction)."""
    db_dir = os.path.join(STAGING_DIR, "db")
    shutil.rmtree(STAGING_DIR, ignore_errors=True)
    os.makedirs(db_dir, mode=0o700)
    env = dict(BASE_ENV)
    env["PGPASSWORD"] = os.environ.get("REXO_DB_APP_PASSWORD", "")
    status, _, err = run([PG_DUMP, "-h", DB_HOST, "-U", "rexo_app", "-d", "rexo", "-Fc", "-f", os.path.join(db_dir, "rexo.dump")],
                         env, LONG_TIMEOUT_SECONDS, (env["PGPASSWORD"],))
    if status != 0:
        job.finish("failed", "The database could not be saved: %s" % last_line(err))
        return False
    # The database's stored secrets are encrypted with this key, so a restore
    # on a new server needs it. The whole snapshot is encrypted.
    with open(os.open(os.path.join(db_dir, "server.env"), os.O_WRONLY | os.O_CREAT, 0o600), "w") as f:
        f.write("REXO_HOSTNAME=%s\nREXO_SECRET_KEY=%s\n" % (hostname, secret_key))
    return True


def backup_worker(job, repo, retention):
    try:
        with repo:
            if ensure_repository(repo, job, initialize=True):
                return
            if not dump_database(job, os.environ.get("REXO_HOSTNAME", ""), os.environ.get("REXO_SECRET_KEY", "")):
                return
            paths = [os.path.join(VOLUMES_DIR, n) for n in volume_names()] + [STAGING_DIR]
            status, out, err = run(repo.restic("backup", "--json", "--tag", TAG, "--host", "rexo", *paths),
                                   repo.env(), LONG_TIMEOUT_SECONDS, repo.secrets())
            shutil.rmtree(STAGING_DIR, ignore_errors=True)
            summary = {}
            for line in out.splitlines():
                try:
                    item = json.loads(line)
                except ValueError:
                    continue
                if isinstance(item, dict) and item.get("message_type") == "summary":
                    summary = item
            # 3: some files could not be read; the snapshot was still made.
            if status not in (0, 3) or not summary.get("snapshot_id"):
                job.finish("failed", explain(status, err))
                return
            partial = status == 3
            job.result.update({
                "snapshotId": summary.get("snapshot_id"),
                "filesNew": summary.get("files_new", 0),
                "filesChanged": summary.get("files_changed", 0),
                "bytesAdded": summary.get("data_added", 0),
                "totalBytes": summary.get("total_bytes_processed", 0),
                "volumes": volume_names(),
            })
            status, _, err = run(repo.restic("forget", "--tag", TAG, "--keep-daily", str(retention["daily"]),
                                             "--keep-weekly", str(retention["weekly"]), "--keep-monthly",
                                             str(retention["monthly"]), "--prune"),
                                 repo.env(), LONG_TIMEOUT_SECONDS, repo.secrets())
            notes = []
            if partial:
                notes.append("Some files changed while they were being read and were skipped; they will be saved next time.")
            if status != 0:
                notes.append("The backup was saved, but old backups could not be removed: %s" % explain(status, err))
            detail = " ".join(notes)
            job.finish("succeeded", detail, knownHosts=repo.learned_known_hosts())
    except Exception as exc:  # noqa: BLE001
        shutil.rmtree(STAGING_DIR, ignore_errors=True)
        job.finish("failed", "The backup stopped unexpectedly: %s" % scrub(str(exc), repo.secrets())[:300])


def check_worker(job, repo):
    try:
        with repo:
            if ensure_repository(repo, job, initialize=False):
                return
            # Reads a twentieth of the stored data each time, so over a few
            # weeks of checks every part is read back once.
            status, out, err = run(repo.restic("check", "--read-data-subset=5%"), repo.env(), LONG_TIMEOUT_SECONDS, repo.secrets())
            if status != 0:
                job.finish("failed", explain(status, err + out))
                return
            job.finish("succeeded", "", knownHosts=repo.learned_known_hosts())
    except Exception as exc:  # noqa: BLE001
        job.finish("failed", "The check stopped unexpectedly: %s" % scrub(str(exc), repo.secrets())[:300])


def init_worker(job, repo):
    try:
        with repo:
            if ensure_repository(repo, job, initialize=True):
                return
            job.finish("succeeded", "", knownHosts=repo.learned_known_hosts())
    except Exception as exc:  # noqa: BLE001
        job.finish("failed", "Connecting to the storage stopped unexpectedly: %s" % scrub(str(exc), repo.secrets())[:300])


def restore_worker(job, repo, snapshot, maildir):
    target = os.path.join(RESTORE_DIR, job.id)
    try:
        with repo:
            if ensure_repository(repo, job, initialize=False):
                return
            shutil.rmtree(target, ignore_errors=True)
            source = "%s:%s" % (snapshot, os.path.join(VOLUMES_DIR, "maildata", maildir).rstrip("/"))
            status, _, err = run(repo.restic("restore", source, "--target", target), repo.env(), LONG_TIMEOUT_SECONDS, repo.secrets())
            if status != 0:
                shutil.rmtree(target, ignore_errors=True)
                job.finish("failed", explain(status, err))
                return
            if not os.path.isdir(os.path.join(target, "Maildir")):
                shutil.rmtree(target, ignore_errors=True)
                job.finish("failed", "That backup holds no mail for this mailbox.")
                return
            job.finish("succeeded", "", path=job.id, knownHosts=repo.learned_known_hosts())
    except Exception as exc:  # noqa: BLE001
        shutil.rmtree(target, ignore_errors=True)
        job.finish("failed", "The restore stopped unexpectedly: %s" % scrub(str(exc), repo.secrets())[:300])


def retention_values(raw):
    raw = raw if isinstance(raw, dict) else {}
    return {
        "daily": whole(raw.get("daily", 7), "retention.daily", 1, 365),
        "weekly": whole(raw.get("weekly", 4), "retention.weekly", 0, 260),
        "monthly": whole(raw.get("monthly", 6), "retention.monthly", 0, 120),
    }


def list_snapshots(repo):
    with repo:
        status, out, err = run(repo.restic("snapshots", "--json", "--tag", TAG), repo.env(), SHORT_TIMEOUT_SECONDS, repo.secrets())
    if status != 0:
        return None, explain(status, err)
    try:
        items = json.loads(out or "[]")
    except ValueError:
        return None, "restic gave a list that could not be read."
    snapshots = []
    for item in items if isinstance(items, list) else []:
        if not isinstance(item, dict) or not isinstance(item.get("id"), str):
            continue
        summary = item.get("summary") if isinstance(item.get("summary"), dict) else {}
        snapshots.append({"id": item["id"], "shortId": item.get("short_id") or item["id"][:8], "time": item.get("time"),
                          "totalBytes": summary.get("total_bytes_processed"), "paths": item.get("paths") or []})
    snapshots.sort(key=lambda s: s.get("time") or "", reverse=True)
    return snapshots, ""


def generate_ssh_key():
    with tempfile.TemporaryDirectory(dir=WORK_DIR if os.path.isdir(WORK_DIR) else None) as tmp:
        path = os.path.join(tmp, "key")
        status, _, err = run([SSH_KEYGEN, "-q", "-t", "ed25519", "-N", "", "-C", "rexo-backup", "-f", path], BASE_ENV, 30)
        if status != 0:
            return None
        with open(path) as f:
            private = f.read()
        with open(path + ".pub") as f:
            public = f.read().strip()
    return {"privateKey": private, "publicKey": public}


# --- HTTP --------------------------------------------------------------------------


def token_digest(value):
    return hashlib.sha256(value.encode("utf-8", "replace")).digest()


class Handler(BaseHTTPRequestHandler):
    server_version = "rexo-backup-agent"
    sys_version = ""
    timeout = 30
    expected_digest = b""

    def log_message(self, format, *args):  # noqa: A002
        sys.stdout.write("backup-agent: %s %s\n" % (self.address_string(), format % args))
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
        try:
            data = json.loads(raw.decode("utf-8")) if raw else {}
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
            self.error(401, "unauthorized", "A valid backup agent token is required.")
            return
        try:
            if path == "/jobs" and method == "POST":
                return self.handle_job(self.read_json())
            if path == "/snapshots" and method == "POST":
                repo = Repository(self.read_json().get("repository"))
                snapshots, problem = list_snapshots(repo)
                if snapshots is None:
                    self.error(502, "repository_unavailable", problem)
                else:
                    self.send_json(200, {"snapshots": snapshots})
                return
            if path == "/ssh-key" and method == "POST":
                keys = generate_ssh_key()
                if keys is None:
                    self.error(500, "keygen_failed", "A new SSH key could not be made.")
                else:
                    self.send_json(200, keys)
                return
            match = JOB_PATH.fullmatch(path)
            if match and method == "GET":
                job = JOBS.get(job_id(match.group(1)))
                if job is None:
                    self.error(404, "job_not_found", "There is no job with that id.")
                else:
                    self.send_json(200, job.public())
                return
            match = RESTORE_PATH.fullmatch(path)
            if match and method == "DELETE":
                shutil.rmtree(os.path.join(RESTORE_DIR, job_id(match.group(1))), ignore_errors=True)
                self.send_json(200, {"ok": True})
                return
        except Invalid as exc:
            self.error(400, "invalid_request", exc.message, exc.field)
            return
        except Busy as exc:
            self.error(429, "busy", str(exc))
            return
        self.error(404, "not_found", "No such endpoint.")

    def handle_job(self, data):
        ident = job_id(data.get("id"))
        kind = data.get("kind")
        if kind not in ("backup", "check", "init", "restore"):
            raise Invalid("kind", "The job kind must be backup, check, init or restore.")
        repo = Repository(data.get("repository"))
        if kind == "backup":
            retention = retention_values(data.get("retention"))
            target = lambda j: backup_worker(j, repo, retention)  # noqa: E731
        elif kind == "check":
            target = lambda j: check_worker(j, repo)  # noqa: E731
        elif kind == "init":
            target = lambda j: init_worker(j, repo)  # noqa: E731
        else:
            snapshot = pattern(data.get("snapshot"), SNAPSHOT_RE, "snapshot", "The snapshot id is not valid.")
            maildir = pattern(data.get("maildir"), MAILDIR_RE, "maildir", "The mailbox folder is not valid.")
            target = lambda j: restore_worker(j, repo, snapshot, maildir)  # noqa: E731
        job, created = start_job(ident, kind, target)
        self.send_json(202 if created else 200, job.public())

    def do_GET(self):  # noqa: N802
        self.route("GET")

    def do_POST(self):  # noqa: N802
        self.route("POST")

    def do_DELETE(self):  # noqa: N802
        self.route("DELETE")


def bind_address(name):
    for _ in range(30):
        try:
            return socket.gethostbyname(name)
        except OSError:
            time.sleep(2)
    raise OSError("the name %s did not resolve" % name)


def main():
    token = os.environ.get("REXO_BACKUP_AGENT_TOKEN", "")
    if len(token) < MIN_TOKEN_LENGTH:
        sys.stderr.write("backup-agent: REXO_BACKUP_AGENT_TOKEN is missing or shorter than %d characters; not starting\n"
                         % MIN_TOKEN_LENGTH)
        return 78
    Handler.expected_digest = token_digest(token)
    try:
        address = bind_address(BIND_NAME)
    except OSError as exc:
        sys.stderr.write("backup-agent: %s; not starting\n" % exc)
        return 78
    server = ThreadingHTTPServer((address, PORT), Handler)
    server.daemon_threads = True
    sys.stdout.write("backup-agent: listening on %s:%d, saving: %s\n" % (address, PORT, " ".join(volume_names()) or "no volumes"))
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
