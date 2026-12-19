import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { ListQueryDto } from '../common/pagination.dto';
import { MAX_QUOTA_MB } from '../domains/domains.dto';

export const MAX_GROUP_MEMBERS = 500;
export const MAX_GROUP_SENDERS = 200;
export const MAX_GROUP_MODERATORS = 50;

// --- Rights -----------------------------------------------------------------

/** What a person may do with a shared mailbox or someone else's mailbox. */
export class RightsDto {
  /** Open the mailbox, read messages, mark them read or unread and flag them. */
  read!: boolean;
  /** Move and delete messages, and create, rename and delete folders. Needs `read`. */
  write!: boolean;
  /** Send with the mailbox's address in From, as if the mailbox itself sent it. */
  sendAs!: boolean;
  /** Send with the mailbox's address in From and the person's own address in Sender. */
  sendOnBehalf!: boolean;
}

// --- Shared mailboxes ---------------------------------------------------------

export class CreateSharedMailboxDto {
  @IsUUID()
  domainId!: string;

  /** The part before the @, e.g. "support". */
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  localPart!: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  displayName?: string;

  /** Size limit in MB; 0 means unlimited. Defaults to the domain's default. */
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(MAX_QUOTA_MB)
  quotaMb?: number;
}

export class UpdateSharedMailboxDto {
  @IsOptional()
  @IsString()
  @MaxLength(120)
  displayName?: string;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(MAX_QUOTA_MB)
  quotaMb?: number;

  /** False stops every member from sending as or on behalf of this mailbox. Mail still arrives. */
  @IsOptional()
  @IsBoolean()
  canSend?: boolean;
}

export class SharedMailboxListQueryDto extends ListQueryDto {
  @IsOptional()
  @IsUUID()
  domainId?: string;

  @IsOptional()
  @IsUUID()
  organizationId?: string;
}

export class AddMemberDto {
  /** Address of a mailbox in the same organisation. */
  @IsString()
  @MinLength(3)
  @MaxLength(320)
  address!: string;

  @IsOptional()
  @IsBoolean()
  read?: boolean;

  @IsOptional()
  @IsBoolean()
  write?: boolean;

  @IsOptional()
  @IsBoolean()
  sendAs?: boolean;

  @IsOptional()
  @IsBoolean()
  sendOnBehalf?: boolean;
}

export class UpdateMemberDto {
  @IsOptional()
  @IsBoolean()
  read?: boolean;

  @IsOptional()
  @IsBoolean()
  write?: boolean;

  @IsOptional()
  @IsBoolean()
  sendAs?: boolean;

  @IsOptional()
  @IsBoolean()
  sendOnBehalf?: boolean;
}

export class MemberDto {
  /** The member's own mailbox. */
  mailboxId!: string;
  address!: string;
  displayName!: string;
  rights!: RightsDto;
  createdAt!: Date;
  updatedAt!: Date;
}

export class SharedMailboxDto {
  id!: string;
  domainId!: string;
  organizationId!: string;
  address!: string;
  localPart!: string;
  displayName!: string;
  /** 0 means unlimited. */
  quotaMb!: number;
  /** Mail stored, in MB, as last counted by Dovecot; null when not known. */
  usedMb!: number | null;
  canSend!: boolean;
  memberCount!: number;
  createdAt!: Date;
}

export class SharedMailboxDetailDto extends SharedMailboxDto {
  members!: MemberDto[];
}

export class SharedMailboxListDto {
  items!: SharedMailboxDto[];
  total!: number;
  page!: number;
  pageSize!: number;
}

export class MemberListDto {
  items!: MemberDto[];
}

export class DeletedSharedMailboxDto {
  ok!: boolean;
  /** Always true: deleting a shared mailbox never deletes its mail. */
  mailKeptOnDisk!: boolean;
  /** Where the mail still is, relative to /var/vmail. */
  maildir!: string;
  message!: string;
}

// --- Delegation of a personal mailbox ---------------------------------------

export class AddDelegateDto {
  /** Address of another mailbox in the same organisation. */
  @IsString()
  @MinLength(3)
  @MaxLength(320)
  address!: string;

  @IsOptional()
  @IsBoolean()
  read?: boolean;

  @IsOptional()
  @IsBoolean()
  sendOnBehalf?: boolean;
}

export class UpdateDelegateDto {
  @IsOptional()
  @IsBoolean()
  read?: boolean;

  @IsOptional()
  @IsBoolean()
  sendOnBehalf?: boolean;
}

export class DelegateDto {
  /** The delegate's own mailbox. */
  mailboxId!: string;
  address!: string;
  displayName!: string;
  /** May open and read the mailbox (and mark messages read or flagged). */
  read!: boolean;
  /** May send on behalf of the mailbox (From: the mailbox, Sender: the delegate). */
  sendOnBehalf!: boolean;
  createdAt!: Date;
  updatedAt!: Date;
}

