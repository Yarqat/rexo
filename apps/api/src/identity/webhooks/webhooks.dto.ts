import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';
import { ListQueryDto } from '../../common/pagination.dto';
import { EVENT_PATTERN_RE } from './event-types';

const EVENT_PATTERN_MESSAGE = 'Each event type must look like "domain.verified", "domain.*" or "*".';

export class WebhookListQueryDto extends ListQueryDto {
  @IsOptional()
  @IsUUID()
  organizationId?: string;
}

export class CreateWebhookDto {
  /** The organisation whose events are sent. `null` or left out by an owner: every event on the server. */
  @IsOptional()
  @ValidateIf((_o, v) => v !== null)
  @IsUUID()
  organizationId?: string | null;

  /** https:// address that receives the events. */
  @IsString()
  @MaxLength(2000)
  url!: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  description?: string;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(50)
  @IsString({ each: true })
  @Matches(EVENT_PATTERN_RE, { each: true, message: EVENT_PATTERN_MESSAGE })
  eventTypes!: string[];
}

export class UpdateWebhookDto {
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  url?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  description?: string;

  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(50)
  @IsString({ each: true })
  @Matches(EVENT_PATTERN_RE, { each: true, message: EVENT_PATTERN_MESSAGE })
  eventTypes?: string[];

  /** Turning an endpoint back on clears its failure count. */
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;
}

export class DeliveryListQueryDto {
  @IsOptional()
  @IsIn(['pending', 'delivered', 'failed'])
  status?: 'pending' | 'delivered' | 'failed';

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100000)
  page?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  pageSize?: number;
}

export class WebhookDto {
  id!: string;
  organizationId!: string | null;
  url!: string;
  description!: string;
  eventTypes!: string[];
  enabled!: boolean;
  /** Why the server turned it off, when it did. */
  disabledReason!: string | null;
  disabledAt!: Date | null;
  consecutiveFailures!: number;
  /** Last four characters of the signing secret, to tell secrets apart. */
  secretLast4!: string;
  createdAt!: Date;
  updatedAt!: Date;
}

export class CreatedWebhookDto extends WebhookDto {
  /** The signing secret, shown this once. */
  secret!: string;
}

export class WebhookListDto {
  items!: WebhookDto[];
  total!: number;
  page!: number;
  pageSize!: number;
}

export class WebhookSecretDto {
  /** The new signing secret, shown this once. The old one stops working at once. */
  secret!: string;
}

export class WebhookTestResultDto {
  ok!: boolean;
  statusCode!: number | null;
  error!: string | null;
}

export class DeliveryDto {
  id!: string;
  eventId!: string;
  eventType!: string;
  status!: 'pending' | 'delivered' | 'failed';
  attempts!: number;
  lastStatusCode!: number | null;
  lastError!: string | null;
  nextAttemptAt!: Date | null;
  deliveredAt!: Date | null;
  createdAt!: Date;
}

export class DeliveryListDto {
  items!: DeliveryDto[];
  total!: number;
  page!: number;
  pageSize!: number;
}

export class EventTypeDto {
  type!: string;
  description!: string;
}

export class EventTypeListDto {
  items!: EventTypeDto[];
}
