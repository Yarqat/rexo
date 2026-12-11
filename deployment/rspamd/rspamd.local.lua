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
