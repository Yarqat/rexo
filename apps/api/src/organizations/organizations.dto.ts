import { IsBoolean, IsOptional, IsString, Matches, MaxLength, MinLength } from 'class-validator';
import { SLUG_RE } from '../common/names';

export class CreateOrganizationDto {
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  name!: string;

  /** Short name for links. Made from the name when left out. */
  @IsOptional()
  @IsString()
  @Matches(SLUG_RE, { message: 'Use lowercase letters, numbers and hyphens only.' })
  slug?: string;
}

export class UpdateOrganizationDto {
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  name?: string;

  @IsOptional()
  @IsString()
  @Matches(SLUG_RE, { message: 'Use lowercase letters, numbers and hyphens only.' })
  slug?: string;

  /** Suspending stops sign-in, sending and delivery for every domain in the organisation. Owner only. */
  @IsOptional()
  @IsBoolean()
  suspended?: boolean;
}

export class OrganizationCountsDto {
  domains!: number;
  mailboxes!: number;
}

export class OrganizationDto {
  id!: string;
  name!: string;
  slug!: string;
  suspended!: boolean;
  createdAt!: Date;
  counts!: OrganizationCountsDto;
}

export class OrganizationListDto {
  items!: OrganizationDto[];
  total!: number;
  page!: number;
  pageSize!: number;
}
