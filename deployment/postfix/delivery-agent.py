#!/usr/bin/env python3
"""Rexo.email delivery agent: Postfix's log to the container log and to the API.

Postfix writes its log to a file on the `rexo_postfix_log` volume
(`maillog_file` in main.cf). This process does two things with that file:

1. Copies every line to standard output as soon as it is written, so
   `docker logs` and `rexo logs postfix` show exactly what they always did.
2. Reads the delivery results out of it (sent, deferred, bounced, expired,
   per recipient, with the queue id, message id, sender, relay, DSN code and
   the receiving server's words) and sends them in batches to the API at
   POST /api/v1/internal/delivery/ingest on the private network.

The two run as separate readers of the file. The copy to standard output
never waits for the API. The API reader keeps its place in a small state
file on the same volume and only moves it forward after the API has
accepted a batch, so a restart of either container loses nothing and sends
nothing twice that the API would count twice (the API ignores repeats).

The API is called with `Authorization: Bearer $REXO_QUEUE_AGENT_TOKEN`, the
secret the API and this container already share for the queue agent. The
webmail token (REXO_INTERNAL_TOKEN) is deliberately not given to Postfix: it
would let anyone who took over this container act as any mailbox.

Only the Python standard library is used.
"""

import calendar
import glob
import hashlib
import json
import os
import re
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request
from datetime import datetime, timezone

LOG_FILE = os.environ.get("REXO_MAILLOG_FILE", "/var/log/rexo-postfix/mail.log")
STATE_FILE = os.environ.get("REXO_DELIVERY_STATE_FILE", "/var/log/rexo-postfix/delivery-agent.json")
API_URL = os.environ.get("REXO_API_INTERNAL_URL", "http://api:4000").rstrip("/")
INGEST_PATH = "/api/v1/internal/delivery/ingest"
POSTFIX = os.environ.get("REXO_POSTFIX_BIN", "/usr/sbin/postfix")

# Rotate once the file is this big and everything in it has been sent to
# the API; rotate anyway at four times the size so a long API outage cannot
# fill the disk. Two rotated (compressed) files are kept for people to read.
ROTATE_BYTES = int(os.environ.get("REXO_MAILLOG_ROTATE_MB", "50")) * 1024 * 1024
FORCE_ROTATE_BYTES = ROTATE_BYTES * 4
KEEP_ROTATED = 2

BATCH_MAX_EVENTS = 100
# The API accepts request bodies up to 100 kB.
BATCH_MAX_BYTES = 80 * 1024
BATCH_WAIT_SECONDS = 2.0
POLL_SECONDS = 0.25
# After the file is renamed, Postfix may still write to the old one until
# its reload has finished; keep reading the old one this long.
ROTATION_GRACE_SECONDS = 5.0
MAX_DETAIL = 1000
# Queue ids stay in memory (and in the state file) while their message may
# still be in the queue: Postfix gives up after five days by default.
META_MAX_AGE_SECONDS = 6 * 24 * 3600
META_MAX_ENTRIES = 20000
MIN_TOKEN_LENGTH = 16
MAX_WAITING_EVENTS = 5000

STATUSES = {"sent", "deferred", "bounced", "expired"}

# "Dec 11 09:14:03 mail postfix/smtp[812]: 4F2A1B2C3D: to=<...>, ..."
# Postfix's own log file uses this syslog-style stamp with no year and no
# fractions; the fractions and an ISO 8601 stamp are accepted as well so
# the parser keeps working if the format is changed later.
SYSLOG_LINE = re.compile(
    r"^(?P<mon>[A-Z][a-z]{2}) +(?P<day>\d{1,2}) (?P<hms>\d\d:\d\d:\d\d)(?:\.\d+)? "
    r"(?P<host>\S+) (?P<prog>[A-Za-z0-9_./-]+)\[(?P<pid>\d+)\]: (?P<msg>.*)$"
)
ISO_LINE = re.compile(
    r"^(?P<iso>\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:?\d\d)?) "
    r"(?P<host>\S+) (?P<prog>[A-Za-z0-9_./-]+)\[(?P<pid>\d+)\]: (?P<msg>.*)$"
)
QUEUED = re.compile(r"^(?P<qid>[0-9A-F]{6,20}): (?P<rest>.*)$")
MONTHS = {m: i for i, m in enumerate(["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"], 1)}
ADDRESS = r"<(?P<{name}>[^>]*)>"
TO_FIELD = re.compile(r"^to=" + ADDRESS.format(name="to"))
ORIG_TO_FIELD = re.compile(r"(?:^|, )orig_to=" + ADDRESS.format(name="orig"))
FROM_FIELD = re.compile(r"^from=" + ADDRESS.format(name="sender"))
STATUS_FIELD = re.compile(r", status=(?P<status>[a-z]+)(?: \((?P<detail>.*)\)|, (?P<note>[^()]*))?\s*$")
RELAY_FIELD = re.compile(r"(?:^|, )relay=(?P<relay>[^,\s]+)")
DSN_FIELD = re.compile(r"(?:^|, )dsn=(?P<dsn>\d\.\d{1,3}\.\d{1,3})")
DELAY_FIELD = re.compile(r"(?:^|, )delay=(?P<delay>\d+(?:\.\d+)?)")
SASL_FIELD = re.compile(r"(?:^|, )sasl_username=(?P<login>[^,\s]+)")
MESSAGE_ID_FIELD = re.compile(r"^message-id=<?(?P<mid>[^<>\s]*)>?")


