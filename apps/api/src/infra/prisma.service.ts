import { Inject, Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { log } from '../common/logger';
import { type AppConfig, CONFIG } from '../config/config';

/**
 * Every view Postfix and Dovecot read as `rexo_mail`, and nothing else. A
 * feature that adds a view for the mail services adds it here too.
 */
export const MAIL_VIEWS = [
  // The contract views.
  'mail_domains',
  'mail_mailboxes',
  'mail_aliases',
  'mail_sender_logins',
  // sharing: Dovecot ACL sync, Dovecot's shared-mailbox list, Postfix group policy.
  'mail_acl',
  'mail_shared_boxes',
  'mail_shared_anyone',
  'mail_group_policies',
  'mail_group_senders',
  // identity: app passwords (second Dovecot passdb).
  'mail_app_passwords',
  // campaigns: sending subdomains Postfix accepts bounce reports for.
  'mail_campaign_domains',
  // Postfix group policy: moderators by the mailbox they sign in with.
  'mail_group_moderators',
  // Mailbox access controls: addresses Postfix refuses incoming mail for.
  'mail_receive_refused',
  // encrypted-storage: mailboxes with mail_crypt keys (Dovecot passdb and userdb).
  'mail_crypt_users',
] as const;

@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit, OnModuleDestroy {
  constructor(@Inject(CONFIG) config: AppConfig) {
    super({ datasources: { db: { url: config.databaseUrl } } });
  }

  async onModuleInit(): Promise<void> {
    await this.$connect();
    await this.grantMailViews();
  }

  async onModuleDestroy(): Promise<void> {
    await this.$disconnect();
  }

  /**
   * The migrations grant SELECT on the mail views when `rexo_mail` exists.
   * Repeating it at start covers the case where the role was created after
   * the migrations ran. It is a no-op when the role is missing, and a view
   * that does not exist yet is skipped.
   */
  private async grantMailViews(): Promise<void> {
    const views = MAIL_VIEWS.map((v) => `'${v}'`).join(', ');
    try {
      await this.$executeRawUnsafe(`
        DO $$
        DECLARE
          v text;
        BEGIN
          IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rexo_mail') THEN
            RETURN;
          END IF;
          FOREACH v IN ARRAY ARRAY[${views}] LOOP
            IF to_regclass('public.' || v) IS NOT NULL THEN
              EXECUTE format('GRANT SELECT ON %I TO rexo_mail', v);
            END IF;
          END LOOP;
        END
        $$;`);
    } catch (err) {
      log('warn', 'Could not confirm the mail view grants.', { err });
    }
  }
}
