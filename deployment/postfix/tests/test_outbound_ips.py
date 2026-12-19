"""Tests for outbound-ips.sh (multi-ip), with postconf and ip replaced by stubs.

Run: PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s deployment/postfix/tests
"""

import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

sys.dont_write_bytecode = True
HERE = Path(__file__).resolve().parent
SCRIPT = HERE.parent / "outbound-ips.sh"

POSTCONF = """#!/bin/sh
echo "postconf $*" >>"$STUB_LOG"
if [ "$#" -eq 1 ] && [ "$1" = "-M" ]; then
  cat "$STUB_MASTER" 2>/dev/null
fi
exit 0
"""

IP = """#!/bin/sh
echo "ip $*" >>"$STUB_LOG"
case "$*" in
  "-4 -o addr show")
    for a in $STUB_ADDRS; do echo "7: eth$a    inet $a/29 brd 10.201.60.15 scope global eth5"; done
    exit 0 ;;
  "rule del"*) exit 1 ;;
  "rule add"*|"route replace"*) exit "${STUB_ROUTE_RC:-0}" ;;
esac
exit 0
"""


class OutboundIpsTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        root = Path(self.tmp.name)
        self.bin = root / "bin"
        self.bin.mkdir()
        for name, body in (("postconf", POSTCONF), ("ip", IP)):
            path = self.bin / name
            path.write_text(body)
            path.chmod(0o755)
        self.log = root / "calls.log"
        self.master = root / "master.txt"
        self.ips = root / "rexo-ip"
        self.pgsql = root / "pgsql"
        self.pgsql.mkdir()
        self.status = root / "run" / "status"

    def tearDown(self):
        self.tmp.cleanup()

    def run_script(self, **env):
        full = {
            "PATH": f"{self.bin}:{os.environ['PATH']}",
            "STUB_LOG": str(self.log),
            "STUB_MASTER": str(self.master),
            "REXO_IPS_DIR": str(self.ips),
            "REXO_PGSQL_DIR": str(self.pgsql),
            "REXO_IPS_STATUS": str(self.status),
            "REXO_DB_MAIL_PASSWORD": "mail-secret",
        }
        full.update(env)
        result = subprocess.run(["bash", str(SCRIPT)], env=full, capture_output=True, text=True, timeout=20)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        return result

    def calls(self):
        return self.log.read_text().splitlines() if self.log.exists() else []

    def test_single_address_changes_nothing(self):
        self.run_script(REXO_PRIMARY_IP="203.0.113.25")
        calls = self.calls()
        self.assertIn("postconf -e rexo_ip_transport_maps = default_transport = smtp", calls)
        self.assertFalse(any(c.startswith("postconf -M rexo-ip") for c in calls))
        self.assertFalse(any(c.startswith("ip rule add") for c in calls))
        self.assertFalse((self.ips / "transports").exists())
        self.assertFalse((self.pgsql / "sender-ip.cf").exists())
        self.assertEqual(self.status.read_text(), "0|203.0.113.25|ok|main address\n")

    def test_two_addresses(self):
        self.run_script(
            REXO_PRIMARY_IP="203.0.113.25",
            REXO_OUTBOUND_IPS="1,198.51.100.7,mail2.example.org,10.201.60.10,10.201.60.9",
            REXO_DEFAULT_SLOT="0",
            STUB_ADDRS="10.201.60.10",
        )
        calls = self.calls()
        self.assertIn("ip rule add from 10.201.60.10 lookup 1001 pref 1001", calls)
        self.assertIn("ip route replace default via 10.201.60.9 table 1001", calls)
        self.assertIn("postconf -M rexo-ip-1/unix=rexo-ip-1 unix - - n - - smtp", calls)
        self.assertIn(
            "postconf -P rexo-ip-1/unix/syslog_name=postfix/ip-1 rexo-ip-1/unix/smtp_bind_address=10.201.60.10 rexo-ip-1/unix/smtp_helo_name=mail2.example.org",
            calls,
        )
        transports = (self.ips / "transports").read_text().splitlines()
        self.assertEqual(transports[1:], ["203.0.113.25 smtp:", "198.51.100.7 rexo-ip-1:"])
        cf = (self.pgsql / "sender-ip.cf").read_text()
        self.assertIn("query = SELECT ip FROM mail_sender_ip('%u', '%d') AS t(ip) WHERE ip IS NOT NULL", cf)
        self.assertIn("user = rexo_mail", cf)
        self.assertIn(
            f"postconf -e rexo_ip_transport_maps = pipemap:{{pgsql:{self.pgsql}/sender-ip.cf, texthash:{self.ips}/transports}}",
            calls,
        )
        self.assertIn("postconf -e default_transport = smtp", calls)
        self.assertEqual(self.status.read_text().splitlines(), ["0|203.0.113.25|ok|main address", "1|198.51.100.7|ok|sends as mail2.example.org"])

    def test_default_on_another_address(self):
        self.run_script(
            REXO_PRIMARY_IP="203.0.113.25",
            REXO_OUTBOUND_IPS="3,198.51.100.9,out.example.org,10.201.60.26,10.201.60.25",
            REXO_DEFAULT_SLOT="3",
            STUB_ADDRS="10.201.60.26",
        )
        self.assertIn("postconf -e default_transport = rexo-ip-3:", self.calls())

    def test_malformed_entries_are_refused(self):
        bad = [
            "1,198.51.100.7,mail2.example.org;rm,10.201.60.10,10.201.60.9",
            "2,198.51.100.8,MAIL.example.org,10.201.60.18,10.201.60.17",
            "31,198.51.100.9,ok.example.org,10.201.60.250,10.201.60.249",
            "4,198.51.100.300,ok.example.org,10.201.60.34,10.201.60.33",
            "5,198.51.100.10,localhost,10.201.60.42,10.201.60.41",
            "6,198.51.100.11,ok.example.org,10.201.60.50,10.201.60.49,extra",
        ]
        self.run_script(REXO_PRIMARY_IP="203.0.113.25", REXO_OUTBOUND_IPS=" ".join(bad), STUB_ADDRS="10.201.60.10 10.201.60.18")
        calls = self.calls()
        self.assertFalse(any(c.startswith("postconf -M rexo-ip") for c in calls))
        self.assertFalse(any(c.startswith("ip rule add") for c in calls))
        lines = self.status.read_text().splitlines()
        self.assertEqual(len([line for line in lines if "|failed|" in line]), len(bad))

    def test_route_failure_leaves_the_address_out(self):
        self.run_script(
            REXO_PRIMARY_IP="203.0.113.25",
            REXO_OUTBOUND_IPS="1,198.51.100.7,mail2.example.org,10.201.60.10,10.201.60.9",
            REXO_DEFAULT_SLOT="1",
            STUB_ADDRS="10.201.60.10",
            STUB_ROUTE_RC="2",
        )
        calls = self.calls()
        self.assertFalse(any(c.startswith("postconf -M rexo-ip") for c in calls))
        self.assertNotIn("198.51.100.7", (self.ips / "transports").read_text())
        # The default could not be set up, so the main address stays the default.
        self.assertIn("postconf -e default_transport = smtp", calls)
        self.assertIn("1|198.51.100.7|failed|", self.status.read_text())

    def test_missing_network_leaves_the_address_out(self):
        self.run_script(
            REXO_PRIMARY_IP="203.0.113.25",
            REXO_OUTBOUND_IPS="1,198.51.100.7,mail2.example.org,10.201.60.10,10.201.60.9",
            STUB_ADDRS="",
        )
        self.assertIn("not attached", self.status.read_text())
        self.assertFalse(any(c.startswith("ip rule add") for c in self.calls()))

    def test_services_from_an_earlier_start_are_removed(self):
        self.master.write_text("rexo-ip-7 unix - - n - - smtp\nsmtp unix - - n - - smtp\n")
        self.run_script(REXO_PRIMARY_IP="203.0.113.25")
        calls = self.calls()
        self.assertIn("postconf -MX rexo-ip-7/unix", calls)
        self.assertNotIn("postconf -MX smtp/unix", calls)


if __name__ == "__main__":
    unittest.main()
