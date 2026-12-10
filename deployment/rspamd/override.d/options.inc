# Rspamd treats "local" addresses as trusted and skips checks for them. Its
# default list includes every private range, which would cover the whole
# Docker network. Only this container itself is local.
#
# In override.d because a list in local.d would be added to the default
# instead of replacing it.
local_addrs = ["127.0.0.0/8", "::1"];
