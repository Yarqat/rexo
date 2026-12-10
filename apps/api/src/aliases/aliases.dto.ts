import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  MinLength,
} from 'class-validator';
import { ListQueryDto } from '../common/pagination.dto';

export const MAX_ALIAS_DESTINATIONS = 50;

export class CreateAliasDto {
  @IsUUID()
  domainId!: string;

  /**
   * The alias address. Either the part before the @ ("sales") or the full
   * address on this domain ("sales@example.org"). "*" or "@example.org"
   * means a catch-all, which the domain must allow first.
   */
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(320)
  source?: string;

  /** Same as `source` given as a local part. Use one or the other. */
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  localPart?: string;

  /**
   * Full addresses mail is forwarded to. Each must be an existing mailbox or
   * alias in the same organisation as the alias; a catch-all may only name
   * mailboxes. Forwarding to addresses on other servers arrives in a later
   * release, so outside addresses are refused with 422 for now.
   */
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_ALIAS_DESTINATIONS)
  @IsString({ each: true })
  @MaxLength(320, { each: true })
  destinations!: string[];
}

export class AliasListQueryDto extends ListQueryDto {
  @IsOptional()
  @IsUUID()
  domainId?: string;

  @IsOptional()
  @IsUUID()
  organizationId?: string;
}

export class AliasDto {
  id!: string;
  domainId!: string;
  /** Full address; "@domain" for a catch-all. */
  source!: string;
  /**
   * Where mail is delivered. Aliases saved by earlier versions may still list
   * addresses on other servers; they keep working and are returned as saved.
   */
  destinations!: string[];
  catchAll!: boolean;
  createdAt!: Date;
}

export class AliasListDto {
  items!: AliasDto[];
  total!: number;
  page!: number;
  pageSize!: number;
}