export class DelegateListDto {
  items!: DelegateDto[];
}

// --- Groups -----------------------------------------------------------------

export const SENDER_POLICIES = ['anyone', 'members', 'organization', 'list'] as const;
export type SenderPolicy = (typeof SENDER_POLICIES)[number];

export class CreateGroupDto {
  @IsUUID()
  domainId!: string;

  /** The part before the @, e.g. "team". */
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  localPart!: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  name?: string;

  /**
   * Who may send to the group: `anyone` (including the internet),
   * `members` (members' own addresses), `organization` (any mailbox in this
   * organisation) or `list` (only `allowedSenders`). Moderators always may.
   */
  @IsOptional()
  @IsIn(SENDER_POLICIES)
  senderPolicy?: SenderPolicy;

  /** Hold messages from anyone but a moderator until a moderator releases them. */
  @IsOptional()
  @IsBoolean()
  moderated?: boolean;

  /** Addresses of mailboxes or other groups in this organisation. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_GROUP_MEMBERS)
  @IsString({ each: true })
  @MaxLength(320, { each: true })
  members?: string[];

  /** For `list`: full addresses, or "@example.com" for a whole domain. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_GROUP_SENDERS)
  @IsString({ each: true })
  @MaxLength(320, { each: true })
  allowedSenders?: string[];

  /** Addresses of personal mailboxes in this organisation. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_GROUP_MODERATORS)
  @IsString({ each: true })
  @MaxLength(320, { each: true })
  moderators?: string[];
}

export class UpdateGroupDto {
  @IsOptional()
  @IsString()
  @MaxLength(120)
  name?: string;

  @IsOptional()
  @IsIn(SENDER_POLICIES)
  senderPolicy?: SenderPolicy;

  @IsOptional()
  @IsBoolean()
  moderated?: boolean;

  /** Replaces the whole member list. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_GROUP_MEMBERS)
  @IsString({ each: true })
  @MaxLength(320, { each: true })
  members?: string[];

  /** Replaces the whole list. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_GROUP_SENDERS)
  @IsString({ each: true })
  @MaxLength(320, { each: true })
  allowedSenders?: string[];

  /** Replaces the whole list. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_GROUP_MODERATORS)
  @IsString({ each: true })
  @MaxLength(320, { each: true })
  moderators?: string[];
}

export class GroupListQueryDto extends ListQueryDto {
  @IsOptional()
  @IsUUID()
  domainId?: string;

  @IsOptional()
  @IsUUID()
  organizationId?: string;
}

export class GroupMemberDto {
  kind!: 'mailbox' | 'group';
  /** The mailbox's or the nested group's id. */
  id!: string;
  address!: string;
  /** Display name of the mailbox, or name of the group. */
  name!: string;
}

export class GroupModeratorDto {
  mailboxId!: string;
  address!: string;
  displayName!: string;
}

export class GroupDto {
  id!: string;
  domainId!: string;
  organizationId!: string;
  address!: string;
  localPart!: string;
  name!: string;
  senderPolicy!: SenderPolicy;
  moderated!: boolean;
  memberCount!: number;
  createdAt!: Date;
  updatedAt!: Date;
}

export class GroupDetailDto extends GroupDto {
  members!: GroupMemberDto[];
  allowedSenders!: string[];
  moderators!: GroupModeratorDto[];
}

export class GroupListDto {
  items!: GroupDto[];
  total!: number;
  page!: number;
  pageSize!: number;
}

// --- Moderation ---------------------------------------------------------------

export class HeldMessageDto {
  /** Postfix queue id. */
  id!: string;
  groupId!: string;
  groupAddress!: string;
  /** Envelope sender; empty for bounces. */
  sender!: string;
  /** The From header as written by the sender (may differ from the envelope). */
  from!: string;
  subject!: string;
  size!: number;
  arrivedAt!: Date | null;
}

export class HeldMessageListDto {
  items!: HeldMessageDto[];
}

// --- Webmail (internal API) ---------------------------------------------------

export class IdentityDto {
  address!: string;
  displayName!: string;
  /**
   * own: the signed-in mailbox. alias: an alias that delivers to it.
   * send_as: another mailbox it may send as. on_behalf: another mailbox it
   * may send on behalf of (webmail adds a Sender header).
   */
  kind!: 'own' | 'alias' | 'send_as' | 'on_behalf';
}

export class IdentityListDto {
  items!: IdentityDto[];
}

export class AccessibleMailboxDto {
  address!: string;
  displayName!: string;
  /** True for a shared mailbox, false for a colleague's personal mailbox. */
  shared!: boolean;
  rights!: RightsDto;
}

export class AccessibleMailboxListDto {
  items!: AccessibleMailboxDto[];
}

export class ModerationGroupDto {
  id!: string;
  address!: string;
  name!: string;
}

export class ModerationQueueDto {
  groups!: ModerationGroupDto[];
  items!: HeldMessageDto[];
}
