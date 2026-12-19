import { Type } from 'class-transformer';
import { IsInt, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';
import { MAX_QUERY_LENGTH, MAX_RESULTS } from './rank';

export class SearchQueryDto {
  /**
   * What to look for: part of an address, a domain, a name or a subject.
   * Matching ignores case. Under 2 characters answers no results.
   */
  @IsString()
  @MaxLength(MAX_QUERY_LENGTH)
  q!: string;

  /** Most results in the answer (1 to 25, default 25). At most 5 of each kind. */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_RESULTS)
  limit?: number;
}

export const SEARCH_TYPES = [
  'domain',
  'mailbox',
  'shared_mailbox',
  'alias',
  'group',
  'organization',
  'admin',
  'person',
  'campaign',
  'campaign_list',
  'workflow',
  'template',
  'sending_domain',
  'subscriber',
] as const;

export type SearchType = (typeof SEARCH_TYPES)[number];

export class SearchHitDto {
  /**
   * What was found. `person` is an account with campaign access only;
   * `admin` is any other administrator.
   */
  type!: SearchType;
  id!: string;
  /** The main text: an address, a domain or a name. */
  title!: string;
  /** A second line, such as the display name, subject or list. May be empty. */
  subtitle!: string;
  /** A short state worth knowing, such as "Suspended" or "Draft". Null when there is nothing to say. */
  status!: string | null;
  organizationId!: string | null;
  organizationName!: string | null;
  /** For a subscriber, the list they are on; otherwise null. */
  parentId!: string | null;
}

export class SearchResultDto {
  /** The query as it was searched (trimmed). */
  query!: string;
  /** Grouped by type, in a fixed order; at most `limit`. */
  items!: SearchHitDto[];
}

export class SearchContextDto {
  /** The mail server's host name, for mail apps (IMAP and SMTP). */
  hostname!: string;
}
