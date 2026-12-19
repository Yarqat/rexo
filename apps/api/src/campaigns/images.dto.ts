import { IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';

export class UploadImageQueryDto {
  /** Needed when you can manage more than one organisation. */
  @IsOptional()
  @IsUUID()
  organizationId?: string;

  /** The original file name, kept to tell uploads apart. */
  @IsOptional()
  @IsString()
  @MaxLength(200)
  fileName?: string;
}

export class CampaignImageDto {
  id!: string;
  organizationId!: string;
  /** Public address for messages; it never changes and needs no sign-in. */
  url!: string;
  /** image/png, image/jpeg, image/gif or image/webp. */
  contentType!: string;
  /** Bytes. */
  size!: number;
  width!: number | null;
  height!: number | null;
  fileName!: string;
  createdAt!: Date;
}

export class CampaignImageListDto {
  items!: CampaignImageDto[];
  total!: number;
  page!: number;
  pageSize!: number;
}
