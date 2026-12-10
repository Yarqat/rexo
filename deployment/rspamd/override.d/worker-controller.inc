# The controller (port 11334) is used by the API for statistics and by
# Dovecot to train the spam filter. This file is in override.d so that it
# replaces the well-known default password that ships with Rspamd.
password = "{= env.REXO_CONTROLLER_PASSWORD =}";
enable_password = "{= env.REXO_CONTROLLER_PASSWORD =}";

# Only requests from inside this container skip the password.
secure_ip = "127.0.0.1";
