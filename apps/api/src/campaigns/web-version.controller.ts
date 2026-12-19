import { Controller, Get, Param, Req, Res } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import type { Response } from 'express';
import { clientIp, type RexoRequest } from '../auth/actor';
import { Public } from '../auth/decorators';
import type { Visit } from './activity.service';
import { PAGE_CSP, renderPage } from './lib/page';
import { WEB_VERSION_CSP } from './lib/web-version';
import { WebVersionService } from './web-version.service';

/** What a tracking or web-version request shows about who made it. Classified and dropped; never stored. */
export function visitOf(req: RexoRequest): Visit {
  const ua = req.headers['user-agent'];
  return { userAgent: typeof ua === 'string' ? ua : '', ip: clientIp(req), method: req.method };
}

/** "View in browser": /api/v1/public/campaigns/v/<token>. */
@ApiExcludeController()
@Public()
@Controller('public/campaigns')
export class WebVersionController {
  constructor(private readonly service: WebVersionService) {}

  @Get('v/:token')
  async view(@Param('token') token: string, @Req() req: RexoRequest, @Res() res: Response): Promise<void> {
    const result = /^[0-9a-z]{1,80}$/.test(token) ? await this.service.render(token, visitOf(req)) : ({ kind: 'missing' } as const);
    const common = { 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Robots-Tag': 'noindex' };
    if (result.kind === 'page') {
      res
        .status(200)
        .set({ ...common, 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': WEB_VERSION_CSP })
        .send(result.html);
      return;
    }
    const [status, title, text] =
      result.kind === 'test'
        ? [200, 'This is a test message', 'In a real campaign message, this link opens the message in the browser, as the person who received it saw it.']
        : [404, 'This link does not work', 'This message is not available on the web. It may have been deleted.'];
    res
      .status(status)
      .set({ ...common, 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': PAGE_CSP })
      .send(renderPage({ title, paragraphs: [text] }));
  }
}
