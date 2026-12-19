import { Controller, Get, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Actor } from '../auth/actor';
import { CurrentActor, Roles, SessionOnly } from '../auth/decorators';
import { SearchContextDto, SearchQueryDto, SearchResultDto } from './search.dto';
import { SearchService } from './search.service';

/**
 * The admin panel's "search anything" box. Every administrator, an account
 * with campaign access only included, gets results from what they may see
 * and nothing else. Browser sessions only.
 */
@ApiTags('search')
@Roles('owner', 'org_admin', 'domain_admin', 'campaign_manager')
@SessionOnly()
@Controller('search')
export class SearchController {
  constructor(private readonly search: SearchService) {}

  /**
   * Domains, mailboxes, shared mailboxes, aliases, groups, organisations
   * (owner), administrators and campaign people (owner and organisation
   * administrators), campaigns, lists, workflows, templates, sending domains
   * and subscribers, each limited to what the caller administers. At most 5
   * of each kind and 25 in all. Matching ignores case; titles that start with
   * the query come first. At most 60 searches a minute per administrator
   * (429 `rate_limited`).
   */
  @Get()
  async find(@CurrentActor() actor: Actor, @Query() query: SearchQueryDto): Promise<SearchResultDto> {
    await this.search.throttle(actor);
    return this.search.search(actor, query);
  }

  /** What the panel's quick actions need: the server's host name. */
  @Get('context')
  context(): SearchContextDto {
    return this.search.context();
  }
}
