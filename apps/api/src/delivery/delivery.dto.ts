import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsISO8601,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { ListQueryDto } from '../common/pagination.dto';

export const INGEST_MAX_EVENTS = 200;
export const STATUS_MAX_IDS = 100;
export const RECEIPTS_MAX = 50;

/** Postfix short queue ids, as the queue agent accepts them. */
export const QUEUE_ID_RE = /^[A-F0-9]{6,20}$/;
/** A Message-ID without angle brackets: something@something, no spaces. */
export const MESSAGE_ID_RE = /^[^\s<>]{1,250}$/;

/* ------------------------------ Agent ingest ----------------------------- */

/** One line of the Postfix log, as the delivery agent read it. */
export class IngestEventDto {
  /** Hash of the log line; repeats are ignored. */
  @IsString()
  @Matches(/^[a-f0-9]{16,128}$/, { message: 'key must be a hex hash.' })
  key!: string;

  @IsString()
  @Matches(QUEUE_ID_RE, { message: 'queueId must be a Postfix queue id.' })
  queueId!: string;

  @IsOptional()
  @IsString()
  @MaxLength(250)
  messageId?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(320)
  sender?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(320)
  login?: string | null;

  /** Absent only for "expired", which Postfix logs once for the whole message. */
  @IsOptional()
  @IsString()
  @MaxLength(320)
  recipient?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(320)
  origRecipient?: string | null;

  @IsIn(['sent', 'deferred', 'bounced', 'expired'])
  status!: 'sent' | 'deferred' | 'bounced' | 'expired';

  @IsOptional()
  @IsString()
  @Matches(/^\d\.\d{1,3}\.\d{1,3}$/, { message: 'dsn must look like 5.1.1.' })
  dsn?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  detail?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  relay?: string | null;

  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(1e9)
  delay?: number | null;

  /** When Postfix logged it. Missing means "now". */
  @IsOptional()
  @IsISO8601()
  at?: string | null;
}

export class IngestDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(INGEST_MAX_EVENTS)
  @ValidateNested({ each: true })
  @Type(() => IngestEventDto)
  events!: IngestEventDto[];
}

export class IngestResultDto {
  accepted!: number;
  duplicates!: number;
}

/* ------------------------------- Webmail -------------------------------- */

export class StatusRequestDto {
  /** Message-IDs of messages in the mailbox's Sent folder, with or without angle brackets. */
  @IsArray()
  @ArrayMaxSize(STATUS_MAX_IDS)
  @IsString({ each: true })
  @MaxLength(252, { each: true })
  messageIds!: string[];
}

export class ReceiptDto {
  /** The Original-Message-ID the receipt is about. */
  @IsString()
  @MaxLength(252)
  messageId!: string;

  /** The Final-Recipient address. */
  @IsString()
  @MaxLength(320)
  recipient!: string;

  @IsIn(['displayed', 'deleted', 'other'])
  disposition!: 'displayed' | 'deleted' | 'other';

  /** When the receipt was sent (its Date header). */
  @IsISO8601()
  at!: string;
}

export class ReceiptsDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(RECEIPTS_MAX)
  @ValidateNested({ each: true })
  @Type(() => ReceiptDto)
  receipts!: ReceiptDto[];
}

export class ReadSignalRequestDto {
  @IsString()
  @MaxLength(252)
  messageId!: string;
}

/* ------------------------------- Admin ---------------------------------- */

export class TraceQueryDto extends ListQueryDto {
  /** Part of the sender address. */
  @IsOptional()
  @IsString()
  @MaxLength(320)
  sender?: string;

  /** Part of a recipient address. */
  @IsOptional()
  @IsString()
  @MaxLength(320)
  recipient?: string;

  /** The exact Message-ID, with or without angle brackets. */
  @IsOptional()
  @IsString()
  @MaxLength(252)
  messageId?: string;

  /** The exact Postfix queue id, e.g. 4F2A1B2C3D. */
  @IsOptional()
  @IsString()
  @Matches(/^[A-Fa-f0-9]{6,20}$/, { message: 'A queue id is 6 to 20 characters, digits 0-9 and letters A-F.' })
  queueId?: string;

  /** Only messages last seen at or after this time. */
  @IsOptional()
  @IsISO8601()
  from?: string;

  /** Only messages first seen at or before this time. */
  @IsOptional()
  @IsISO8601()
  to?: string;

  @IsOptional()
  @IsUUID()
  organizationId?: string;

  /** Only messages where some recipient's latest result is this. */
  @IsOptional()
  @IsIn(['delivered', 'deferred', 'bounced'])
  status?: 'delivered' | 'deferred' | 'bounced';
}

export class DeliverySettingsUpdateDto {
  /** Days delivery results are kept, 1 to 365. */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(365)
  retentionDays?: number;

  /** Whether webmail offers the opt-in "opened" signal (open tracking). */
  @IsOptional()
  @IsBoolean()
  readSignalAllowed?: boolean;

  /** tracking: whether webmail offers link-click tracking. */
  @IsOptional()
  @IsBoolean()
  clickTrackingAllowed?: boolean;
}

/* ------------------------------ Answers ---------------------------------- */

/** What the person sees: Postfix's "sent" becomes "delivered", "expired" becomes "bounced". */
export type RecipientState = 'delivered' | 'deferred' | 'bounced';

export class DeliveryEventDto {
  id!: string;
  /** Postfix's own word: sent, deferred, bounced or expired. */
  status!: string;
  at!: Date;
  dsn!: string | null;
  detail!: string;
  relay!: string | null;
  /** One plain sentence about this result. */
  reason!: string;
}

export class TraceRecipientSummaryDto {
  address!: string;
  /** The address used when an alias led here. */
  origAddress!: string | null;
  state!: RecipientState;
  at!: Date;
  reason!: string;
  /** True when the message went to a mailbox on this server. */
  local!: boolean;
}

export class TraceRecipientDto extends TraceRecipientSummaryDto {
  /** Every result for this recipient, oldest first. */
  events!: DeliveryEventDto[];
}

export class TraceMessageSummaryDto {
  id!: string;
  queueId!: string;
  messageId!: string | null;
  sender!: string;
  /** The mailbox that signed in to send it; null for mail from other servers. */
  login!: string | null;
  organizationId!: string | null;
  domainId!: string | null;
  firstAt!: Date;
  lastAt!: Date;
  recipients!: TraceRecipientSummaryDto[];
  /** tracking: counts when the sender tracked this message; null otherwise. */
  tracking!: TraceTrackingDto | null;
}

export class TraceMessageDto {
  id!: string;
  queueId!: string;
  messageId!: string | null;
  sender!: string;
  login!: string | null;
  organizationId!: string | null;
  domainId!: string | null;
  firstAt!: Date;
  lastAt!: Date;
  recipients!: TraceRecipientDto[];
  tracking!: TraceTrackingDto | null;
}

export class TraceListDto {
  items!: TraceMessageSummaryDto[];
  total!: number;
  page!: number;
  pageSize!: number;
}

export class DeliverySettingsDto {
  retentionDays!: number;
  readSignalAllowed!: boolean;
  clickTrackingAllowed!: boolean;
}

/** tracking: opens and clicks of a message its sender chose to track. */
export class TraceTrackingDto {
  opens!: number;
  uniqueOpens!: number;
  clicks!: number;
}
