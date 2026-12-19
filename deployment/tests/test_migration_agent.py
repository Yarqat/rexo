"""Tests for deployment/dovecot/migration-agent.py.

    python3 -m unittest discover -s deployment/tests -v

doveadm is replaced by a small script that records its arguments, so the
tests run anywhere with Python 3 and no Dovecot.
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


def load_agent(tmp):
    os.environ["REXO_DOVEADM_BIN"] = os.path.join(tmp, "doveadm")
    os.environ["REXO_MIGRATION_RUN_DIR"] = os.path.join(tmp, "run")
    os.environ["REXO_RESTORE_ROOT"] = os.path.join(tmp, "restore")
    spec = importlib.util.spec_from_file_location("migration_agent", os.path.join(HERE, "..", "dovecot", "migration-agent.py"))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    module.PROGRESS_INTERVAL_SECONDS = 0.05
    # Public names resolve to a documentation address treated as public here;
    # "internal.example.net" resolves to a private one.
    def fake_resolve(host, port):
        if host == "internal.example.net":
            return ["10.1.2.3"]
        if host == "loopback.example.net":
            return ["127.0.0.1"]
        return ["93.184.216.34"]
    module.resolve_host = fake_resolve
    return module


DOVEADM_STUB = """#!/bin/sh
log="$(dirname "$0")/calls.log"
printf '%s\\n' "$*" >>"$log"
# The source configuration is readable while the command runs; record it.
case "$2" in */run/imapc-*) cp "$2" "$(dirname "$0")/last.conf" ;; esac
case "$*" in
  *"mail_driver=imapc"*"mailbox status"*)
    [ -f "$(dirname "$0")/fail-login" ] && { echo "Error: imapc(imap.example.com:993): Authentication failed: [AUTHENTICATIONFAILED] Invalid credentials" >&2; exit 75; }
    printf 'mailbox\\tmessages\\nINBOX\\t40\\n[Gmail]/Sent Mail\\t10\\n[Gmail]/All Mail\\t500\\n'; exit 0 ;;
  *"mailbox status"*) n=$(cat "$(dirname "$0")/local-count" 2>/dev/null || echo 5); printf 'mailbox\\tmessages\\nINBOX\\t%s\\n' "$n"; exit 0 ;;
  *" sync "*) echo 55 >"$(dirname "$0")/local-count"; [ -f "$(dirname "$0")/slow" ] && sleep 30; exit "$(cat "$(dirname "$0")/sync-status" 2>/dev/null || echo 0)" ;;
  *"mailbox list"*) echo "[Gmail]/Sent Mail"; exit 0 ;;
