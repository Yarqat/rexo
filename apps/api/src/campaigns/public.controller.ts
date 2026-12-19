import { Controller, Get, Param, Post, Req, Res } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import type { Response } from 'express';
import { clientIp, type RexoRequest } from '../auth/actor';
import { Public } from '../auth/decorators';
import { CampaignImagesService } from './images.service';
import { visitOf } from './web-version.controller';
import { PAGE_CSP, PIXEL_GIF, renderPage } from './lib/page';
import { PublicCampaignsService } from './public.service';

/**
 * Public pages and endpoints for campaign recipients, served at
 * /api/v1/public/campaigns/... (Caddy sends /api/* to the API). Pages are
 * HTML; the sign-up endpoint answers JSON to callers that ask for it.
 */
@ApiExcludeController()
@Public()
@Controller('public/campaigns')
export class PublicCampaignsController {
  constructor(
    private readonly service: PublicCampaignsService,
    private readonly images: CampaignImagesService,
  ) {}

  private page(res: Response, status: number, title: string, paragraphs: string[], button?: { label: string; action: string }): void {
    res
      .status(status)
      .set({ 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': PAGE_CSP, 'Cache-Control': 'no-store' })
      .send(renderPage({ title, paragraphs, button }));
  }

  private wantsJson(req: RexoRequest): boolean {
    return Boolean(req.is('application/json')) || /application\/json/.test(req.headers.accept ?? '');
  }

  @Post('subscribe/:formKey')
  async subscribe(@Param('formKey') formKey: string, @Req() req: RexoRequest, @Res() res: Response): Promise<void> {
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
    // Marketing off: forms take no sign-ups (and send no confirmations). Every other page here keeps working.
    const outcome = /^[0-9a-f]{32}$/.test(formKey) && (await this.service.campaignsOn())
      ? await this.service.signup(formKey, body, clientIp(req))
      : ({ kind: 'unavailable' } as const);
    const json = this.wantsJson(req);
    if (outcome.kind === 'rate_limited') {
      res.set('Retry-After', String(outcome.retryAfter));
      if (json) {
        res.status(429).json({ error: { code: 'rate_limited', message: 'Too many sign-ups from here. Wait a few minutes and try again.' } });
        return;
      }
      return this.page(res, 429, 'Please try again later', ['There have been too many sign-ups from your connection. Wait a few minutes and try again.']);
    }
    if (outcome.kind === 'unavailable') {
      if (json) {
        res.status(404).json({ error: { code: 'signup_unavailable', message: 'This sign-up form is not accepting sign-ups.' } });
        return;
      }
      return this.page(res, 404, 'Sign-ups are closed', ['This sign-up form is not accepting sign-ups at the moment.']);
    }
    if (outcome.kind === 'invalid') {
      if (json) {
        res.status(400).json({ error: { code: 'validation_failed', message: outcome.message, fields: { email: outcome.message } } });
        return;
      }
      return this.page(res, 400, 'Check your email address', [outcome.message, 'Go back to the form and try again.']);
    }
    if (json) {
      res.status(200).json({ ok: true });
      return;
    }
    if (outcome.list.redirectUrl) {
      res.redirect(303, outcome.list.redirectUrl);
      return;
    }
    return this.page(res, 200, 'Almost done: check your inbox', [
      `We have sent a message to confirm your subscription to ${outcome.list.name}.`,
      'Click the link in it to start receiving mail. If it does not arrive in a few minutes, look in your spam folder.',
    ]);
  }

  // GET only shows a button: link checkers in mail services open links on
  // their own, and that must not confirm or unsubscribe anybody.
  @Get('confirm/:token')
  async confirmPage(@Param('token') token: string, @Req() req: RexoRequest, @Res() res: Response): Promise<void> {
    const subscriber = await this.service.subscriberForConfirm(token);
    if (!subscriber) return this.page(res, 404, 'This link does not work', ['The confirmation link is not valid. Sign up again on the form to get a new one.']);
    return this.page(res, 200, 'Confirm your subscription', [`Confirm that ${subscriber.email} should receive this mail.`], {
      label: 'Yes, subscribe me',
      action: req.originalUrl,
    });
  }

  @Post('confirm/:token')
  async confirm(@Param('token') token: string, @Req() req: RexoRequest, @Res() res: Response): Promise<void> {
    const result = await this.service.confirm(token, clientIp(req));
    if (!result) return this.page(res, 404, 'This link does not work', ['The confirmation link is not valid. Sign up again on the form to get a new one.']);
    return this.page(res, 200, 'You are subscribed', [`Thank you. You will now receive ${result.listName}. Every message has a link to unsubscribe.`]);
  }

  @Get('unsubscribe/:token')
  unsubscribePage(@Param('token') token: string, @Req() req: RexoRequest, @Res() res: Response): void {
    if (token === 'test') {
      return this.page(res, 200, 'This is a test message', ['In a real campaign message, this link unsubscribes the person who received it, without signing in.']);
    }
    if (!this.service.readUnsubscribe(token)) {
      return this.page(res, 404, 'This link does not work', ['The unsubscribe link is not valid. Reply to the message and ask to be removed instead.']);
    }
    return this.page(res, 200, 'Unsubscribe', ['Stop receiving these messages?'], { label: 'Unsubscribe', action: req.originalUrl });
  }

  /** The page's button, and RFC 8058 one-click unsubscribe from mail apps. */
  @Post('unsubscribe/:token')
  async unsubscribe(@Param('token') token: string, @Req() req: RexoRequest, @Res() res: Response): Promise<void> {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const oneClick = body['List-Unsubscribe'] === 'One-Click';
    const result = token === 'test' ? null : await this.service.unsubscribe(token, oneClick ? 'one-click' : 'page');
    if (!result) return this.page(res, 404, 'This link does not work', ['The unsubscribe link is not valid. Reply to the message and ask to be removed instead.']);
    return this.page(res, 200, 'You are unsubscribed', [`You will not receive ${result.listName} any more. It can take a moment for messages already on their way to stop.`]);
  }

  @Get('c/:token/:index')
  async click(@Param('token') token: string, @Param('index') index: string, @Req() req: RexoRequest, @Res() res: Response): Promise<void> {
    const url = /^\d{1,4}$/.test(index) ? await this.service.click(token, Number(index), visitOf(req)) : null;
    if (!url) return this.page(res, 404, 'This link does not work', ['The link is not valid or has been removed.']);
    res.set('Cache-Control', 'no-store').redirect(302, url);
  }

  /**
   * Pictures in campaign messages. The address is unguessable and the file
   * never changes, so mail apps and their image proxies may keep it for a
   * year; other sites may show it (Cross-Origin-Resource-Policy).
   */
  @Get('i/:file')
  async image(@Param('file') file: string, @Res() res: Response): Promise<void> {
    const found = await this.images.serve(file);
    if (!found) {
      res.status(404).set({ 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' }).send('Not found');
      return;
    }
    res
      .status(200)
      .set({
        'Content-Type': found.contentType,
        'Content-Length': String(found.bytes.length),
        'Cache-Control': 'public, max-age=31536000, immutable',
        'Cross-Origin-Resource-Policy': 'cross-origin',
        'Content-Disposition': 'inline',
      })
      .end(found.bytes);
  }

  @Get('o/:file')
  async open(@Param('file') file: string, @Req() req: RexoRequest, @Res() res: Response): Promise<void> {
    const token = file.replace(/\.gif$/, '');
    await this.service.open(token, visitOf(req)).catch(() => undefined);
    res
      .status(200)
      .set({ 'Content-Type': 'image/gif', 'Cache-Control': 'no-store, max-age=0', 'Cross-Origin-Resource-Policy': 'cross-origin' })
      .send(PIXEL_GIF);
  }
}
