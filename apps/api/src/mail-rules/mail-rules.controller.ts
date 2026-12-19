import { Body, Controller, Get, Param, Patch } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Actor } from '../auth/actor';
import { ALL_ROLES, CurrentActor, ReqCtx, type RequestContext, Roles } from '../auth/decorators';
import { IdPipe } from '../common/id.pipe';
import { OrganizationMailSettingsDto, UpdateOrganizationMailSettingsDto } from './mail-rules.dto';
import { MailRulesService } from './mail-rules.service';

@ApiTags('organizations')
@Controller('organizations')
export class MailRulesController {
  constructor(private readonly mailRules: MailRulesService) {}

  /**
   * Mail settings of an organisation: whether its aliases and filters may
   * forward mail to other servers. Domain administrators may read them for
   * the organisation their domains belong to.
   */
  @Roles(...ALL_ROLES)
  @Get(':id/mail-settings')
  get(@CurrentActor() actor: Actor, @Param('id', IdPipe) id: string): Promise<OrganizationMailSettingsDto> {
    return this.mailRules.get(actor, id);
  }

  /**
   * Turn forwarding to other servers on or off. Forwarded mail is sent with
   * a rewritten sender (SRS) so it still passes SPF. Turning it off stops
   * aliases from delivering to outside addresses at once (they stay saved)
   * and stops forwarding in people's filters. Owner or the organisation's
   * administrators only.
   */
  @Roles('owner', 'org_admin')
  @Patch(':id/mail-settings')
  update(
    @CurrentActor() actor: Actor,
    @Param('id', IdPipe) id: string,
    @Body() dto: UpdateOrganizationMailSettingsDto,
    @ReqCtx() ctx: RequestContext,
  ): Promise<OrganizationMailSettingsDto> {
    return this.mailRules.update(actor, id, dto, ctx);
  }
}
