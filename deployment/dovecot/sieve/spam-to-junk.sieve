# Runs on every delivery, before a person's own filters.
#
# Rspamd adds "X-Spam: Yes" to mail that scores as spam but not badly enough
# to refuse (rspamd/local.d/actions.conf). Rspamd also removes any X-Spam
# header that arrived with the message, so a sender cannot set it.
require ["fileinto", "mailbox"];

if header :is "X-Spam" "Yes" {
  fileinto :create "Junk";
  stop;
}
