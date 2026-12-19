-- Rexo.email: local Rspamd rules.
--
-- Mail sent by a signed-in person must show a From address they own.
--
-- Postfix already refuses an envelope sender the signed-in mailbox does not
-- own (reject_sender_login_mismatch against the mail_sender_logins view).
-- The From header is what the recipient actually sees, so it must be that
-- same address: otherwise a mailbox could pass Postfix's check with its own
-- envelope address and still display somebody else's in the From line.

local rspamd_logger = require "rspamd_logger"

local function lower(s)
  return s and string.lower(s) or nil
end

rspamd_config:register_symbol({
  name = 'REXO_FROM_NOT_OWNED',
  type = 'prefilter',
  group = 'rexo',
  description = 'Signed-in sender used a From address that is not the envelope sender',
  callback = function(task)
    -- Only mail submitted by a signed-in person (ports 587 and 465).
    local user = task:get_user()
    if not user then
      return false
    end

    local mime_from = task:get_from('mime')
    local smtp_from = task:get_from('smtp')

    if not mime_from or #mime_from ~= 1 or not mime_from[1].addr or mime_from[1].addr == '' then
      task:set_pre_result('reject', 'The message needs exactly one From address', 'rexo')
      return true
    end

    local header_addr = lower(mime_from[1].addr)
    local envelope_addr = smtp_from and smtp_from[1] and lower(smtp_from[1].addr) or nil

    if header_addr ~= envelope_addr then
      rspamd_logger.infox(task, 'refused: %s signed in and sent with From %s but envelope %s',
        user, header_addr, envelope_addr or '<none>')
      task:set_pre_result('reject',
        'The From address must be your own address or one of your aliases', 'rexo')
      return true
    end

    return false
  end,
})

-- --- mail-ops: hold spam for review instead of refusing it -------------------
--
-- A domain whose administrator chose "hold for review" is listed in
-- /var/lib/rexo/mail-ops/quarantine-domains.map ("<domain> <organisation id>",
-- written by the API). Mail for it that would be refused for its spam score
-- is accepted and put on hold in Postfix instead (the milter "quarantine"
-- reply is Postfix's HOLD), where an administrator can release or delete it.
--
-- Never held, always refused as before:
--   * viruses, DMARC p=reject failures and anything else that forced its own
--     result (those set a pre-result, checked below);
--   * mail sent by a signed-in person;
--   * a message with any recipient whose domain does not hold, or with
--     recipients in more than one organisation, so a held message always
--     belongs to exactly one organisation's administrators.

local rexo_quarantine_domains = rspamd_config:add_map({
  type = 'map',
  url = '/var/lib/rexo/mail-ops/quarantine-domains.map',
  description = 'Rexo: domains that hold spam for review',
})

rspamd_config:register_symbol({
  name = 'REXO_QUARANTINE',
  type = 'postfilter',
  group = 'rexo',
  score = 0.0,
  description = 'Spam for a domain that holds spam for review was held instead of refused',
  callback = function(task)
    if not rexo_quarantine_domains then
      return false
    end
    if task:get_user() then
      return false
    end
    if task:has_pre_result() then
      return false
    end
    if task:get_metric_action() ~= 'reject' then
      return false
    end

    local rcpts = task:get_recipients('smtp')
    if not rcpts or #rcpts == 0 then
      return false
    end
    local org
    for _, rcpt in ipairs(rcpts) do
      local domain = rcpt.domain and string.lower(rcpt.domain) or nil
      local owner = domain and rexo_quarantine_domains:get_key(domain) or nil
      if not owner then
        return false
      end
      if org and org ~= owner then
        return false
      end
      org = owner
    end

    local score = task:get_metric_score()[1] or 0
    -- Read by the API when it lists held mail. Any copy of this header that
    -- arrived with the message is removed first, so a sender cannot fake it.
    task:set_milter_reply({
      remove_headers = { ['X-Rexo-Quarantine'] = 0 },
      add_headers = {
        ['X-Rexo-Quarantine'] = string.format('score=%.2f; org=%s', score, org),
      },
    })
    rspamd_logger.infox(task, 'held for review (score %s) for organisation %s', score, org)
    task:set_pre_result('quarantine', 'Held for review by the domain administrator', 'rexo')
    return true
  end,
})

-- --- mail-rules ---------------------------------------------------------------
--
-- Automatic replies (Sieve vacation) and filter forwards from Dovecot arrive
-- on Postfix's private listener, which only Dovecot can reach and which tells
-- Rspamd its daemon name is "rexo-sieve" (master.cf, milter_macro_daemon_name).
--
-- Dovecot always sends them with the address of the mailbox whose filter ran
-- as the envelope sender, taken from the delivery and not from the script
-- (sieve_vacation_send_from_recipient, sieve_redirect_envelope_from). The
-- From header, though, is the script's to choose (vacation :from) or the
-- original sender's (a forward). So:
--
--   * An automatic reply (Auto-Submitted: auto-replied, which Dovecot writes
--     at the top of every vacation reply) must show that same address in
--     From. It is then treated as sent by that person: dkim_signing signs it
--     with their domain's key and the per-mailbox sending limit counts it.
--     Any other From is refused: otherwise anyone could write a script whose
--     replies show a colleague's address, and since the envelope sender is on
--     the same domain, SPF would vouch for the forgery.
--   * Anything else is a filter forwarding a message. It is not signed, so
--     forwarded mail keeps its original signature, and not scored again: it
--     was checked when it arrived, and checking it a second time from
--     Dovecot's private address would fail SPF for every sender. Mail marked
--     as spam when it arrived is not passed on.

local lua_util = require "lua_util"

rspamd_config:register_symbol({
  name = 'REXO_SIEVE_REPLY',
  type = 'prefilter',
  group = 'rexo',
  score = 0.0,
  -- Before the sending limit and the From check, which look at the user.
  priority = lua_util.symbols_priorities.top,
  description = 'Automatic reply from Dovecot, signed as its owner',
  callback = function(task)
    local daemon = task:get_request_header('MTA-Name')
    if not daemon or tostring(daemon) ~= 'rexo-sieve' then
      return false
    end
    if task:get_user() then
      return false
    end

    local auto = task:get_header('Auto-Submitted')
    local smtp_from = task:get_from('smtp')
    local mime_from = task:get_from('mime')
    local envelope_addr = smtp_from and smtp_from[1] and lower(smtp_from[1].addr) or nil

    if auto and lower(auto):match('^%s*auto%-replied') then
      local own = envelope_addr and envelope_addr ~= ''
        and mime_from and #mime_from == 1 and mime_from[1].addr
        and lower(mime_from[1].addr) == envelope_addr
      if not own then
        rspamd_logger.infox(task, 'refused: automatic reply from %s with a different From',
          envelope_addr or '<none>')
        task:set_pre_result('reject',
          'An automatic reply must come from your own address', 'rexo')
        return true
      end
      task:set_user(envelope_addr)
      return true
    end

    local spam = task:get_header('X-Spam')
    if spam and lower(spam):match('^%s*yes') then
      task:set_pre_result('reject', 'Marked as spam when it arrived, so it is not forwarded', 'rexo')
      return true
    end

    task:set_pre_result('no action', 'Sent on by a filter; checked when it arrived', 'rexo')
    return true
  end,
})
