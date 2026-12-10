"""Tests for delivery-agent.py.

Run: PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s deployment/postfix/tests
"""

import importlib.util
import json
import os
import tempfile
import threading
import time
import sys
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

sys.dont_write_bytecode = True
HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location("delivery_agent", HERE.parent / "delivery-agent.py")
agent = importlib.util.module_from_spec(spec)
spec.loader.exec_module(agent)

# 11 December 2026, 12:00 UTC: the "now" every parse in these tests uses.
NOW = 1796990400.0
os.environ["TZ"] = "UTC"
time.tzset()


def parser():
    return agent.Parser(now=lambda: NOW)


def feed_all(p, text):
    events = []
    for line in text.strip().splitlines():
        events.extend(p.feed(line.strip()))
    return events


SUBMISSION = """
Dec 11 09:14:01 mail postfix/submission/smtpd[812]: 4F2A1B2C3D: client=webmail.rexo_internal[172.18.0.7], sasl_method=PLAIN, sasl_username=hana@example.org
Dec 11 09:14:01 mail postfix/cleanup[815]: 4F2A1B2C3D: message-id=<k2Jd8s0@example.org>
Dec 11 09:14:02 mail postfix/qmgr[402]: 4F2A1B2C3D: from=<Hana@example.org>, size=4211, nrcpt=3 (queue active)
"""


