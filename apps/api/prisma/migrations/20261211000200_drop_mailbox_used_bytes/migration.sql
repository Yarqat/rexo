-- Mailbox usage is not stored here. Dovecot knows how much each mailbox
-- holds; it writes its quota figures to a file the API reads. A column that
-- nothing ever updated only looked like data (it was always 0), so it goes.
-- None of the mail views reference it.
ALTER TABLE "mailboxes" DROP COLUMN "used_bytes";
