import { Controller, Delete, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Actor } from '../auth/actor';
import { CurrentActor, ReqCtx, type RequestContext, Roles } from '../auth/decorators';
import { ListQueryDto, OK, OkDto } from '../common/pagination.dto';
import { QueueListDto } from './queue.dto';
import { QueueService } from './queue.service';

/** The Postfix mail queue, through the queue agent. Owner only: it shows every tenant's mail metadata. */
@ApiTags('queue')
@Roles('owner')
@Controller('queue')
export class QueueController {
  constructor(private readonly queue: QueueService) {}

  /** Messages waiting to be delivered, oldest first. */
  @Get()
  list(@Query() query: ListQueryDto): Promise<QueueListDto> {
    return this.queue.list(query);
  }

  /** Ask Postfix to try delivering everything now. */
  @Post('flush')
  @HttpCode(200)
  async flush(@CurrentActor() actor: Actor, @ReqCtx() ctx: RequestContext): Promise<OkDto> {
    await this.queue.flush(actor, ctx);
    return OK;
  }

  /** Try delivering one message now. */
  @Post(':id/retry')
  @HttpCode(200)
  async retry(@CurrentActor() actor: Actor, @Param('id') id: string, @ReqCtx() ctx: RequestContext): Promise<OkDto> {
    await this.queue.retry(actor, id, ctx);
    return OK;
  }

  /** Remove one message from the queue. It will not be delivered. */
  @Delete(':id')
  @HttpCode(200)
  async remove(@CurrentActor() actor: Actor, @Param('id') id: string, @ReqCtx() ctx: RequestContext): Promise<OkDto> {
    await this.queue.remove(actor, id, ctx);
    return OK;
  }
}