def log(message):
    sys.stderr.write("delivery-agent: %s\n" % message)
    sys.stderr.flush()


# --------------------------------------------------------------------------
# Parsing
# --------------------------------------------------------------------------


def parse_time(match, now=None):
    """The line's time as an ISO 8601 UTC string."""
    if match.groupdict().get("iso"):
        text = match.group("iso").replace("Z", "+00:00")
        if re.search(r"[+-]\d\d\d\d$", text):
            text = text[:-2] + ":" + text[-2:]
        try:
            parsed = datetime.fromisoformat(text)
        except ValueError:
            return None
        if parsed.tzinfo is None:
            parsed = parsed.replace(tzinfo=timezone.utc)
        return parsed.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")

    now = time.time() if now is None else now
    month = MONTHS.get(match.group("mon"))
    if not month:
        return None
    hour, minute, second = (int(x) for x in match.group("hms").split(":"))
    year = time.localtime(now).tm_year
    # Postfix writes local time without a year (the container runs on UTC).
    # A stamp that would be in the future belongs to last year: a line
    # from 31 December read on 1 January.
    for candidate in (year, year - 1):
        try:
            stamp = time.mktime((candidate, month, int(match.group("day")), hour, minute, second, 0, 0, -1))
        except (OverflowError, ValueError):
            return None
        if stamp <= now + 86400:
            break
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(stamp))


class Parser:
    """Turns Postfix log lines into delivery events.

    Postfix spreads one message over several lines that share its queue id:
    smtpd (who signed in), cleanup (the Message-ID header), qmgr (the
    envelope sender), then one delivery line per recipient and attempt. The
    first three are remembered per queue id so each delivery event can carry
    them. A deferred message can wait days between attempts, so the memory
    is kept in the state file across restarts.
    """

    def __init__(self, meta=None, now=time.time):
        self.meta = dict(meta or {})
        self.now = now

    def remember(self, qid, **fields):
        entry = self.meta.get(qid) or {}
        for key, value in fields.items():
            if value is not None:
                entry[key] = value
        entry["t"] = self.now()
        self.meta[qid] = entry

    def prune(self):
        cutoff = self.now() - META_MAX_AGE_SECONDS
        for qid in [q for q, e in self.meta.items() if e.get("t", 0) < cutoff]:
            del self.meta[qid]
        if len(self.meta) > META_MAX_ENTRIES:
            oldest = sorted(self.meta.items(), key=lambda item: item[1].get("t", 0))
            for qid, _ in oldest[: len(self.meta) - META_MAX_ENTRIES]:
                del self.meta[qid]

    def feed(self, line):
        """Returns a list of events (dicts) for this line, usually empty."""
        line = line.rstrip("\r\n")
        match = SYSLOG_LINE.match(line) or ISO_LINE.match(line)
        if not match or not match.group("prog").startswith("postfix"):
            return []
        queued = QUEUED.match(match.group("msg"))
        if not queued:
            return []
        qid = queued.group("qid")
        rest = queued.group("rest")
        program = match.group("prog").rsplit("/", 1)[-1]

        if rest == "removed":
            # The message has left the queue; nothing more will be logged for it.
            self.meta.pop(qid, None)
            return []

        if program == "smtpd" and rest.startswith("client="):
            login = SASL_FIELD.search(rest)
            self.remember(qid, login=login.group("login").lower() if login else "")
            return []

        if program == "cleanup":
            mid = MESSAGE_ID_FIELD.match(rest)
            if mid:
                self.remember(qid, mid=mid.group("mid")[:250])
            return []

        status = STATUS_FIELD.search(rest)
        sender = FROM_FIELD.match(rest)
        if sender and not status:
            # qmgr: "from=<hana@example.org>, size=1234, nrcpt=2 (queue active)"
            self.remember(qid, sender=sender.group("sender").lower())
            return []

        if not status or status.group("status") not in STATUSES:
            return []
        to = TO_FIELD.match(rest)
        if not to and status.group("status") != "expired":
            return []

        known = self.meta.get(qid) or {}
        orig = ORIG_TO_FIELD.search(rest)
        relay = RELAY_FIELD.search(rest)
        dsn = DSN_FIELD.search(rest)
        delay = DELAY_FIELD.search(rest)
        # "from=<...>, status=expired, returned to sender" has a note, not a reply.
        detail = (status.group("detail") or status.group("note") or "").strip()
        event = {
            # The line itself identifies the event: if it is read twice, the
            # API sees the same key and keeps one copy.
            "key": hashlib.sha256(line.encode("utf-8", "replace")).hexdigest(),
            "queueId": qid,
            "messageId": known.get("mid") or None,
            "sender": sender.group("sender").lower() if sender else known.get("sender"),
            "login": known.get("login") or None,
            "recipient": to.group("to").lower() if to else None,
            "origRecipient": orig.group("orig").lower() if orig else None,
            "status": status.group("status"),
            "dsn": dsn.group("dsn") if dsn else None,
            "detail": detail[:MAX_DETAIL],
            "relay": relay.group("relay")[:255] if relay else None,
            "delay": float(delay.group("delay")) if delay else None,
            "at": parse_time(match, self.now()),
        }
        return [event]


