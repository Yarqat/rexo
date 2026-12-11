import { IsObject, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';

export class RegisterPasskeyDto {
  /** A name that says which device this is, e.g. "Work laptop". */
  @IsString()
  @MinLength(1)
  @MaxLength(60)
  name!: string;

  /** `RegistrationResponseJSON` from the browser's passkey prompt. */
  @IsObject()
  response!: Record<string, unknown>;
}

export class RemovePasskeyDto {
  /** Your current password. Either this or `code` is required. */
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  currentPassword?: string;

  /** A current code from the authenticator app, or a recovery code. */
  @IsOptional()
  @IsString()
  @MaxLength(32)
  code?: string;
}

export class PasskeyLoginDto {
  /** From `POST /auth/passkey/options`. */
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  challengeId!: string;

  /** `AuthenticationResponseJSON` from the browser's passkey prompt. */
  @IsObject()
  response!: Record<string, unknown>;
}

export class PasskeyAnswerDto {
  /** `AuthenticationResponseJSON` from the browser's passkey prompt. */
  @IsObject()
  response!: Record<string, unknown>;
}

export class PasskeyItemDto {
  id!: string;
  name!: string;
  createdAt!: Date;
  lastUsedAt!: Date | null;
  /** `singleDevice` or `multiDevice` (synced between devices). */
  deviceType!: string;
  backedUp!: boolean;
}

export class PasskeyListDto {
  items!: PasskeyItemDto[];
}

export class RegisteredPasskeyDto {
  passkey!: PasskeyItemDto;
  /** Only when this is the account's first second step: shown once. */
  recoveryCodes?: string[];
}

export class PasskeyOptionsDto {
  /** Send back with the answer to `POST /auth/passkey/login`. */
  challengeId!: string;
  /** `PublicKeyCredentialRequestOptionsJSON` for the browser's passkey prompt. */
  options!: Record<string, unknown>;
}
