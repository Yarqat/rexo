import { Inject, Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { log } from '../common/logger';
import { type AppConfig, CONFIG } from '../config/config';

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
   * The migration grants SELECT on the mail views when `rexo_mail` exists.
   * Repeating it at start covers the case where the role was created after
   * the migration ran. It is a no-op when the role is missing.
   */
  private async grantMailViews(): Promise<void> {
    try {
      await this.$executeRawUnsafe(`
        DO $$
        BEGIN
          IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rexo_mail')
             AND to_regclass('public.mail_domains') IS NOT NULL THEN
            GRANT SELECT ON "mail_domains", "mail_mailboxes", "mail_aliases", "mail_sender_logins" TO rexo_mail;
          END IF;
          -- sharing: Dovecot ACL sync, Dovecot's shared-mailbox list, Postfix group policy
          IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rexo_mail')
             AND to_regclass('public.mail_group_senders') IS NOT NULL THEN
            GRANT SELECT ON "mail_acl", "mail_shared_boxes", "mail_shared_anyone", "mail_group_policies", "mail_group_senders" TO rexo_mail;
          END IF;
        END
        $$;`);
    } catch (err) {
      log('warn', 'Could not confirm the mail view grants.', { err });
    }
  }
}
