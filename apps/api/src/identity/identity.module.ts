import { Module } from '@nestjs/common';
import { LoginThrottleService } from '../auth/login-throttle.service';
import { PasswordsService } from '../auth/passwords.service';
import { SessionsService } from '../auth/sessions.service';
import { TotpService } from '../auth/totp.service';
import {
  AppPasswordsInternalController,
  MailboxAppPasswordsController,
  OrganizationIdentityController,
} from './app-passwords/app-passwords.controller';
import { AppPasswordsService } from './app-passwords/app-passwords.service';
import { AdminPasskeysService } from './passkeys/admin-passkeys.service';
import { AdminPasskeysController, MailboxPasskeysInternalController } from './passkeys/passkeys.controller';
import { WebauthnService } from './passkeys/webauthn.service';
import { LDAP_CONNECTOR, LdapService, ldaptsConnector } from './sso/ldap.service';
import { OidcService } from './sso/oidc.service';
import { SsoAdminController, SsoAuthController } from './sso/sso.controller';
import { SsoPolicyService } from './sso/sso-policy.service';
import { SsoProvidersService } from './sso/sso-providers.service';
import { SsoSignInService } from './sso/sso-sign-in.service';
import { defaultWebhookNetwork, WEBHOOK_NETWORK } from './webhooks/address-policy';
import { WebhooksController } from './webhooks/webhooks.controller';
import { WebhooksDispatcher } from './webhooks/webhooks.dispatcher';
import { WebhooksService } from './webhooks/webhooks.service';

/**
 * Identity: app passwords for mail apps, passkeys for administrators and
 * webmail, signed webhooks driven by the `events` table, and single sign-on
 * for administrators (OIDC, LDAP).
 *
 * The small stateless auth services are provided here again rather than
 * shared with AppModule, so this module does not depend on the root module.
 * WebauthnService and SsoPolicyService are exported for AuthService (passkey
 * as a second step, "require single sign-on").
 */
@Module({
  controllers: [
    MailboxAppPasswordsController,
    OrganizationIdentityController,
    AppPasswordsInternalController,
    AdminPasskeysController,
    MailboxPasskeysInternalController,
    WebhooksController,
    SsoAuthController,
    SsoAdminController,
  ],
  providers: [
    PasswordsService,
    SessionsService,
    TotpService,
    LoginThrottleService,
    AppPasswordsService,
    WebauthnService,
    AdminPasskeysService,
    SsoPolicyService,
    SsoProvidersService,
    SsoSignInService,
    OidcService,
    LdapService,
    { provide: LDAP_CONNECTOR, useValue: ldaptsConnector },
    { provide: WEBHOOK_NETWORK, useValue: defaultWebhookNetwork },
    WebhooksService,
    WebhooksDispatcher,
  ],
  exports: [WebauthnService, SsoPolicyService],
})
export class IdentityModule {}
