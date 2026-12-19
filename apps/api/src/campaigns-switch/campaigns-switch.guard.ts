import { type CanActivate, type ExecutionContext, Injectable, SetMetadata } from '@nestjs/common';
import { PATH_METADATA } from '@nestjs/common/constants';
import { Reflector } from '@nestjs/core';
import { CampaignsSwitch } from './campaigns-switch.service';

export const CAMPAIGNS_FEATURE_KEY = 'rexo:campaigns-feature';

/**
 * Marks a route outside the campaign paths (below) as part of marketing, so
 * it answers 409 campaigns_off while marketing is off. Used for IP pools.
 */
export const CampaignsFeature = (): MethodDecorator & ClassDecorator => SetMetadata(CAMPAIGNS_FEATURE_KEY, true);

/**
 * Controller paths whose every route is marketing: /campaigns,
 * /campaign-<anything> (lists, segments, workflows, settings, campaign
 * access, ...) and /sending-domains. A campaign controller added later is
 * covered without changes here. Not covered, on purpose: public/campaigns
 * (unsubscribe, the web version, clicks, pictures, opens and confirmations
 * of mail already sent must keep working; the sign-up form checks the switch
 * itself) and internal/campaigns (bounces and complaints about mail already
 * sent are still recorded).
 */
export const CAMPAIGN_ROUTE_RE = /^\/?(campaigns|campaign-[a-z0-9-]+|sending-domains)(\/|$)/;

/** True when a controller with these base paths, or a route marked @CampaignsFeature, belongs to marketing. */
export function isCampaignRoute(controllerPaths: string | string[] | undefined, marked: boolean): boolean {
  if (marked) return true;
  return [controllerPaths ?? ''].flat().some((p) => CAMPAIGN_ROUTE_RE.test(p));
}

/**
 * Runs after AccessGuard: a caller who may not use a campaign route at all
 * still gets 401 or 403; one who may gets 409 campaigns_off while marketing
 * is off. Health, settings and every other route are never touched.
 */
@Injectable()
export class CampaignsGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly campaigns: CampaignsSwitch,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (context.getType() !== 'http') return true;
    const marked = Boolean(this.reflector.getAllAndOverride<boolean>(CAMPAIGNS_FEATURE_KEY, [context.getHandler(), context.getClass()]));
    const paths = Reflect.getMetadata(PATH_METADATA, context.getClass()) as string | string[] | undefined;
    if (!isCampaignRoute(paths, marked)) return true;
    await this.campaigns.assertEnabled();
    return true;
  }
}
