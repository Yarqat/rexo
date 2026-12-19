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
import { CampaignAccessController } from './campaign-access/campaign-access.controller';
import { CampaignAccessService } from './campaign-access/campaign-access.service';
import { LoginThrottleService } from './auth/login-throttle.service';
import { PasswordResetService } from './auth/password-reset.service';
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
import { EncryptionModule } from './encryption/encryption.module';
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
// updates: update checks and updates from the admin panel
import { SystemModule } from './system/system.module';
// search: the admin panel's "search anything" box
import { SearchModule } from './search/search.module';
// setup checklist: here rather than in SystemModule because it reuses the
// domains' DNS check (DomainsService) and the resolver, which live here.
import { SetupChecklistController } from './system/setup-checklist.controller';
import { SetupChecklistService } from './system/setup-checklist.service';
import { SetupProbes } from './system/setup-probes';
// multi-ip: several public addresses on one server
import { NetworkModule } from './network/network.module';
// marketing on or off for the whole server
import { CampaignsGuard } from './campaigns-switch/campaigns-switch.guard';
import { CampaignsSwitchModule } from './campaigns-switch/campaigns-switch.module';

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
        // Global: whether marketing (campaigns) is on; asked by sign-in, search and campaigns.
        CampaignsSwitchModule,
        JobsModule,
        EventsModule,
        InternalModule,
        // encrypted-storage: mail_crypt keys (global; mailboxes, sharing and identity ask it).
        EncryptionModule,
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
        // updates: the installed and newest version, and Update now.
        SystemModule,
        // search: one scoped search across everything an administrator may see.
        SearchModule,
        // multi-ip: the server's addresses, pools and which one each sender uses.
        NetworkModule,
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
        CampaignAccessController,
        SetupChecklistController,
      ],
      providers: [
        PasswordsService,
        SessionsService,
        LoginThrottleService,
        TotpService,
        RateLimiter,
        AuthService,
        PasswordResetService,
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
        CampaignAccessService,
        SetupProbes,
        SetupChecklistService,
        OpenApiHolder,
        { provide: APP_FILTER, useClass: ErrorFilter },
        // Order matters: the rate limit runs before any credential is looked at.
        { provide: APP_GUARD, useClass: RateLimitGuard },
        { provide: APP_GUARD, useClass: AccessGuard },
        // After the access check: campaign routes answer 409 campaigns_off while marketing is off.
        { provide: APP_GUARD, useClass: CampaignsGuard },
      ],
    };
  }
}
