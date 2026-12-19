import { Controller, Get, Post, Query, Req } from '@nestjs/common';
import { ApiConsumes, ApiTags } from '@nestjs/swagger';
import { Actor, type RexoRequest } from '../auth/actor';
import { CurrentActor, ReqCtx, type RequestContext, Roles } from '../auth/decorators';
import { CAMPAIGN_ROLES } from './campaigns.controller';
import { OrgListQueryDto } from './campaigns.dto';
import { CampaignImageDto, CampaignImageListDto, UploadImageQueryDto } from './images.dto';
import { CampaignImagesService } from './images.service';

/** Pictures for campaign messages, made in the email designer. */
@ApiTags('campaigns')
@Roles(...CAMPAIGN_ROLES)
@Controller('campaign-images')
export class CampaignImagesController {
  constructor(private readonly images: CampaignImagesService) {}

  @Get()
  list(@CurrentActor() actor: Actor, @Query() query: OrgListQueryDto): Promise<CampaignImageListDto> {
    return this.images.list(actor, query);
  }

  /**
   * Upload a picture: the file itself is the body, with Content-Type
   * image/png, image/jpeg, image/gif or image/webp (the type is checked from
   * the file's first bytes). At most 2 MB. The answer's `url` works without
   * sign-in, for recipients. Uploading the same picture again returns the
   * first upload.
   */
  @Post()
  @ApiConsumes('image/png', 'image/jpeg', 'image/gif', 'image/webp')
  upload(@CurrentActor() actor: Actor, @Query() query: UploadImageQueryDto, @Req() req: RexoRequest, @ReqCtx() ctx: RequestContext): Promise<CampaignImageDto> {
    return this.images.upload(actor, query, req.body, ctx);
  }
}
