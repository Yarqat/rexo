# Runs when a message is moved or copied into Junk over IMAP.
# "rspamd-learn" is the program of that name in sieve_pipe_bin_dir.
require ["vnd.dovecot.pipe", "copy"];

pipe :copy "rspamd-learn" ["spam"];