# --------------------------------------------------------------------------
# Following the file
# --------------------------------------------------------------------------


class Follower:
    """Reads a file that grows and is now and then renamed away (rotated).

    Keeps reading the old file after a rename until it has stopped growing
    for ROTATION_GRACE_SECONDS, then moves to the new one, like `tail -F`.
    """

    def __init__(self, path, inode=None, offset=0, start_at_end=False):
        self.path = path
        self.handle = None
        self.inode = None
        self.offset = 0
        self.pending = b""
        self.rotated_at = None
        self._open(inode, offset, start_at_end)

    def _open(self, inode=None, offset=0, start_at_end=False):
        try:
            handle = open(self.path, "rb")
        except FileNotFoundError:
            return
        info = os.fstat(handle.fileno())
        if start_at_end:
            offset = info.st_size
        elif inode is not None and inode != info.st_ino:
            # The file we were reading is gone; start the new one from the top.
            offset = 0
        if offset > info.st_size:
            # Truncated since we last looked.
            offset = 0
        handle.seek(offset)
        self.handle, self.inode, self.offset, self.pending, self.rotated_at = handle, info.st_ino, offset, b"", None

    def position(self):
        """(inode, offset of the next unread line)."""
        return self.inode, self.offset

    def size(self):
        return os.fstat(self.handle.fileno()).st_size if self.handle else 0

    def lines(self):
        """Complete new lines, each as (text, file offset just after it)."""
        if self.handle is None:
            self._open()
            if self.handle is None:
                return []
        chunk = self.handle.read(256 * 1024)
        if not chunk:
            self._check_rotation()
            return []
        # `pending` (a line still being written) starts at `offset`.
        data = self.pending + chunk
        base = self.offset
        out = []
        start = 0
        while True:
            end = data.find(b"\n", start)
            if end < 0:
                break
            out.append((data[start:end].decode("utf-8", "replace"), base + end + 1))
            start = end + 1
        self.pending = data[start:]
        self.offset = base + start
        return out

    def _check_rotation(self):
        try:
            current = os.stat(self.path).st_ino
        except FileNotFoundError:
            current = None
        if current == self.inode:
            self.rotated_at = None
            return
        now = time.monotonic()
        if self.rotated_at is None:
            self.rotated_at = now
            return
        if now - self.rotated_at >= ROTATION_GRACE_SECONDS and current is not None:
            if self.pending:
                # A last line without a newline will never be finished.
                self.pending = b""
            self.handle.close()
            self.handle = None
            self._open()

    def close(self):
        if self.handle:
            self.handle.close()
            self.handle = None


def echo_loop(path):
    """Copies new lines to standard output for `docker logs`. Never blocks on anything else."""
    follower = Follower(path, start_at_end=os.path.exists(path))
    out = sys.stdout.buffer
    while True:
        lines = follower.lines()
        if lines:
            for text, _ in lines:
                out.write(text.encode("utf-8", "replace") + b"\n")
            out.flush()
        else:
            time.sleep(POLL_SECONDS)


# --------------------------------------------------------------------------
# State and sending
# --------------------------------------------------------------------------


def load_state(path):
    try:
        with open(path, "r", encoding="utf-8") as handle:
            state = json.load(handle)
        if isinstance(state, dict):
            return state
    except (OSError, ValueError):
        pass
    return {}


def save_state(path, inode, offset, meta):
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as handle:
        json.dump({"inode": inode, "offset": offset, "meta": meta}, handle)
    os.replace(tmp, path)


class Rejected(Exception):
    """The API refused the batch as malformed; sending it again would not help."""


