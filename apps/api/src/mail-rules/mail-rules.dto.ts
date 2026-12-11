import { IsBoolean } from 'class-validator';

export class OrganizationMailSettingsDto {
  organizationId!: string;
  /**
   * Aliases may deliver to addresses on other servers, and people's filters
   * in webmail may forward mail. Off by default. Turning it off stops
   * existing forwards straight away.
   */
  allowExternalForwarding!: boolean;
  /** When the settings were last changed; null while they are the defaults. */
  updatedAt!: Date | null;
}

export class UpdateOrganizationMailSettingsDto {
  /** Allow forwarding to other servers. */
  @IsBoolean()
  allowExternalForwarding!: boolean;
}

/** What webmail needs to build a mailbox's filters and automatic reply. */
export class InternalMailRulesDto {
  address!: string;
  /** The organisation allows forwarding, so filters may forward mail. */
  allowForwarding!: boolean;
  /**
   * Aliases in the same organisation that deliver straight to this mailbox.
   * Automatic replies also answer mail sent to these addresses.
   */
  aliases!: string[];
}
