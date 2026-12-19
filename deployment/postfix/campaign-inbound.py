#!/usr/bin/env python3
"""Rexo.email campaigns: hands one delivery report or complaint to the API.

Postfix runs this from the rexo-campaign-inbound pipe (master.cf) for mail to
bounces+<token>@ and fbl@ on a sending subdomain, with the recipient as the
only argument and the message on standard input. Exit codes follow
sysexits.h, which Postfix understands: 0 delivered, 75 try again later.
"""

import base64
import json
import sys
import urllib.error
import urllib.request

API_URL = "http://api:4000/api/v1/internal/campaigns/inbound"
TOKEN_FILE = "/etc/postfix/rexo-campaign-inbound.token"
# The parts that matter (the report itself and the quoted headers) come
# first; the API's request limit leaves room for about this much.
MAX_BYTES = 60_000
EX_OK = 0
EX_TEMPFAIL = 75


def log(message: str) -> None:
    sys.stderr.write(f"rexo-campaign-inbound: {message}\n")


def main() -> int:
    if len(sys.argv) != 2:
        log("expected exactly one argument, the recipient")
        return EX_TEMPFAIL
    recipient = sys.argv[1]
    data = sys.stdin.buffer.read(MAX_BYTES)
    # Read and drop the rest so Postfix sees the whole message consumed.
    while sys.stdin.buffer.read(65536):
        pass
    try:
        with open(TOKEN_FILE, encoding="utf-8") as handle:
            token = handle.read().strip()
    except OSError as error:
        log(f"cannot read the token file: {error.strerror}")
        return EX_TEMPFAIL

    body = json.dumps({"recipient": recipient, "message": base64.b64encode(data).decode("ascii")}).encode("utf-8")
    request = urllib.request.Request(
        API_URL,
        data=body,
        method="POST",
        headers={"Content-Type": "application/json", "Authorization": f"Bearer {token}"},
    )
    try:
        with urllib.request.urlopen(request, timeout=30) as response:
            response.read()
            return EX_OK
    except urllib.error.HTTPError as error:
        if error.code == 400:
            # The API could not use this message; keeping it would not help.
            log(f"the API refused a report for {recipient} (400); dropped")
            return EX_OK
        log(f"the API answered {error.code}; Postfix will try again later")
        return EX_TEMPFAIL
    except (urllib.error.URLError, OSError) as error:
        log(f"the API could not be reached ({error}); Postfix will try again later")
        return EX_TEMPFAIL


if __name__ == "__main__":
    sys.exit(main())