def post_batch(url, token, events, timeout=15):
    body = json.dumps({"events": events}).encode("utf-8")
    request = urllib.request.Request(
        url,
        data=body,
        method="POST",
        headers={"Content-Type": "application/json", "Authorization": "Bearer " + token, "Accept": "application/json"},
    )
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            response.read()
    except urllib.error.HTTPError as exc:
        exc.close()
        if exc.code in (400, 413, 422):
            raise Rejected("the API refused a batch (HTTP %d)" % exc.code) from exc
        raise


def batches(events):
    """Splits events into lists that respect both batch limits."""
    batch, size = [], 2
    for event in events:
        length = len(json.dumps(event)) + 1
        if batch and (len(batch) >= BATCH_MAX_EVENTS or size + length > BATCH_MAX_BYTES):
            yield batch
            batch, size = [], 2
        batch.append(event)
        size += length
    if batch:
        yield batch


def rotate_if_needed(follower, caught_up):
    size = follower.size()
    if size < ROTATE_BYTES or (not caught_up and size < FORCE_ROTATE_BYTES):
        return
    if not caught_up:
        log("the log file passed %d MB while the API was not taking events; rotating anyway" % (FORCE_ROTATE_BYTES // 1048576))
    try:
        subprocess.run([POSTFIX, "logrotate"], stdin=subprocess.DEVNULL, capture_output=True, timeout=120, check=True)
    except (OSError, subprocess.SubprocessError) as exc:
        log("could not rotate the log file: %s" % exc)
        return
    rotated = sorted(glob.glob(glob.escape(LOG_FILE) + ".*"), key=lambda p: os.path.getmtime(p), reverse=True)
    for old in rotated[KEEP_ROTATED:]:
        try:
            os.remove(old)
        except OSError:
            pass


def forward_loop(token):
    url = API_URL + INGEST_PATH
    state = load_state(STATE_FILE)
    parser = Parser(state.get("meta"))
    follower = Follower(LOG_FILE, inode=state.get("inode"), offset=int(state.get("offset") or 0))
    queue = []  # events read but not yet accepted by the API
    position = follower.position()
    saved = None
    last_send = time.monotonic()
    retry_at = 0.0
    failures = 0
    last_saved = 0.0

    while True:
        # While the API is away, stop reading once enough is waiting: the
        # rest stays in the file and is read when the API is back.
        lines = follower.lines() if len(queue) < MAX_WAITING_EVENTS else []
        for text, offset in lines:
            queue.extend(parser.feed(text))
            position = (follower.inode, offset)

        now = time.monotonic()
        due = queue and (len(queue) >= BATCH_MAX_EVENTS or now - last_send >= BATCH_WAIT_SECONDS)
        if due and now >= retry_at:
            try:
                for batch in list(batches(queue)):
                    try:
                        post_batch(url, token, batch)
                    except Rejected as exc:
                        log("%s; skipping %d events" % (exc, len(batch)))
                    queue = queue[len(batch) :]
                failures = 0
            except (OSError, urllib.error.URLError) as exc:
                failures += 1
                wait = min(60, 2**failures)
                if failures == 1 or wait == 60:
                    log("the API did not take delivery events (%s); trying again in %d s" % (exc, wait))
                retry_at = time.monotonic() + wait
            last_send = time.monotonic()

        if not queue and (position != saved or time.monotonic() - last_saved > 60):
            # Only remember a position once everything before it is with the API.
            parser.prune()
            try:
                save_state(STATE_FILE, position[0], position[1], parser.meta)
                saved = position
                last_saved = time.monotonic()
            except OSError as exc:
                log("could not save the read position: %s" % exc)
            rotate_if_needed(follower, caught_up=True)
        elif queue and not lines:
            rotate_if_needed(follower, caught_up=False)

        if not lines:
            time.sleep(POLL_SECONDS)


def main():
    token = os.environ.get("REXO_QUEUE_AGENT_TOKEN", "")
    if len(token) < MIN_TOKEN_LENGTH:
        log("REXO_QUEUE_AGENT_TOKEN is missing or shorter than %d characters; not starting" % MIN_TOKEN_LENGTH)
        return 78
    os.makedirs(os.path.dirname(LOG_FILE), exist_ok=True)
    log("copying %s to the container log and sending delivery results to the API" % LOG_FILE)

    failed = threading.Event()

    def guarded(target, *args):
        try:
            target(*args)
        except Exception as exc:  # noqa: BLE001 (any crash must stop the container)
            log("stopped: %r" % exc)
        failed.set()

    for target, args in ((echo_loop, (LOG_FILE,)), (forward_loop, (token,))):
        threading.Thread(target=guarded, args=(target,) + args, daemon=True).start()
    failed.wait()
    # The entrypoint stops the container when this exits, so Docker restarts it.
    return 1


if __name__ == "__main__":
    sys.exit(main())