class ParserTests(unittest.TestCase):
    def test_sent_carries_message_id_sender_and_login(self):
        p = parser()
        events = feed_all(
            p,
            SUBMISSION
            + "Dec 11 09:14:04 mail postfix/smtp[820]: 4F2A1B2C3D: to=<buyer@example.net>, relay=mx.example.net[203.0.113.25]:25, delay=2.4, delays=0.1/0.01/1.1/1.2, dsn=2.0.0, status=sent (250 2.0.0 OK 1797155644 queued as 7781)",
        )
        self.assertEqual(len(events), 1)
        e = events[0]
        self.assertEqual(e["queueId"], "4F2A1B2C3D")
        self.assertEqual(e["messageId"], "k2Jd8s0@example.org")
        self.assertEqual(e["sender"], "hana@example.org")
        self.assertEqual(e["login"], "hana@example.org")
        self.assertEqual(e["recipient"], "buyer@example.net")
        self.assertEqual(e["status"], "sent")
        self.assertEqual(e["dsn"], "2.0.0")
        self.assertEqual(e["relay"], "mx.example.net[203.0.113.25]:25")
        self.assertEqual(e["detail"], "250 2.0.0 OK 1797155644 queued as 7781")
        self.assertEqual(e["delay"], 2.4)
        self.assertEqual(e["at"], "2026-12-11T09:14:04Z")
        self.assertEqual(len(e["key"]), 64)

    def test_multiple_recipients_with_different_results(self):
        p = parser()
        events = feed_all(
            p,
            SUBMISSION
            + """
Dec 11 09:14:04 mail postfix/smtp[820]: 4F2A1B2C3D: to=<a@example.net>, relay=mx.example.net[203.0.113.25]:25, delay=2.4, delays=0.1/0/1.1/1.2, dsn=2.0.0, status=sent (250 Ok)
Dec 11 09:14:05 mail postfix/smtp[821]: 4F2A1B2C3D: to=<b@example.com>, relay=mx.example.com[203.0.113.26]:25, delay=3, delays=0.1/0/1/1.9, dsn=5.1.1, status=bounced (host mx.example.com[203.0.113.26] said: 550 5.1.1 <b@example.com>: Recipient address rejected: User unknown (in reply to RCPT TO command))
Dec 11 09:14:35 mail postfix/smtp[822]: 4F2A1B2C3D: to=<c@example.com>, relay=none, delay=33, delays=0.1/0/33/0, dsn=4.4.1, status=deferred (connect to mx.example.com[203.0.113.26]:25: Connection timed out)
Dec 11 09:14:05 mail postfix/lmtp[823]: 4F2A1B2C3D: to=<omar@example.org>, orig_to=<sales@example.org>, relay=dovecot-core[172.20.0.3]:24, delay=0.2, delays=0.1/0/0/0.1, dsn=2.0.0, status=sent (250 2.0.0 <omar@example.org> Ty7gLmlOWWbvAgAA Saved)
""",
        )
        self.assertEqual([(e["recipient"], e["status"]) for e in events], [
            ("a@example.net", "sent"),
            ("b@example.com", "bounced"),
            ("c@example.com", "deferred"),
            ("omar@example.org", "sent"),
        ])
        bounced = events[1]
        # Nested parentheses in the server's answer stay whole.
        self.assertEqual(
            bounced["detail"],
            "host mx.example.com[203.0.113.26] said: 550 5.1.1 <b@example.com>: Recipient address rejected: User unknown (in reply to RCPT TO command)",
        )
        self.assertEqual(events[2]["relay"], "none")
        self.assertEqual(events[3]["origRecipient"], "sales@example.org")
        self.assertTrue(all(e["messageId"] == "k2Jd8s0@example.org" for e in events))
        self.assertEqual(len({e["key"] for e in events}), 4)

    def test_expired_without_recipient(self):
        p = parser()
        events = feed_all(
            p,
            SUBMISSION + "Dec 11 11:00:00 mail postfix/qmgr[402]: 4F2A1B2C3D: from=<hana@example.org>, status=expired, returned to sender",
        )
        self.assertEqual(len(events), 1)
        self.assertEqual(events[0]["status"], "expired")
        self.assertIsNone(events[0]["recipient"])
        self.assertEqual(events[0]["sender"], "hana@example.org")
        self.assertEqual(events[0]["detail"], "returned to sender")
        self.assertEqual(events[0]["messageId"], "k2Jd8s0@example.org")

    def test_qmgr_deferral_with_unusual_text(self):
        p = parser()
        line = "Dec  1 07:02:09 mail postfix/error[900]: 0A1B2C3D4E: to=<x@example.net>, relay=none, delay=86400, delays=86400/0.01/0/0, dsn=4.7.0, status=deferred (delivery temporarily suspended: host mx.example.net[203.0.113.9] refused to talk to me: 421-4.7.0 [203.0.113.25 15] Our system has detected an unusual rate of; unsolicited mail, status=sent, (ok))"
        events = p.feed(line)
        self.assertEqual(len(events), 1)
        e = events[0]
        # The words "status=sent" inside the server's text do not fool the parser.
        self.assertEqual(e["status"], "deferred")
        self.assertTrue(e["detail"].startswith("delivery temporarily suspended: host mx.example.net"))
        self.assertTrue(e["detail"].endswith("status=sent, (ok)"))
        self.assertIsNone(e["messageId"])
        self.assertIsNone(e["sender"])
        self.assertEqual(e["at"], "2026-12-01T07:02:09Z")

    def test_status_without_detail_or_dsn(self):
        p = parser()
        events = p.feed("Dec 11 09:00:00 mail postfix/discard[77]: ABCDEF1234: to=<d@example.net>, relay=none, delay=0.1, delays=0.1/0/0/0, dsn=2.0.0, status=sent (discarded)")
        self.assertEqual(events[0]["status"], "sent")
        events = p.feed("Dec 11 09:00:00 mail postfix/smtp[77]: ABCDEF1235: to=<d@example.net>, relay=none, status=bounced")
        self.assertEqual(events[0]["detail"], "")
        self.assertIsNone(events[0]["dsn"])

    def test_non_ascii_detail_and_long_detail(self):
        p = parser()
        text = "x" * 3000
        events = p.feed("Dec 11 09:00:00 mail postfix/smtp[77]: ABCDEF1236: to=<d@example.net>, relay=mx[203.0.113.1]:25, dsn=5.0.0, status=bounced (host said: 550 Boîte pleine " + text + ")")
        self.assertEqual(len(events[0]["detail"]), agent.MAX_DETAIL)
        self.assertIn("Boîte", events[0]["detail"])

    def test_ignores_other_lines(self):
        p = parser()
        for line in [
            "Dec 11 09:00:00 mail postfix/smtpd[1]: connect from unknown[203.0.113.50]",
            "Dec 11 09:00:00 mail postfix/smtpd[1]: NOQUEUE: reject: RCPT from unknown[203.0.113.50]: 554 5.7.1 <x@example.com>: Relay access denied; from=<a@example.com> to=<x@example.com> proto=ESMTP helo=<x>",
            "Dec 11 09:00:00 mail postfix/smtpd[1]: warning: hostname 203-0-113-50 does not resolve",
            "Dec 11 09:00:00 mail postfix/verify[3]: ABCDEF1237: to=<x@example.com>, relay=none, status=deliverable (ok)",
            "Dec 11 09:00:00 mail dovecot[3]: ABCDEF1238: to=<x@example.com>, status=sent (ok)",
            "rexo-tls: using the certificate from Caddy",
            "",
            "garbage",
        ]:
            self.assertEqual(p.feed(line), [], line)

    def test_removed_forgets_queue_id(self):
        p = parser()
        feed_all(p, SUBMISSION)
        self.assertIn("4F2A1B2C3D", p.meta)
        p.feed("Dec 11 09:14:05 mail postfix/qmgr[402]: 4F2A1B2C3D: removed")
        self.assertNotIn("4F2A1B2C3D", p.meta)

    def test_memory_survives_through_the_state(self):
        p = parser()
        feed_all(p, SUBMISSION)
        q = agent.Parser(json.loads(json.dumps(p.meta)), now=lambda: NOW + 3600)
        events = q.feed("Dec 11 13:00:00 mail postfix/smtp[9]: 4F2A1B2C3D: to=<c@example.com>, relay=mx[203.0.113.1]:25, dsn=2.0.0, status=sent (250 ok)")
        self.assertEqual(events[0]["messageId"], "k2Jd8s0@example.org")
        self.assertEqual(events[0]["login"], "hana@example.org")
        # Entries older than the queue lifetime are dropped.
        r = agent.Parser(p.meta, now=lambda: NOW + agent.META_MAX_AGE_SECONDS + 10)
        r.prune()
        self.assertEqual(r.meta, {})

    def test_unauthenticated_inbound_has_no_login(self):
        p = parser()
        events = feed_all(
            p,
            """
Dec 11 09:00:00 mail postfix/smtpd[1]: 1234567ABC: client=mx.example.net[203.0.113.60]
Dec 11 09:00:00 mail postfix/cleanup[2]: 1234567ABC: message-id=<outside@example.net>
Dec 11 09:00:00 mail postfix/qmgr[3]: 1234567ABC: from=<someone@example.net>, size=900, nrcpt=1 (queue active)
Dec 11 09:00:01 mail postfix/lmtp[4]: 1234567ABC: to=<hana@example.org>, relay=dovecot-core[172.20.0.3]:24, delay=0.4, dsn=2.0.0, status=sent (250 2.0.0 Saved)
""",
        )
        self.assertIsNone(events[0]["login"])
        self.assertEqual(events[0]["sender"], "someone@example.net")

    def test_null_sender_and_iso_timestamps(self):
        p = parser()
        events = feed_all(
            p,
            """
2026-12-11T09:00:00.123456+00:00 mail postfix/qmgr[3]: 99999ABCDE: from=<>, size=900, nrcpt=1 (queue active)
2026-12-11T09:00:01Z mail postfix/lmtp[4]: 99999ABCDE: to=<hana@example.org>, relay=dovecot-core[172.20.0.3]:24, dsn=2.0.0, status=sent (250 2.0.0 Saved)
""",
        )
        self.assertEqual(events[0]["sender"], "")
        self.assertEqual(events[0]["at"], "2026-12-11T09:00:01Z")

    def test_year_rolls_back_for_december_lines_read_in_january(self):
        january = 1798761600.0  # 2027-01-01T00:00:00Z
        p = agent.Parser(now=lambda: january)
        events = p.feed("Dec 31 23:59:59 mail postfix/smtp[1]: ABCDEF1239: to=<x@example.net>, relay=none, dsn=4.4.1, status=deferred (timeout)")
        self.assertEqual(events[0]["at"], "2026-12-31T23:59:59Z")


