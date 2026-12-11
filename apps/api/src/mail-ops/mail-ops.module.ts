import { Module } from '@nestjs/common';
import { DnsResolver } from '../domains/dns-resolver';
import { MailOpsAgent } from './agent.client';
import { DomainMailOpsController, MtaStsPublicController, QuarantineController, RelayController } from './mail-ops.controller';
import { MailOpsTasks } from './mail-ops.tasks';
import { MtaStsService } from './mta-sts.service';
import { QuarantineService } from './quarantine.service';
import { RelayService } from './relay.service';
import { ReportsService } from './reports.service';

/**
 * mail-ops: DMARC and TLS report ingestion and dashboards, MTA-STS policy
 * hosting, held mail (quarantine) and the outbound relay. Relies on the
 * global CoreModule, JobsModule and EventsModule. The local DNS resolver
 * itself is a container (deployment/unbound); /services checks it.
 */
@Module({
  controllers: [RelayController, DomainMailOpsController, QuarantineController, MtaStsPublicController],
  providers: [DnsResolver, MailOpsAgent, RelayService, MtaStsService, ReportsService, QuarantineService, MailOpsTasks],
  exports: [MailOpsAgent, RelayService, MtaStsService, ReportsService, QuarantineService, MailOpsTasks],
})
export class MailOpsModule {}
