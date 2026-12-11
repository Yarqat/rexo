"""Tests for deployment/backup/backup-agent.py.

restic, pg_dump and ssh-keygen are replaced by small scripts that record how
they were called (arguments and the names of secret environment variables),
so the tests need only Python 3.
"""

import importlib.util
import json
import os
import stat
import tempfile
import threading
import time
import unittest
import urllib.error
import urllib.request
from http.server import ThreadingHTTPServer

HERE = os.path.dirname(os.path.abspath(__file__))
TOKEN = "backup-test-token-0123456789"
JOB = "33333333-2222-4333-8444-555555555555"
PASSWORD = "repository-password-xyz"
SECRET = "storage-secret-key-abc"

RESTIC_STUB = """#!/bin/sh
dir="$(dirname "$0")"
printf '%s\\n' "$*" >>"$dir/restic.log"
# Prove secrets arrived in the environment, without writing them down.
[ -n "$RESTIC_PASSWORD" ] && echo "password-in-env repo=$RESTIC_REPOSITORY" >>"$dir/restic.log"
[ "$RESTIC_PASSWORD" = "repository-password-xyz" ] || { echo "Fatal: wrong password or no key found" >&2; exit 12; }
case "$*" in
  *"cat config"*) [ -f "$dir/no-repo" ] && { echo "Fatal: repository does not exist" >&2; exit 10; }; exit 0 ;;
  *" init"*) rm -f "$dir/no-repo"; exit 0 ;;
  *" backup "*)
    echo '{"message_type":"status","percent_done":0.5}'
    echo '{"message_type":"summary","files_new":12,"files_changed":1,"data_added":4096,"total_bytes_processed":99999,"snapshot_id":"abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789"}'
    exit 0 ;;
  *" forget "*) exit 0 ;;
  *" check "*) exit "$(cat "$dir/check-status" 2>/dev/null || echo 0)" ;;
  *" snapshots "*) echo '[{"id":"abcdef0123456789","short_id":"abcdef01","time":"2026-12-10T03:30:00Z","paths":["/volumes/maildata"],"summary":{"total_bytes_processed":99999}}]'; exit 0 ;;
  *" restore "*)
    target=""; prev=""
    for a in "$@"; do [ "$prev" = "--target" ] && target="$a"; prev="$a"; done
    mkdir -p "$target/Maildir/cur" && echo mail >"$target/Maildir/cur/1"; exit 0 ;;
esac
exit 0
"""

PG_DUMP_STUB = """#!/bin/sh
dir="$(dirname "$0")"
printf '%s\\n' "$*" >>"$dir/pg_dump.log"
out=""; prev=""
for a in "$@"; do [ "$prev" = "-f" ] && out="$a"; prev="$a"; done
printf 'PGDMP' >"$out"
"""

KEYGEN_STUB = """#!/bin/sh
out=""; prev=""
for a in "$@"; do [ "$prev" = "-f" ] && out="$a"; prev="$a"; done
printf -- '-----BEGIN OPENSSH PRIVATE KEY-----\\nabc\\n-----END OPENSSH PRIVATE KEY-----\\n' >"$out"
printf 'ssh-ed25519 AAAAC3Nza rexo-backup\\n' >"$out.pub"
"""


def write_exec(path, body):
    with open(path, "w") as f:
        f.write(body)
    os.chmod(path, os.stat(path).st_mode | stat.S_IEXEC)


class Base(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix="rexo-backup-test-")
        write_exec(os.path.join(self.tmp, "restic"), RESTIC_STUB)
        write_exec(os.path.join(self.tmp, "pg_dump"), PG_DUMP_STUB)
        write_exec(os.path.join(self.tmp, "ssh-keygen"), KEYGEN_STUB)
        for name in ("volumes/maildata/d/m/Maildir", "volumes/dkim", "restore", "work"):
            os.makedirs(os.path.join(self.tmp, name))
        env = {
            "REXO_RESTIC_BIN": "restic", "REXO_PG_DUMP_BIN": "pg_dump", "REXO_SSH_KEYGEN_BIN": "ssh-keygen",
            "REXO_BACKUP_VOLUMES_DIR": "volumes", "REXO_BACKUP_STAGING_DIR": "staging", "REXO_RESTORE_DIR": "restore",
            "REXO_BACKUP_WORK_DIR": "work",
        }
        for key, rel in env.items():
            os.environ[key] = os.path.join(self.tmp, rel)
        os.environ["REXO_SECRET_KEY"] = "ab" * 32
        os.environ["REXO_HOSTNAME"] = "mail.example.org"
        spec = importlib.util.spec_from_file_location("backup_agent", os.path.join(HERE, "..", "backup", "backup-agent.py"))
        self.agent = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(self.agent)

    def log(self, name="restic.log"):
        try:
            with open(os.path.join(self.tmp, name)) as f:
                return f.read()
        except OSError:
            return ""

    def s3(self, **over):
        base = {"type": "s3", "endpoint": "s3.eu-central-1.amazonaws.com", "bucket": "rexo-backups", "prefix": "server1",
                "region": "eu-central-1", "accessKeyId": "AKIAEXAMPLE", "secretAccessKey": SECRET, "password": PASSWORD}
        base.update(over)
        return base


