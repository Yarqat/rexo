import { Global, Module } from '@nestjs/common';
import { DnsResolver } from '../domains/dns-resolver';
import { HostNetworkService } from './host-network.service';
import { IpHealthService } from './ip-health.service';
import { NetworkController } from './network.controller';
import { NetworkService } from './network.service';
import { SendingIpsService } from './sending-ips.service';

/**
 * multi-ip: several public addresses on one server. Global so the domain
 * pages and the campaign engine can ask which address something sends from
 * (SendingIpsService) without importing this module.
 */
@Global()
@Module({
  controllers: [NetworkController],
  providers: [DnsResolver, HostNetworkService, IpHealthService, NetworkService, SendingIpsService],
  exports: [SendingIpsService],
})
export class NetworkModule {}