class FollowerTests(unittest.TestCase):
    def test_reads_complete_lines_and_follows_rotation(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = os.path.join(tmp, "mail.log")
            with open(path, "wb") as f:
                f.write(b"one\ntwo\npart")
            follower = agent.Follower(path)
            lines = follower.lines()
            self.assertEqual([t for t, _ in lines], ["one", "two"])
            self.assertEqual(lines[-1][1], 8)
            self.assertEqual(follower.position()[1], 8)
            with open(path, "ab") as f:
                f.write(b"ial\n")
            self.assertEqual([t for t, _ in follower.lines()], ["partial"])

            # Rotation: rename, keep writing to the old file briefly, then a new file.
            os.rename(path, path + ".1")
            with open(path + ".1", "ab") as f:
                f.write(b"late\n")
            with open(path, "wb") as f:
                f.write(b"fresh\n")
            self.assertEqual([t for t, _ in follower.lines()], ["late"])
            agent.ROTATION_GRACE_SECONDS = 0.0
            seen = []
            for _ in range(5):
                seen += [t for t, _ in follower.lines()]
            self.assertEqual(seen, ["fresh"])
            follower.close()

    def test_resumes_from_saved_position_and_restarts_on_a_new_file(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = os.path.join(tmp, "mail.log")
            with open(path, "wb") as f:
                f.write(b"a\nb\nc\n")
            inode = os.stat(path).st_ino
            follower = agent.Follower(path, inode=inode, offset=2)
            self.assertEqual([t for t, _ in follower.lines()], ["b", "c"])
            follower.close()
            other = agent.Follower(path, inode=inode + 1, offset=4)
            self.assertEqual([t for t, _ in other.lines()], ["a", "b", "c"])
            other.close()
            at_end = agent.Follower(path, start_at_end=True)
            self.assertEqual(at_end.lines(), [])
            at_end.close()


class SendingTests(unittest.TestCase):
    def test_batches_respect_limits(self):
        events = [{"key": str(i), "detail": "x" * 900} for i in range(250)]
        out = list(agent.batches(events))
        self.assertTrue(all(len(b) <= agent.BATCH_MAX_EVENTS for b in out))
        self.assertTrue(all(len(json.dumps({"events": b})) <= agent.BATCH_MAX_BYTES + 100 for b in out))
        self.assertEqual(sum(len(b) for b in out), 250)

    def test_posts_with_the_token_and_reports_refusals(self):
        received = []

        class Handler(BaseHTTPRequestHandler):
            def do_POST(self):  # noqa: N802
                body = self.rfile.read(int(self.headers["Content-Length"]))
                received.append((self.path, self.headers["Authorization"], json.loads(body)))
                status = 400 if json.loads(body)["events"][0].get("bad") else 200
                self.send_response(status)
                self.send_header("Content-Length", "2")
                self.end_headers()
                self.wfile.write(b"{}")

            def log_message(self, *args):
                pass

        server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            url = "http://127.0.0.1:%d%s" % (server.server_address[1], agent.INGEST_PATH)
            agent.post_batch(url, "secret-token-0123456789", [{"key": "a"}])
            self.assertEqual(received[0][0], "/api/v1/internal/delivery/ingest")
            self.assertEqual(received[0][1], "Bearer secret-token-0123456789")
            self.assertEqual(received[0][2], {"events": [{"key": "a"}]})
            with self.assertRaises(agent.Rejected):
                agent.post_batch(url, "secret-token-0123456789", [{"bad": True}])
        finally:
            server.shutdown()
            server.server_close()

    def test_state_round_trip(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = os.path.join(tmp, "state.json")
            self.assertEqual(agent.load_state(path), {})
            agent.save_state(path, 42, 1000, {"ABC123": {"mid": "x@example.org", "t": 1}})
            self.assertEqual(agent.load_state(path), {"inode": 42, "offset": 1000, "meta": {"ABC123": {"mid": "x@example.org", "t": 1}}})


if __name__ == "__main__":
    unittest.main()
