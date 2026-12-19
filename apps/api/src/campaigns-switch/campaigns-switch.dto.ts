import { IsBoolean } from 'class-validator';

export class CampaignsKeptDto {
  lists!: number;
  subscribers!: number;
  campaigns!: number;
  workflows!: number;
  sendingDomains!: number;
}

export class CampaignsSettingDto {
  /** Marketing (lists, campaigns, workflows, sending domains, campaign access) is on for this server. */
  enabled!: boolean;
  /**
   * Where the value came from: existing-server or existing-data (kept on for
   * a server that was in use before the switch existed), installer (the
   * question asked during installation), default (no answer was saved, so
   * on), or owner (changed in the admin panel).
   */
  source!: 'existing-server' | 'existing-data' | 'installer' | 'default' | 'owner';
  /** When the owner last changed it, or null when it has not been changed in the admin panel. */
  changedAt!: string | null;
  changedBy!: string | null;
  /** What is stored. Turning marketing off deletes none of it. */
  kept!: CampaignsKeptDto;
}

export class SaveCampaignsSettingDto {
  /** Turn marketing on or off for the whole server. */
  @IsBoolean()
  enabled!: boolean;
}
