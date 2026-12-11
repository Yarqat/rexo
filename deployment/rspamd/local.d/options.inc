# mail-ops: how Rspamd asks DNS (blocklists, SPF, DKIM, DMARC, ARC).
#
# Rspamd asks Docker's built-in resolver (127.0.0.11), which answers the
# container names Rspamd needs (redis, clamav) and passes every other
# question to Rexo's own recursive resolver: compose.yaml sets `dns:` on
# this container to the unbound service's fixed address. The blocklists
# therefore see this server's own address asking, never a public resolver,
# and answer normally.
#
# Why not the resolver's address directly: Rspamd looks the names of Redis
# and ClamAV up again while it runs (a recreated container may have a new
# address), and the resolver cannot answer container names, so those
# connections would break until Rspamd restarted.
dns {
  nameserver = ["127.0.0.11:53"];
  # Blocklist servers can be slow; a few retries keep a slow answer from
  # counting as "not listed".
  timeout = 2s;
  retransmits = 3;
}