class RepositoryTests(Base):
    def test_s3_url_is_built_from_parts(self):
        repo = self.agent.Repository(self.s3())
        self.assertEqual(repo.url, "s3:https://s3.eu-central-1.amazonaws.com/rexo-backups/server1")
        self.assertEqual(repo.env()["AWS_SECRET_ACCESS_KEY"], SECRET)
        self.assertEqual(repo.env()["RESTIC_PASSWORD"], PASSWORD)
        self.assertNotIn(PASSWORD, " ".join(repo.restic("snapshots")))
        self.assertEqual(self.agent.Repository(self.s3(endpoint="abc.r2.cloudflarestorage.com", region="auto", prefix="")).url,
                         "s3:https://abc.r2.cloudflarestorage.com/rexo-backups")
        self.assertEqual(self.agent.Repository(self.s3(endpoint="minio.example.com:9000")).url,
                         "s3:https://minio.example.com:9000/rexo-backups/server1")

    def test_refuses_anything_that_could_name_another_backend(self):
        bad = [
            {"type": "local"}, {"type": "rclone"}, {"endpoint": "localhost"}, {"endpoint": "s3.example.com/../x"},
            {"endpoint": "http://s3.example.com"}, {"bucket": "Bad_Bucket"}, {"bucket": "a"}, {"prefix": "../etc"},
            {"prefix": "/abs"}, {"prefix": "a b"}, {"region": "EU WEST"}, {"accessKeyId": ""}, {"secretAccessKey": "a\x00b"},
            {"password": ""},
        ]
        for change in bad:
            with self.assertRaises(self.agent.Invalid, msg=str(change)):
                self.agent.Repository(self.s3(**change))

    def test_sftp(self):
        raw = {"type": "sftp", "host": "backup.example.com", "port": 2222, "user": "rexo", "path": "/srv/rexo",
               "privateKey": "-----BEGIN OPENSSH PRIVATE KEY-----\nabc\n-----END OPENSSH PRIVATE KEY-----", "password": PASSWORD}
        repo = self.agent.Repository(raw)
        self.assertEqual(repo.url, "sftp:rexo@backup.example.com:/srv/rexo")
        with repo:
            options = repo.options()
            self.assertIn("StrictHostKeyChecking=accept-new", options[1])
            self.assertIn("-p 2222", options[1])
            key = os.path.join(repo.workdir, "key")
            self.assertEqual(stat.S_IMODE(os.stat(key).st_mode), 0o600)
        self.assertFalse(os.path.exists(key), "the private key file was left behind")
        raw["knownHosts"] = "backup.example.com ssh-ed25519 AAAAC3Nza"
        with self.agent.Repository(raw) as repo:
            self.assertIn("StrictHostKeyChecking=yes", repo.options()[1])
        for change in ({"host": "10.0.0.1"}, {"user": "root;x"}, {"path": "../x"}, {"privateKey": "not a key"},
                       {"knownHosts": "host $(reboot)"}):
            with self.assertRaises(self.agent.Invalid, msg=str(change)):
                self.agent.Repository({**raw, **change})

    def test_retention(self):
        self.assertEqual(self.agent.retention_values({}), {"daily": 7, "weekly": 4, "monthly": 6})
        for bad in ({"daily": 0}, {"weekly": -1}, {"monthly": 500}, {"daily": "7"}):
            with self.assertRaises(self.agent.Invalid):
                self.agent.retention_values(bad)


