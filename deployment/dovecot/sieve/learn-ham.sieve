# Runs when a message is moved or copied out of Junk over IMAP.
require ["vnd.dovecot.pipe", "copy", "imapsieve", "environment"];

# Deleting spam is not a statement that it was good mail.
if environment :is "imap.mailbox" "Trash" {
  stop;
}

pipe :copy "rspamd-learn" ["ham"];
