"use client";

/**
 * Thin wrappers over the browser's passkey prompts (@simplewebauthn/browser).
 * Failures come back as an ApiError so screens show them like any other.
 */

import { browserSupportsWebAuthn, startAuthentication, startRegistration } from "@simplewebauthn/browser";
import { ApiError } from "./api/client";
import type {
  AuthenticationResponseJSON,
  PublicKeyCredentialCreationOptionsJSON,
  PublicKeyCredentialRequestOptionsJSON,
  RegistrationResponseJSON,
} from "./api/types";
import { passkeyErrorMessage } from "./identity";

export function passkeysSupported(): boolean {
  try {
    return browserSupportsWebAuthn();
  } catch {
    return false;
  }
}

function promptError(error: unknown): ApiError {
  return new ApiError({ status: 400, code: "passkey_prompt_failed", message: passkeyErrorMessage(error) });
}

export async function createPasskey(optionsJSON: PublicKeyCredentialCreationOptionsJSON): Promise<RegistrationResponseJSON> {
  try {
    return await startRegistration({ optionsJSON });
  } catch (error) {
    throw promptError(error);
  }
}

export async function signWithPasskey(optionsJSON: PublicKeyCredentialRequestOptionsJSON | Record<string, unknown>): Promise<AuthenticationResponseJSON> {
  try {
    return await startAuthentication({ optionsJSON: optionsJSON as PublicKeyCredentialRequestOptionsJSON });
  } catch (error) {
    throw promptError(error);
  }
}
