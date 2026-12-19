import { IsISO8601, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';

export class CreateApiTokenDto {
  /** What the token is for, so it can be recognised later. */
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  name!: string;

  /** Optional ISO date after which the token stops working. */
  @IsOptional()
  @IsISO8601()
  expiresAt?: string;

  /** Your current password. A token can do anything you can, so making one needs it. */
  @IsString()
  @MinLength(1)
  @MaxLength(1000)
  currentPassword!: string;
}

export class ApiTokenDto {
  id!: string;
  name!: string;
  /** First characters of the token, to tell tokens apart. */
  prefix!: string;
  createdAt!: Date;
  lastUsedAt!: Date | null;
  expiresAt!: Date | null;
}

export class CreatedApiTokenDto extends ApiTokenDto {
  /** The token itself. Shown only in this response; it cannot be read again. */
  token!: string;
}

export class ApiTokenListDto {
  items!: ApiTokenDto[];
  total!: number;
  page!: number;
  pageSize!: number;
}
