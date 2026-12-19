"""Tests for the encrypted-storage part of deployment/dovecot/migration-agent.py.

    python3 -m unittest discover -s deployment/tests -v

doveadm is replaced by a small script that records its arguments and keeps
the "user key" in a file, so the tests run anywhere with Python 3 and no
Dovecot. What they check is the agent's own behaviour: the key secret never
reaches a command line, keys Rexo does not know are never replaced, and
existing mail is only removed after its encrypted copy is in place.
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
TOKEN = "migration-test-token-0123456789"
JOB = "11111111-2222-4333-8444-555555555555"
USER = "hana@example.org"
KEY = "ab" * 32
OTHER_KEY = "cd" * 32
MAILDIR = "aaaaaaaa-1111-4111-8111-111111111111/bbbbbbbb-2222-4222-8222-222222222222/"

DOVEADM_STUB = """#!/bin/sh
d="$(dirname "$0")"
printf '%s\\n' "$*" >>"$d/calls.log"
key=""
if [ "$1" = "-c" ]; then
  cp "$2" "$d/last.conf"
  key="$(grep '^crypt_user_key_password = ' "$2" | cut -d'"' -f2)"
fi
case "$*" in
  *"cryptokey generate -U"*)
    [ -f "$d/generate-fail" ] && { echo "Error: cannot generate" >&2; exit 1; }
    case "$*" in
      *" -f "*) printf '%s' "$key" >"$d/userkey" ;;
      *) [ -f "$d/userkey" ] || printf '%s' "$key" >"$d/userkey" ;;
    esac
    exit 0 ;;
  *"cryptokey generate -f"*) exit 0 ;;
  *"cryptokey export"*)
    if [ -n "$key" ] && [ "$(cat "$d/userkey" 2>/dev/null)" = "$key" ]; then echo "-----BEGIN PRIVATE KEY-----"; exit 0; fi
    echo "Error: Cannot decrypt key: wrong password" >&2; exit 1 ;;
  *"mailbox list"*) printf 'INBOX\\nSent\\nShared/bob@example.org/INBOX\\n'; exit 0 ;;
  *"mailbox status"*) printf 'messages\\tuidnext\\n3\\t4\\n'; exit 0 ;;
  *" search "*) printf 'g1 1\\ng2 2\\ng3 3\\n'; exit 0 ;;