esac
exit 0
"""


class Base(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix="rexo-migration-test-")
        path = os.path.join(self.tmp, "doveadm")
        with open(path, "w") as f:
            f.write(DOVEADM_STUB)
        os.chmod(path, os.stat(path).st_mode | stat.S_IEXEC)
        self.agent = load_agent(self.tmp)

    def calls(self):
        try:
            with open(os.path.join(self.tmp, "calls.log")) as f:
                return f.read()
        except OSError:
            return ""

    def source(self, **over):
        base = {"host": "imap.gmail.com", "port": 993, "tls": "imaps", "username": "hana@gmail.com",
                "password": 'p"a\\ss%{user}word'}
        base.update(over)
        return base


class ValidationTests(Base):
    def test_accepts_a_normal_source(self):
        s = self.agent.source_settings(self.source())
        self.assertEqual(s["host"], "imap.gmail.com")
        self.assertEqual(s["tls"], "imaps")

    def test_refuses_bad_sources(self):
        bad = [
            {"host": "localhost"}, {"host": "postgres"}, {"host": "10.0.0.1"}, {"host": "imap.example.com;rm"},
            {"host": "-x.example.com"}, {"host": "internal.example.net"}, {"host": "loopback.example.net"},
            {"port": 25}, {"port": 0}, {"port": 70000}, {"port": "993"}, {"port": True},
            {"tls": "none"}, {"tls": "no"}, {"username": ""}, {"password": ""}, {"password": "a\nb"},
            {"username": "x" * 400}, {"listPrefix": "IN*"},
        ]
        for change in bad:
            with self.assertRaises(self.agent.Invalid, msg=str(change)):
                self.agent.source_settings(self.source(**change))

    def test_ports_allowed(self):
        for port in (143, 993, 1143, 65535):
            self.agent.source_settings(self.source(port=port))

    def test_user_and_ids(self):
        self.assertEqual(self.agent.mailbox_user("hana@example.org"), "hana@example.org")
        for bad in ("Hana@example.org", "hana", "hana@example", "-x@example.org ", "a b@example.org", None):
            with self.assertRaises(self.agent.Invalid):
                self.agent.mailbox_user(bad)
        self.agent.job_id(JOB)
        for bad in ("../../etc", "AAAAAAAA-2222-4333-8444-555555555555", "x", None):
            with self.assertRaises(self.agent.Invalid):
                self.agent.job_id(bad)

    def test_folder_rules(self):
        self.assertEqual(self.agent.exclusions(["\\All", "[Gmail]/Important", "Spam*"]), ["\\All", "[Gmail]/Important", "Spam*"])
        for bad in (["-x"], [" leading"], ["a\tb"], ["x"] * 51, "Spam"):
            with self.assertRaises(self.agent.Invalid):
                self.agent.exclusions(bad)
        self.assertEqual(self.agent.mappings([{"from": "Sent Items", "to": "Sent"}]), [{"from": "Sent Items", "to": "Sent"}])
        for bad in ([{"from": "Sent", "to": "Sent"}], [{"from": "A", "to": "B*"}], [{"from": "A*", "to": "B"}], [{"from": "A"}], ["x"]):
            with self.assertRaises(self.agent.Invalid):
                self.agent.mappings(bad)

    def test_restore_path_must_exist_under_the_restore_root(self):
        with self.assertRaises(self.agent.Invalid):
            self.agent.restore_path(JOB)
        os.makedirs(os.path.join(self.tmp, "restore", JOB, "Maildir"))
        self.assertTrue(self.agent.restore_path(JOB).endswith("/%s/Maildir" % JOB))
        with self.assertRaises(self.agent.Invalid):
            self.agent.restore_path("../" + JOB)


class CommandTests(Base):
    def test_config_quotes_and_never_expands(self):
        text = self.agent.render_config(self.agent.source_settings(self.source()))
        self.assertIn('imapc_password = "p\\"a\\\\ss%%{user}word"', text)
        self.assertIn("imapc_ssl = imaps", text)
        self.assertIn("!include /etc/dovecot/dovecot.conf", text)

    def test_config_starts_with_the_config_version(self):
        # Dovecot 2.4 refuses a file whose first setting is not
        # dovecot_config_version, even when it comes from an !include.
        text = self.agent.render_config(self.agent.source_settings(self.source()))
        settings = [line for line in text.splitlines() if line.strip() and not line.startswith("#")]
        self.assertRegex(settings[0], r"^dovecot_config_version = \d+\.\d+\.\d+$")
        self.assertEqual(settings[1], "!include /etc/dovecot/dovecot.conf")

    def test_config_version_follows_the_main_configuration(self):
        with tempfile.NamedTemporaryFile("w", suffix=".conf", delete=False) as f:
            f.write("# main\ndovecot_config_version = 2.4.9\ndovecot_storage_version = 2.4.1\n")
        old = self.agent.DOVECOT_CONF
        try:
            self.agent.DOVECOT_CONF = f.name
            self.assertEqual(self.agent.config_version(), "2.4.9")
        finally:
            self.agent.DOVECOT_CONF = old
            os.unlink(f.name)

    def test_sync_is_one_way_from_the_old_server(self):
        argv = self.agent.sync_argv("/run/x.conf", "hana@example.org", ["\\All", "Spam"])
        self.assertEqual(argv[1:], ["-c", "/run/x.conf", "sync", "-1", "-R", "-l", "60", "-u", "hana@example.org",
                                    "-x", "\\All", "-x", "Spam", "imapc:"])
        self.assertNotIn("backup", argv)

    def test_password_never_on_a_command_line(self):
        conf = self.agent.SourceConfig(self.agent.source_settings(self.source(password="very-secret-pw")))
        with conf as path:
            self.assertEqual(stat.S_IMODE(os.stat(path).st_mode), 0o600)
            argv = self.agent.sync_argv(path, "hana@example.org", [])
            self.assertNotIn("very-secret-pw", " ".join(argv))
        self.assertFalse(os.path.exists(path), "the configuration file holding the password was left behind")

    def test_parse_status_and_excluded(self):
        rows = self.agent.parse_status("mailbox\tmessages\nINBOX\t3\nSent Items\t7\n\n")
        self.assertEqual(rows, [("INBOX", 3), ("Sent Items", 7)])
        self.assertTrue(self.agent.excluded("[Gmail]/All Mail", ["[Gmail]/All*"]))
        self.assertFalse(self.agent.excluded("INBOX", ["\\All"]))

    def test_friendly_errors(self):
        self.assertIn("app password", self.agent.friendly_error("Authentication failed: [AUTHENTICATIONFAILED]"))
        self.assertIn("could not be reached", self.agent.friendly_error("connect(1.2.3.4:993) failed: Connection refused"))


class HttpTests(Base):
    def setUp(self):
        super().setUp()
        self.agent.Handler.expected_digest = self.agent.token_digest(TOKEN)
        self.server = ThreadingHTTPServer(("127.0.0.1", 0), self.agent.Handler)
        self.url = "http://127.0.0.1:%d" % self.server.server_address[1]
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    def tearDown(self):
        for job in list(self.agent.JOBS.values()):
            self.agent.cancel_job(job)
        self.server.shutdown()
        self.server.server_close()

    def call(self, method, path, body=None, token=TOKEN):
        data = json.dumps(body).encode() if body is not None else None
        req = urllib.request.Request(self.url + path, data=data, method=method)
        if token is not None:
            req.add_header("Authorization", "Bearer " + token)
        if data:
            req.add_header("Content-Type", "application/json")
        try:
            with urllib.request.urlopen(req, timeout=10) as res:
                return res.status, json.loads(res.read() or b"{}")
        except urllib.error.HTTPError as err:
            return err.code, json.loads(err.read() or b"{}")

    def wait_done(self, ident):
        for _ in range(200):
            status, body = self.call("GET", "/jobs/" + ident)
            if body.get("state") != "running":
                return body
            time.sleep(0.05)
        self.fail("job did not finish")

    def test_health_needs_no_token_everything_else_does(self):
        self.assertEqual(self.call("GET", "/health", token=None)[0], 200)
        for token in (None, "wrong", TOKEN + "x", TOKEN[:-1]):
            self.assertEqual(self.call("POST", "/test", {}, token=token)[0], 401)
        self.assertEqual(self.call("GET", "/nothing")[0], 404)

    def test_test_lists_folders_or_explains(self):
        status, body = self.call("POST", "/test", {"user": "hana@example.org", "source": self.source()})
        self.assertEqual(status, 200)
        self.assertTrue(body["ok"])
        self.assertEqual(body["folders"][0], {"name": "INBOX", "messages": 40})
        open(os.path.join(self.tmp, "fail-login"), "w").close()
        status, body = self.call("POST", "/test", {"user": "hana@example.org", "source": self.source()})
        self.assertFalse(body["ok"])
        self.assertIn("app password", body["message"])
        self.assertNotIn("p\"a", json.dumps(body))

    def test_invalid_requests_name_the_field(self):
        status, body = self.call("POST", "/sync", {"id": JOB, "user": "hana@example.org", "source": self.source(host="postgres")})
        self.assertEqual(status, 400)
        self.assertIn("source.host", body["error"]["fields"])
        self.assertEqual(self.calls(), "")

    def test_sync_runs_maps_and_reports_progress(self):
        body = {"id": JOB, "user": "hana@example.org", "source": self.source(), "exclude": ["\\All", "[Gmail]/All Mail"],
                "map": [{"from": "[Gmail]/Sent Mail", "to": "Sent"}]}
        status, job = self.call("POST", "/sync", body)
        self.assertEqual(status, 202)
        # The same id again does not start a second copy.
        self.assertIn(self.call("POST", "/sync", body)[0], (200,))
        done = self.wait_done(JOB)
        self.assertEqual(done["state"], "finished", done)
        self.assertEqual(done["sourceMessages"], 50)
        self.assertEqual(done["copiedMessages"], 50)
        calls = self.calls()
        self.assertIn("sync -1 -R -l 60 -u hana@example.org -x \\All -x [Gmail]/All Mail imapc:", calls)
        self.assertIn("move -u hana@example.org Sent mailbox [Gmail]/Sent Mail all", calls)
        self.assertIn("mailbox unsubscribe -u hana@example.org [Gmail]/Sent Mail", calls)
        self.assertNotIn("delete", calls)
        self.assertNotIn("backup", calls)
        with open(os.path.join(self.tmp, "last.conf")) as f:
            self.assertIn("imapc_host", f.read())
        self.assertEqual(os.listdir(os.path.join(self.tmp, "run")), [], "the password file was left behind")

    def test_sync_reruns_on_status_2_then_reports_partial(self):
        with open(os.path.join(self.tmp, "sync-status"), "w") as f:
            f.write("2")
        self.call("POST", "/sync", {"id": JOB, "user": "hana@example.org", "source": self.source()})
        done = self.wait_done(JOB)
        self.assertEqual(done["state"], "finished")
        self.assertTrue(done["partial"])
        self.assertEqual(self.calls().count(" sync "), 3)

    def test_failed_sync(self):
        with open(os.path.join(self.tmp, "sync-status"), "w") as f:
            f.write("75")
        self.call("POST", "/sync", {"id": JOB, "user": "hana@example.org", "source": self.source()})
        self.assertEqual(self.wait_done(JOB)["state"], "failed")

    def test_cancel_and_one_copy_per_mailbox(self):
        open(os.path.join(self.tmp, "slow"), "w").close()
        self.call("POST", "/sync", {"id": JOB, "user": "hana@example.org", "source": self.source()})
        time.sleep(0.3)
        other = "22222222-2222-4333-8444-555555555555"
        status, body = self.call("POST", "/sync", {"id": other, "user": "hana@example.org", "source": self.source()})
        self.assertEqual(status, 429)
        status, body = self.call("DELETE", "/jobs/" + JOB)
        self.assertEqual(status, 200)
        self.assertEqual(self.wait_done(JOB)["state"], "cancelled")

    def test_import(self):
        os.makedirs(os.path.join(self.tmp, "restore", JOB, "Maildir"))
        status, _ = self.call("POST", "/import", {"id": JOB, "user": "hana@example.org", "path": JOB, "folder": "Restored 2026-12-10"})
        self.assertEqual(status, 202)
        done = self.wait_done(JOB)
        self.assertEqual(done["state"], "finished")
        self.assertIn("import -u hana@example.org -s maildir:%s/restore/%s/Maildir Restored 2026-12-10 all" % (self.tmp, JOB), self.calls())
        status, body = self.call("POST", "/import", {"id": JOB, "user": "hana@example.org", "path": "../etc", "folder": "x"})
        self.assertEqual(status, 400)


if __name__ == "__main__":
    unittest.main()
