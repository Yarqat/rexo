import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Actor } from '../auth/actor';
import { ALL_ROLES, CurrentActor, ReqCtx, type RequestContext, Roles } from '../auth/decorators';
import { IdPipe } from '../common/id.pipe';
import { OK, OkDto } from '../common/pagination.dto';
import { DelegationService } from './delegation.service';
import { GroupsService } from './groups.service';
import { SharedMailboxesService } from './shared-mailboxes.service';
import {
  AddDelegateDto,
  AddMemberDto,
  CreateGroupDto,
  CreateSharedMailboxDto,
  DelegateDto,
  DelegateListDto,
  DeletedSharedMailboxDto,
  GroupDetailDto,
  GroupListDto,
  GroupListQueryDto,
  HeldMessageListDto,
  MemberDto,
  MemberListDto,
  SharedMailboxDetailDto,
  SharedMailboxListDto,
  SharedMailboxListQueryDto,
  UpdateDelegateDto,
  UpdateGroupDto,
  UpdateMemberDto,
  UpdateSharedMailboxDto,
} from './sharing.dto';

/**
 * Shared mailboxes (support@, billing@): mailboxes nobody signs in to.
 * Members reach them in webmail and in any IMAP app under
 * "Shared/<address>/", and may send as or on behalf of them, according to
 * their rights. Changes reach the mail services within a minute, without a
 * restart.
 */
@ApiTags('shared mailboxes')
@Roles(...ALL_ROLES)
@Controller('shared-mailboxes')
export class SharedMailboxesController {
  constructor(private readonly shared: SharedMailboxesService) {}

  @Get()
  list(@CurrentActor() actor: Actor, @Query() query: SharedMailboxListQueryDto): Promise<SharedMailboxListDto> {
    return this.shared.list(actor, query);
  }

  /** Create a shared mailbox. 409 `address_taken` if the address is a mailbox, alias or group. */
  @Post()
  create(@CurrentActor() actor: Actor, @Body() dto: CreateSharedMailboxDto, @ReqCtx() ctx: RequestContext): Promise<SharedMailboxDetailDto> {
    return this.shared.create(actor, dto, ctx);
  }

  @Get(':id')
  get(@CurrentActor() actor: Actor, @Param('id', IdPipe) id: string): Promise<SharedMailboxDetailDto> {
    return this.shared.get(actor, id);
  }

  @Patch(':id')
  update(
    @CurrentActor() actor: Actor,
    @Param('id', IdPipe) id: string,
    @Body() dto: UpdateSharedMailboxDto,
    @ReqCtx() ctx: RequestContext,
  ): Promise<SharedMailboxDetailDto> {
    return this.shared.update(actor, id, dto, ctx);
  }

  /** Delete the shared mailbox. Its mail stays on disk; the answer says where. */
  @Delete(':id')
  @HttpCode(200)
  remove(@CurrentActor() actor: Actor, @Param('id', IdPipe) id: string, @ReqCtx() ctx: RequestContext): Promise<DeletedSharedMailboxDto> {
    return this.shared.remove(actor, id, ctx);
  }

  @Get(':id/members')
  async members(@CurrentActor() actor: Actor, @Param('id', IdPipe) id: string): Promise<MemberListDto> {
    return { items: await this.shared.members(actor, id) };
  }

  /**
   * Give a mailbox in the same organisation access. At least one right is
   * needed and write needs read (400). 422 `mailbox_not_found` for an
   * address that is not a personal mailbox in this organisation, 409
   * `already_member` if it is a member already.
   */
  @Post(':id/members')
  addMember(
    @CurrentActor() actor: Actor,
    @Param('id', IdPipe) id: string,
    @Body() dto: AddMemberDto,
    @ReqCtx() ctx: RequestContext,
  ): Promise<MemberDto> {
    const { address, ...rights } = dto;
    return this.shared.addMember(actor, id, address, rights, ctx);
  }

  @Patch(':id/members/:mailboxId')
  updateMember(
    @CurrentActor() actor: Actor,
    @Param('id', IdPipe) id: string,
    @Param('mailboxId', IdPipe) mailboxId: string,
    @Body() dto: UpdateMemberDto,
    @ReqCtx() ctx: RequestContext,
  ): Promise<MemberDto> {
    return this.shared.updateMember(actor, id, mailboxId, dto, ctx);
  }

  @Delete(':id/members/:mailboxId')
  @HttpCode(200)
  async removeMember(
    @CurrentActor() actor: Actor,
    @Param('id', IdPipe) id: string,
    @Param('mailboxId', IdPipe) mailboxId: string,
    @ReqCtx() ctx: RequestContext,
  ): Promise<OkDto> {
    await this.shared.removeMember(actor, id, mailboxId, ctx);
    return OK;
  }
}

/** Delegation of a personal mailbox: who else may read it and send on its behalf. */
@ApiTags('mailboxes')
@Roles(...ALL_ROLES)
@Controller('mailboxes/:id/delegates')
export class DelegatesController {
  constructor(private readonly delegation: DelegationService) {}

