# The milter Postfix talks to. It listens only on Rspamd's address on the
# private rexo_milter network (alias rspamd-milter), which only Postfix
# shares. Any other container could otherwise pretend a message came from a
# signed-in sender and have it DKIM-signed for any hosted domain.
#
# In override.d so it replaces the image's default address instead of being
# added to it. Everything else about the proxy keeps the image's defaults.
bind_socket = "rspamd-milter:11332";
