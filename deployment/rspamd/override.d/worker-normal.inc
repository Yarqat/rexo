# The plain scanning worker is not used by anything outside this container:
# Postfix goes through the milter, which scans on its own. Keep it to the
# container's own loopback address so nothing else can submit mail for a
# scan with a forged "signed-in user".
bind_socket = "127.0.0.1:11333";