  @Get()
  async list(@CurrentActor() actor: Actor, @Param('id', IdPipe) id: string): Promise<DelegateListDto> {
    return { items: await this.delegation.list(await this.delegation.ownerForAdmin(actor, id)) };
  }

  /** 422 `mailbox_not_found` unless the address is a personal mailbox in the same organisation; 409 `already_delegate`. */
  @Post()
  async add(
    @CurrentActor() actor: Actor,
    @Param('id', IdPipe) id: string,
    @Body() dto: AddDelegateDto,
    @ReqCtx() ctx: RequestContext,
  ): Promise<DelegateDto> {
    return this.delegation.add(await this.delegation.ownerForAdmin(actor, id), dto, { actor }, ctx);
  }

  @Patch(':delegateId')
  async update(
    @CurrentActor() actor: Actor,
    @Param('id', IdPipe) id: string,
    @Param('delegateId', IdPipe) delegateId: string,
    @Body() dto: UpdateDelegateDto,
    @ReqCtx() ctx: RequestContext,
  ): Promise<DelegateDto> {
    return this.delegation.update(await this.delegation.ownerForAdmin(actor, id), delegateId, dto, { actor }, ctx);
  }

  @Delete(':delegateId')
  @HttpCode(200)
  async remove(
    @CurrentActor() actor: Actor,
    @Param('id', IdPipe) id: string,
    @Param('delegateId', IdPipe) delegateId: string,
    @ReqCtx() ctx: RequestContext,
  ): Promise<OkDto> {
    await this.delegation.remove(await this.delegation.ownerForAdmin(actor, id), delegateId, { actor }, ctx);
    return OK;
  }
}

/**
 * Groups (distribution lists): an address that delivers to member mailboxes
 * and nested groups. Who may send to it is enforced by Postfix while the
 * message is being received; moderated groups hold messages from anyone but
 * a moderator until a moderator releases them.
 */
@ApiTags('groups')
@Roles(...ALL_ROLES)
@Controller('groups')
export class GroupsController {
  constructor(private readonly groups: GroupsService) {}

  @Get()
  list(@CurrentActor() actor: Actor, @Query() query: GroupListQueryDto): Promise<GroupListDto> {
    return this.groups.list(actor, query);
  }

  /**
   * Create a group. 409 `address_taken`; 422 `member_not_found` for a member
   * or moderator that is not in this organisation; 400 `validation_failed`
   * for a moderated group without moderators.
   */
  @Post()
  create(@CurrentActor() actor: Actor, @Body() dto: CreateGroupDto, @ReqCtx() ctx: RequestContext): Promise<GroupDetailDto> {
    return this.groups.create(actor, dto, ctx);
  }

  @Get(':id')
  get(@CurrentActor() actor: Actor, @Param('id', IdPipe) id: string): Promise<GroupDetailDto> {
    return this.groups.get(actor, id);
  }

  /** Lists that are sent replace the stored list. 400 `group_loop` when nesting would make a circle. */
  @Patch(':id')
  update(
    @CurrentActor() actor: Actor,
    @Param('id', IdPipe) id: string,
    @Body() dto: UpdateGroupDto,
    @ReqCtx() ctx: RequestContext,
  ): Promise<GroupDetailDto> {
    return this.groups.update(actor, id, dto, ctx);
  }

  @Delete(':id')
  @HttpCode(200)
  async remove(@CurrentActor() actor: Actor, @Param('id', IdPipe) id: string, @ReqCtx() ctx: RequestContext): Promise<OkDto> {
    await this.groups.remove(actor, id, ctx);
    return OK;
  }

  /** Messages waiting for a moderator. 502 `queue_unavailable` when Postfix cannot be reached. */
  @Get(':id/held')
  async held(@CurrentActor() actor: Actor, @Param('id', IdPipe) id: string): Promise<HeldMessageListDto> {
    return { items: await this.groups.held(actor, id) };
  }

  /** Deliver a held message to the group. */
  @Post(':id/held/:queueId/release')
  @HttpCode(200)
  async release(
    @CurrentActor() actor: Actor,
    @Param('id', IdPipe) id: string,
    @Param('queueId') queueId: string,
    @ReqCtx() ctx: RequestContext,
  ): Promise<OkDto> {
    await this.groups.decideAsAdmin(actor, id, queueId, 'release', ctx);
    return OK;
  }

  /** Delete a held message. The sender is not told. */
  @Delete(':id/held/:queueId')
  @HttpCode(200)
  async decline(
    @CurrentActor() actor: Actor,
    @Param('id', IdPipe) id: string,
    @Param('queueId') queueId: string,
    @ReqCtx() ctx: RequestContext,
  ): Promise<OkDto> {
    await this.groups.decideAsAdmin(actor, id, queueId, 'decline', ctx);
    return OK;
  }
}
