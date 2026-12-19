-- Campaign access: administrators can let chosen people use campaigns in
-- their organisation, and nothing else.
--
-- campaign_manager is held per organisation (organization_id set, domain_id
-- null). A person can hold it on a separate admin-panel account, or on an
-- account linked to their mailbox: such an account signs in with the
-- mailbox's own password and goes away with the mailbox.
ALTER TYPE "admin_role_kind" ADD VALUE IF NOT EXISTS 'campaign_manager';

ALTER TABLE "admins" ADD COLUMN "mailbox_id" UUID;
CREATE UNIQUE INDEX "admins_mailbox_id_key" ON "admins"("mailbox_id");
ALTER TABLE "admins"
  ADD CONSTRAINT "admins_mailbox_id_fkey" FOREIGN KEY ("mailbox_id") REFERENCES "mailboxes"("id") ON DELETE CASCADE ON UPDATE CASCADE;
