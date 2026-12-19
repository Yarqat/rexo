"""Tests for group-policy.py.

Run: PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s deployment/postfix/tests
"""

import importlib.util
import sys
import unittest
from pathlib import Path

sys.dont_write_bytecode = True
HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location("group_policy", HERE.parent / "group-policy.py")
policy = importlib.util.module_from_spec(spec)
spec.loader.exec_module(policy)


class FakeDb:
    """Records what was looked up; a moderated group whose only moderator is ivan."""

    def __init__(self):
        self.calls = []

    def lookup(self, recipient, sender, login=""):
        self.calls.append((recipient, sender, login))
        if recipient != "team@example.org":
            return None
        return ("anyone", True, True, login == "ivan@example.org")


class GroupPolicyTest(unittest.TestCase):
    def setUp(self):
        self.saved = policy.DB
        self.db = FakeDb()
        policy.DB = self.db

    def tearDown(self):
        policy.DB = self.saved

    def ask(self, **attrs):
        request = {"request": "smtpd_access_policy", "sender": "", "sasl_username": ""}
        request.update(attrs)
        return policy.answer(request)

    def test_base_address_ignores_extension_case_and_trailing_dot(self):
        self.assertEqual(policy.base_address("Team+Urgent@Example.org."), "team@example.org")
        self.assertEqual(policy.base_address("team@example.org"), "team@example.org")

    def test_trailing_dot_does_not_skip_the_group(self):
        self.assertEqual(self.ask(recipient="team@example.org.", sender="x@example.net"), policy.HOLD)

    def test_moderator_is_the_signed_in_mailbox_not_the_sender(self):
        # Someone else allowed to send as a moderator's address is still held.
        self.assertEqual(self.ask(recipient="team@example.org", sender="ivan@example.org"), policy.HOLD)
        self.assertEqual(
            self.ask(recipient="team@example.org", sender="support@example.org", sasl_username="hana@example.org"),
            policy.HOLD,
        )
        self.assertEqual(
            self.ask(recipient="team@example.org", sender="support@example.org", sasl_username="Ivan@Example.org"),
            "DUNNO",
        )
        self.assertEqual(self.db.calls[-1], ("team@example.org", "support@example.org", "ivan@example.org"))

    def test_other_recipients_pass(self):
        self.assertEqual(self.ask(recipient="hana@example.org", sender="x@example.net"), "DUNNO")


if __name__ == "__main__":
    unittest.main()
