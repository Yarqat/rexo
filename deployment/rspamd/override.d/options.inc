# Rspamd treats "local" addresses as trusted and skips checks for them. Its
# default list includes every private range, which would cover the whole
# Docker network. Only this container itself is local.
#
# In override.d because a list in local.d would be added to the default
# instead of replacing it.
# campaigns: the API's private campaign network is trusted too, so campaign
# mail is not checked for SPF and blocklists as if it came from outside
# (content checks still run). Only the API and Postfix are on it.
local_addrs = ["127.0.0.0/8", "::1", "10.254.254.248/29"];