esac
exit 0
"""


def load_agent(tmp):
    os.environ["REXO_DOVEADM_BIN"] = os.path.join(tmp, "doveadm")
    os.environ["REXO_MIGRATION_RUN_DIR"] = os.path.join(tmp, "run")
    os.environ["REXO_RESTORE_ROOT"] = os.path.join(tmp, "restore")
    os.environ["REXO_VMAIL_ROOT"] = os.path.join(tmp, "vmail")
    spec = importlib.util.spec_from_file_location("migration_agent_crypt", os.path.join(HERE, "..", "dovecot", "migration-agent.py"))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class Base(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix="rexo-crypt-test-")
        path = os.path.join(self.tmp, "doveadm")
        with open(path, "w") as f:
            f.write(DOVEADM_STUB)
        os.chmod(path, os.stat(path).st_mode | stat.S_IEXEC)
        self.agent = load_agent(self.tmp)
        self.agent.Handler.expected_digest = self.agent.token_digest(TOKEN)
        self.server = ThreadingHTTPServer(("127.0.0.1", 0), self.agent.Handler)
        self.url = "http://127.0.0.1:%d" % self.server.server_address[1]
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    def tearDown(self):
        for job in list(self.agent.JOBS.values()):
            self.agent.cancel_job(job)
        self.server.shutdown()
        self.server.server_close()

    def calls(self):
        try:
            with open(os.path.join(self.tmp, "calls.log")) as f:
                return f.read()
        except OSError:
            return ""

    def call(self, method, path, body=None):
        data = json.dumps(body).encode() if body is not None else None
        req = urllib.request.Request(self.url + path, data=data, method=method)
        req.add_header("Authorization", "Bearer " + TOKEN)
        if data:
            req.add_header("Content-Type", "application/json")
        try:
            with urllib.request.urlopen(req, timeout=20) as res:
                return res.status, json.loads(res.read() or b"{}")
        except urllib.error.HTTPError as err:
            return err.code, json.loads(err.read() or b"{}")

    def message(self, folder_dir, name, encrypted):
        cur = os.path.join(self.tmp, "vmail", MAILDIR, "Maildir", folder_dir, "cur")
        os.makedirs(cur, exist_ok=True)
        with open(os.path.join(cur, name), "wb") as f:
            f.write((self.agent.CRYPT_MAGIC + b"\x00ciphertext") if encrypted else b"From: a@example.org\r\n\r\nhello\r\n")


class KeyTests(Base):
    def test_creates_the_user_key_with_the_secret_in_a_private_file_only(self):
        status, body = self.call("POST", "/crypt/keys", {"user": USER, "key": KEY})
        self.assertEqual((status, body), (200, {"ok": True}))
        self.assertIn("mailbox cryptokey generate -U -u %s" % USER, self.calls())
        self.assertNotIn(KEY, self.calls(), "the key secret was on a command line")
        with open(os.path.join(self.tmp, "last.conf")) as f:
            conf = f.read()
        self.assertIn('crypt_user_key_password = "%s"' % KEY, conf)
        self.assertIn("mail_crypt = yes", conf)
        self.assertIn("!include /etc/dovecot/dovecot.conf", conf)
        self.assertEqual(os.listdir(os.path.join(self.tmp, "run")), [], "a configuration file with the key was left behind")

    def test_never_replaces_keys_made_with_another_secret(self):
        self.assertEqual(self.call("POST", "/crypt/keys", {"user": USER, "key": KEY})[0], 200)
        status, body = self.call("POST", "/crypt/keys", {"user": USER, "key": OTHER_KEY})
        self.assertEqual(status, 409)
        self.assertEqual(body["error"]["code"], "keys_exist")
        with open(os.path.join(self.tmp, "userkey")) as f:
            self.assertEqual(f.read(), KEY)

    def test_reports_a_failed_generation(self):
        open(os.path.join(self.tmp, "generate-fail"), "w").close()
        status, body = self.call("POST", "/crypt/keys", {"user": USER, "key": KEY})
        self.assertEqual(status, 502)
        self.assertIn("cannot generate", body["error"]["message"])

    def test_refuses_bad_values(self):
        for body in ({"user": USER, "key": "short"}, {"user": USER, "key": KEY.upper()}, {"user": "Hana@x", "key": KEY}, {"user": USER}):
            self.assertEqual(self.call("POST", "/crypt/keys", body)[0], 400, body)
        self.assertEqual(self.calls(), "")

    def test_starts_over_with_new_user_and_folder_keys_for_its_own_folders_only(self):
        self.call("POST", "/crypt/keys", {"user": USER, "key": KEY})
        status, body = self.call("POST", "/crypt/replace-keys", {"user": USER, "key": OTHER_KEY})
        self.assertEqual((status, body), (200, {"ok": True, "foldersNotRenewed": []}))
        calls = self.calls()
        self.assertIn("mailbox cryptokey generate -U -f -u %s" % USER, calls)
        self.assertIn("mailbox cryptokey generate -f -u %s INBOX" % USER, calls)
        self.assertIn("mailbox cryptokey generate -f -u %s Sent" % USER, calls)
        self.assertNotIn("Shared/bob", calls.split("mailbox list")[-1])
        with open(os.path.join(self.tmp, "userkey")) as f:
            self.assertEqual(f.read(), OTHER_KEY)


class ScanAndEncryptTests(Base):
    def test_counts_messages_by_whether_they_start_with_the_mail_crypt_header(self):
        self.message("", "1.eml", False)
        self.message("", "2.eml", True)
        self.message(".Sent", "3.eml", False)
        self.message(".Archive.2025", "4.eml", True)
        status, body = self.call("POST", "/crypt/scan", {"user": USER, "maildir": MAILDIR})
        self.assertEqual((status, body), (200, {"plain": 2, "encrypted": 2}))
        folders = self.agent.scan_mailbox(os.path.join(self.tmp, "vmail", MAILDIR, "Maildir"))
        self.assertEqual(folders["Archive/2025"], (0, 1))

    def test_refuses_a_mailbox_folder_outside_the_mail_volume(self):
        for bad in ("../../etc/", "aaaa/../../", "/etc/passwd", "x", None):
            self.assertEqual(self.call("POST", "/crypt/scan", {"user": USER, "maildir": bad})[0], 400, bad)

    def test_encrypts_existing_mail_copy_first_and_removes_originals_only_after(self):
        self.call("POST", "/crypt/keys", {"user": USER, "key": KEY})
        self.message("", "1.eml", False)
        self.message(".Sent", "2.eml", True)
        status, body = self.call("POST", "/crypt/encrypt", {"id": JOB, "user": USER, "key": KEY, "maildir": MAILDIR})
        self.assertEqual(status, 202)
        self.assertEqual(body["kind"], "encrypt")
        for _ in range(200):
            body = self.call("GET", "/jobs/" + JOB)[1]
            if body["state"] != "running":
                break
            time.sleep(0.05)
        self.assertEqual(body["state"], "finished", body)
        self.assertEqual(body["sourceMessages"], 1)
        calls = [line for line in self.calls().splitlines() if "cryptokey" not in line]
        steps = [line.split(" -u ")[0].split(".conf ")[-1] + " " + line.split(" -u ")[1] for line in calls if " -u " in line]
        inbox = [s for s in steps if "Rexo encrypting/INBOX" in s or "mailbox INBOX" in s]
        self.assertEqual(
            [s.split(" ")[0] for s in inbox if s.split(" ")[0] in ("copy", "expunge", "move")],
            ["copy", "expunge", "move"],
            "the originals must only be removed after the encrypted copies exist",
        )
        # Sent held only encrypted files, and other people's shared folders are never touched.
        self.assertNotIn("mailbox Sent uid", self.calls())
        self.assertNotIn("Shared/", "\n".join(s for s in steps if s.startswith(("copy", "expunge", "move"))))
        self.assertNotIn(KEY, self.calls())

    def test_will_not_encrypt_with_a_secret_that_does_not_open_the_key(self):
        self.call("POST", "/crypt/keys", {"user": USER, "key": KEY})
        self.call("POST", "/crypt/encrypt", {"id": JOB, "user": USER, "key": OTHER_KEY, "maildir": MAILDIR})
        for _ in range(200):
            body = self.call("GET", "/jobs/" + JOB)[1]
            if body["state"] != "running":
                break
            time.sleep(0.05)
        self.assertEqual(body["state"], "failed")
        self.assertNotIn(" copy ", self.calls())
        self.assertNotIn(" expunge ", self.calls())


if __name__ == "__main__":
    unittest.main()
