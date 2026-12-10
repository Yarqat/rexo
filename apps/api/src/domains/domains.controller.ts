import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Actor } from '../auth/actor';
import { ALL_ROLES, CurrentActor, ReqCtx, type RequestContext, Roles } from '../auth/decorators';
import { IdPipe } from '../common/id.pipe';
import {
  CreateDomainDto,
  DeletedDomainDto,
  DeleteDomainQueryDto,
  DkimRotationDto,
  DnsHealthDto,
  DomainDto,
  DomainListDto,
  DomainListQueryDto,
  DomainVerifyResultDto,
  UpdateDomainDto,
} from './domains.dto';
import { DomainsService } from './domains.service';

@ApiTags('domains')
@Controller('domains')
export class DomainsController {
  constructor(private readonly domains: DomainsService) {}

  @Roles(...ALL_ROLES)
  @Get()
  list(@CurrentActor() actor: Actor, @Query() query: DomainListQueryDto): Promise<DomainListDto> {
    return this.domains.list(actor, query);
  }

  /**
   * Add a domain. It starts as "pending" until its ownership is verified, and
   * is removed if it is still pending after 7 days. A name another
   * organisation has only added as pending is taken over (their pending entry
   * is deleted). 409 `domain_exists` when the caller's organisation already
   * has it; 409 `domain_unavailable` when it cannot be added (an owner is
   * told the reason instead, as `domain_exists`).
   */
  @Roles('owner', 'org_admin')
  @Post()
  create(@CurrentActor() actor: Actor, @Body() dto: CreateDomainDto, @ReqCtx() ctx: RequestContext): Promise<DomainDto> {
    return this.domains.create(actor, dto, ctx);
  }

  @Roles(...ALL_ROLES)
  @Get(':id')
  get(@CurrentActor() actor: Actor, @Param('id', IdPipe) id: string): Promise<DomainDto> {
    return this.domains.get(actor, id);
  }

  /** Change the default quota, suspend or restore the domain, or allow a catch-all. */
  @Roles('owner', 'org_admin')
  @Patch(':id')
  update(
    @CurrentActor() actor: Actor,
    @Param('id', IdPipe) id: string,
    @Body() dto: UpdateDomainDto,
    @ReqCtx() ctx: RequestContext,
  ): Promise<DomainDto> {
    return this.domains.update(actor, id, dto, ctx);
  }

  /**
   * Delete a domain. Refused with 409 while it has mailboxes or aliases,
   * unless `force=true`. Mail already stored for the domain's mailboxes
   * stays on the server's disk: the response and the audit log give the
   * folder (`maildir`, under /var/vmail) so an operator can archive or remove it.
   */
  @Roles('owner', 'org_admin')
  @Delete(':id')
  @HttpCode(200)
  remove(
    @CurrentActor() actor: Actor,
    @Param('id', IdPipe) id: string,
    @Query() query: DeleteDomainQueryDto,
    @ReqCtx() ctx: RequestContext,
  ): Promise<DeletedDomainDto> {
    return this.domains.remove(actor, id, query.force === true, ctx);
  }

  /**
   * Check the ownership TXT record `_rexo-verify.<domain>` = `rexo-verify=<token>`.
   * Always answers 200; read `verified` (or `status`) for the outcome.
   */
  @Roles(...ALL_ROLES)
  @Post(':id/verify')
  @HttpCode(200)
  verify(
    @CurrentActor() actor: Actor,
    @Param('id', IdPipe) id: string,
    @ReqCtx() ctx: RequestContext,
  ): Promise<DomainVerifyResultDto> {
    return this.domains.verify(actor, id, ctx);
  }

  /** Live DNS check: MX, SPF, DKIM, DMARC and reverse DNS, expected against found. */
  @Roles(...ALL_ROLES)
  @Get(':id/dns')
  dns(@CurrentActor() actor: Actor, @Param('id', IdPipe) id: string): Promise<DnsHealthDto> {
    return this.domains.dns(actor, id);
  }

  /** Create a new DKIM key and selector. The old key is kept for 7 days. */
  @Roles('owner', 'org_admin')
  @Post(':id/dkim/rotate')
  @HttpCode(200)
  rotate(
    @CurrentActor() actor: Actor,
    @Param('id', IdPipe) id: string,
    @ReqCtx() ctx: RequestContext,
  ): Promise<DkimRotationDto> {
    return this.domains.rotateDkim(actor, id, ctx);
  }
}
