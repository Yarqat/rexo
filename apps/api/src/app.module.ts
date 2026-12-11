import { type DynamicModule, Module } from '@nestjs/common';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { AdminsController } from './admins/admins.controller';
import { AdminsService } from './admins/admins.service';
import { AliasesController } from './aliases/aliases.controller';
import { AliasesService } from './aliases/aliases.service';
import { ApiTokensController } from './api-tokens/api-tokens.controller';
import { ApiTokensService } from './api-tokens/api-tokens.service';
import { AuditController } from './audit/audit.controller';
import { BackupsModule } from './backups/backups.module';
import { AccessGuard } from './auth/access.guard';
import { AuthController } from './auth/auth.controller';
import { AuthService } from './auth/auth.service';
// campaigns
import { CampaignsModule } from './campaigns/campaigns.module';
import { LoginThrottleService } from './auth/login-throttle.service';
import { PasswordsService } from './auth/passwords.service';
import { RateLimiter, RateLimitGuard } from './auth/rate-limit';
import { SessionsService } from './auth/sessions.service';
import { TotpService } from './auth/totp.service';
import { ErrorFilter } from './common/error.filter';
import { OpenApiController, OpenApiHolder } from './common/openapi';
import type { AppConfig } from './config/config';
import { DkimService } from './domains/dkim.service';
import { DnsHealthService } from './domains/dns-health.service';
import { DnsResolver } from './domains/dns-resolver';
import { DomainsController } from './domains/domains.controller';
import { DomainsService } from './domains/domains.service';
import { EventsModule } from './events/events.module';
import { IdentityModule } from './identity/identity.module';
import { CoreModule } from './infra/core.module';
// delivery
import { DeliveryModule } from './delivery/delivery.module';
import { InternalModule } from './internal/internal.module';
import { InternalMeController } from './internal/me.controller';
import { JobsModule } from './jobs/jobs.module';
import { MailOpsModule } from './mail-ops/mail-ops.module';
import { MailRulesModule } from './mail-rules/mail-rules.module';
import { MailboxesController } from './mailboxes/mailboxes.controller';
import { MigrationModule } from './migration/migration.module';
import { MailboxesService } from './mailboxes/mailboxes.service';
import { UsageService } from './mailboxes/usage.service';
import { OrganizationsController } from './organizations/organizations.controller';
import { OrganizationsService } from './organizations/organizations.service';
import { QueueController } from './queue/queue.controller';
import { QueueService } from './queue/queue.service';
import { ServicesController, ServicesService } from './services/services.controller';
import { StatsController } from './services/stats.controller';
import { SetupController } from './setup/setup.controller';
import { SetupService } from './setup/setup.service';
// sharing
import { SharingModule } from './sharing/sharing.module';
// --- AI drafting ---
import { AiModule } from './ai/ai.module';
// tracking
import { TrackingModule } from './tracking/tracking.module';

@Module({})
export class AppModule {
  /** The configuration is passed in so tests can run the same module against throwaway services. */
  static forRoot(config: AppConfig): DynamicModule {
    return {
      module: AppModule,
      // Global: configuration, database, Redis, audit log, jobs, events and
      // the internal-API guard are injectable in every module. Feature
      // modules go at the end of this list.
      imports: [
        CoreModule.forRoot(config),
        JobsModule,
        EventsModule,
        InternalModule,
        // sharing
        SharingModule,
        // delivery
        DeliveryModule,
        // identity: app passwords, passkeys, webhooks, single sign-on.
        IdentityModule,
        // --- AI drafting ---
        AiModule,
        // mail-ops: reports, MTA-STS, held mail, outbound relay.
        MailOpsModule,
        // mail-rules: forwarding switch, filters and automatic replies.
        MailRulesModule,
        // campaigns
        CampaignsModule,
        // --- migration-backup-release
        MigrationModule,
        BackupsModule,
        // tracking: opt-in open and link-click tracking for sent mail.
        TrackingModule,
      ],
      controllers: [
        ServicesController,
        OpenApiController,
        SetupController,
        AuthController,
        OrganizationsController,
        DomainsController,
        MailboxesController,
        AliasesController,
        AdminsController,
        ApiTokensController,
        QueueController,
        AuditController,
        StatsController,
        InternalMeController,
      ],
      providers: [
        PasswordsService,
        SessionsService,
        LoginThrottleService,
        TotpService,
        RateLimiter,
        AuthService,
        SetupService,
        OrganizationsService,
        DnsResolver,
        DnsHealthService,
        DkimService,
        DomainsService,
        UsageService,
        MailboxesService,
        AliasesService,
        AdminsService,
        ApiTokensService,
        QueueService,
        ServicesService,
        OpenApiHolder,
        { provide: APP_FILTER, useClass: ErrorFilter },
        // Order matters: the rate limit runs before any credential is looked at.
        { provide: APP_GUARD, useClass: RateLimitGuard },
        { provide: APP_GUARD, useClass: AccessGuard },
      ],
    };
  }
}
