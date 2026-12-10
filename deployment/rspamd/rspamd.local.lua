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