class HttpTests(Base):
    def setUp(self):
        super().setUp()
        self.agent.Handler.expected_digest = self.agent.token_digest(TOKEN)
        self.server = ThreadingHTTPServer(("127.0.0.1", 0), self.agent.Handler)
        self.url = "http://127.0.0.1:%d" % self.server.server_address[1]
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()

    def call(self, method, path, body=None, token=TOKEN):
        data = json.dumps(body).encode() if body is not None else None
        req = urllib.request.Request(self.url + path, data=data, method=method)
        if token is not None:
            req.add_header("Authorization", "Bearer " + token)
        try:
            with urllib.request.urlopen(req, timeout=10) as res:
                return res.status, json.loads(res.read() or b"{}")
        except urllib.error.HTTPError as err:
            return err.code, json.loads(err.read() or b"{}")

    def wait(self, ident):
        for _ in range(200):
            body = self.call("GET", "/jobs/" + ident)[1]
            if body.get("state") != "running":
                return body
            time.sleep(0.05)
        self.fail("job did not finish")

    def test_auth(self):
        self.assertEqual(self.call("GET", "/health", token=None)[0], 200)
        for token in (None, "nope", TOKEN + "1"):
            self.assertEqual(self.call("POST", "/jobs", {}, token=token)[0], 401)

    def test_backup_initialises_dumps_saves_and_prunes(self):
        open(os.path.join(self.tmp, "no-repo"), "w").close()
        status, _ = self.call("POST", "/jobs", {"id": JOB, "kind": "backup", "repository": self.s3(),
                                                 "retention": {"daily": 7, "weekly": 4, "monthly": 12}})
        self.assertEqual(status, 202)
        done = self.wait(JOB)
        self.assertEqual(done["state"], "succeeded", done)
        self.assertEqual(done["result"]["snapshotId"][:8], "abcdef01")
        self.assertEqual(done["result"]["filesNew"], 12)
        self.assertEqual(done["result"]["volumes"], ["dkim", "maildata"])
        self.assertTrue(done["result"]["created"])
        log = self.log()
        self.assertIn(" init", log)
        self.assertIn("backup --json --tag rexo --host rexo %s/volumes/dkim %s/volumes/maildata %s/staging" % (self.tmp, self.tmp, self.tmp), log)
        self.assertIn("forget --tag rexo --keep-daily 7 --keep-weekly 4 --keep-monthly 12 --prune", log)
        self.assertIn("password-in-env repo=s3:https://s3.eu-central-1.amazonaws.com/rexo-backups/server1", log)
        self.assertNotIn(PASSWORD, log)
        self.assertNotIn(SECRET, log)
        self.assertNotIn(PASSWORD, json.dumps(done))
        self.assertIn("-h postgres -U rexo_app -d rexo -Fc", self.log("pg_dump.log"))
        self.assertFalse(os.path.exists(os.path.join(self.tmp, "staging")), "the database dump was left on disk")

    def test_wrong_password_is_explained(self):
        self.call("POST", "/jobs", {"id": JOB, "kind": "check", "repository": self.s3(password="wrong-password")})
        done = self.wait(JOB)
        self.assertEqual(done["state"], "failed")
        self.assertIn("password does not open", done["detail"])

    def test_check_does_not_create_a_repository(self):
        open(os.path.join(self.tmp, "no-repo"), "w").close()
        self.call("POST", "/jobs", {"id": JOB, "kind": "check", "repository": self.s3()})
        done = self.wait(JOB)
        self.assertEqual(done["state"], "failed")
        self.assertNotIn(" init", self.log())

    def test_restore_of_one_mailbox(self):
        body = {"id": JOB, "kind": "restore", "repository": self.s3(), "snapshot": "abcdef01",
                "maildir": "0a1b2c3d-0000-4000-8000-000000000001/0a1b2c3d-0000-4000-8000-000000000002/"}
        self.assertEqual(self.call("POST", "/jobs", body)[0], 202)
        done = self.wait(JOB)
        self.assertEqual(done["state"], "succeeded", done)
        self.assertEqual(done["result"]["path"], JOB)
        self.assertIn("restore abcdef01:%s/volumes/maildata/0a1b2c3d-0000-4000-8000-000000000001/0a1b2c3d-0000-4000-8000-000000000002 --target %s/restore/%s"
                      % (self.tmp, self.tmp, JOB), self.log())
        self.assertTrue(os.path.isdir(os.path.join(self.tmp, "restore", JOB, "Maildir")))
        self.assertEqual(self.call("DELETE", "/restore/" + JOB)[0], 200)
        self.assertFalse(os.path.exists(os.path.join(self.tmp, "restore", JOB)))
        for bad in ({"maildir": "../../etc/"}, {"maildir": "/abs/x/"}, {"snapshot": "latest;x"}):
            other = dict(body, id="44444444-2222-4333-8444-555555555555", **bad)
            self.assertEqual(self.call("POST", "/jobs", other)[0], 400, bad)
        self.assertEqual(self.call("DELETE", "/restore/../../etc")[0], 404)

    def test_snapshots_and_keys(self):
        status, body = self.call("POST", "/snapshots", {"repository": self.s3()})
        self.assertEqual(status, 200)
        self.assertEqual(body["snapshots"][0]["shortId"], "abcdef01")
        status, body = self.call("POST", "/snapshots", {"repository": self.s3(password="bad-one-here")})
        self.assertEqual(status, 502)
        status, keys = self.call("POST", "/ssh-key", {})
        self.assertEqual(status, 200)
        self.assertTrue(keys["privateKey"].startswith("-----BEGIN OPENSSH PRIVATE KEY-----"))
        self.assertTrue(keys["publicKey"].startswith("ssh-ed25519 "))

    def test_unknown_kind(self):
        self.assertEqual(self.call("POST", "/jobs", {"id": JOB, "kind": "shell", "repository": self.s3()})[0], 400)


if __name__ == "__main__":
    unittest.main()
